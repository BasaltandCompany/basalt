// Audit lane: cheap-static on every PR, deep weekly.
//
// PR audits (kind "pr_audit") are cheap by design: no services, no app
// bring-up, no PoC proving — semgrep/osv-seeded diff-aware static analysis
// on a 2 GB machine. `synchronize` re-checks findings statically.
//
// Deep audits (kind "repo_audit") are the expensive OpenSec experience —
// full bring-up (postgres/redis/mocks/app) + PoC proving against 127.0.0.1 —
// and run WEEKLY against the default branch, opt-in per installation
// (`reviewer_installations.audits`), capped monthly. They also re-run the
// stored PoCs of every open PR finding, which is where "re-checked:
// resolved / still vulnerable" verdicts come from.
//
// The fast review is never touched: audits degrade silently (ledger row).
import { and, desc, eq, gte, notInArray, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "~/db";
import { reviewerFindings, reviewerReviews, type ReviewerFindingStatus } from "~/db/schema";
import { ladderFor } from "./caps";
import { parseDiff, splitFindings } from "./diff";
import { renderAuditInline, renderAuditReview } from "./render";
import { claimSpawnedJob, getInstallation, globalRequests, installCounts, linkToPullRequest, recordReview, type ReviewRow } from "./ledger";
import { flySpawn, makeJobToken, SIZING, trackPending, dropPending, getPending, verifyJobToken, pendingRepos, type Pending } from "./sandbox";
import { defaultBranch } from "~/lib/security/finding-fix";
import type { PullRequestEvent } from "./github";
import type { ReviewerDeps } from "./review";

export type AuditSeverity = "critical" | "high" | "medium" | "low";
const SEVERITIES: AuditSeverity[] = ["critical", "high", "medium", "low"];
export type AuditDepth = "static" | "deep";
export type AuditScope = "pr" | "repo";

/** One finding as reported by the sandbox runner (lenient shapes — coerce). */
export type AuditFinding = {
	finding_key: string;
	title: string;
	severity: AuditSeverity;
	cwe: string;
	path: string;
	line: number;
	trace_md: string;
	poc_md: string;
	evidence_md: string;
	suggestion_md: string | null;
	introduced_by_pr: boolean;
	proven: boolean; // PoC succeeded (deep audits only — static findings are open by design)
};

export type AuditRecheck = { finding_key: string; status: "resolved" | "still_vulnerable"; note: string };

export type AuditResultBody = {
	jobId?: string;
	jobToken?: string;
	kind?: "audit";
	repo?: string;
	prNumber?: number;
	prGithubId?: number;
	commitSha?: string;
	model?: string;
	requests?: number;
	summary?: string;
	findings?: AuditFinding[];
	preexistingCount?: number;
	rechecks?: AuditRecheck[];
	bringupNote?: string;
	staticEvidence?: boolean;
	error?: string | null;
};

export type AuditJob = {
	jobId: string;
	kind: "audit";
	/** static = cheap per-PR scan (no runtime); deep = bring-up + PoC proving. */
	depth: AuditDepth;
	/** pr = diff-aware on the PR head; repo = full default-branch audit. */
	scope: AuditScope;
	repo: string;
	prNumber: number; // 0 = repo-scoped job
	prGithubId: number;
	commitSha?: string; // pr scope: head sha; repo scope: reported by the runner
	baseBranch?: string; // repo scope: default branch to clone
	callbackUrl: string;
	stopUrl: string;
	jobToken: string;
	models: string[];
	// findings whose checks get re-run. Deep: PoC re-runs against the fresh
	// bring-up. Static: code-path verification against the new head.
	recheck: Array<{ finding_key: string; title: string; cwe: string; trace_md: string; poc_md: string; pr_number: number }>;
};

// ── Result-page tokens: derived from the webhook secret, never stored ──
export function makeFindingToken(secret: string, findingId: string): string {
	return createHmac("sha256", secret).update(`finding:${findingId}`).digest("hex").slice(0, 32);
}

export function verifyFindingToken(secret: string, findingId: string, token: string): boolean {
	const expected = makeFindingToken(secret, findingId);
	const a = Buffer.from(expected);
	const b = Buffer.from(token ?? "");
	return a.length === b.length && timingSafeEqual(a, b);
}

export function findingUrl(env: ReviewerDeps["env"], id: string): string {
	return `${env.publicUrl}/f/${id}?t=${makeFindingToken(env.webhookSecret, id)}`;
}

// ── finding_key: `cwe:path:symbol`, stable across line drift ──
export function normalizeFindingKey(cwe: string, path: string, symbol: string): string {
	const cw = /^cwe-\d+$/i.test(cwe.trim()) ? cwe.trim().toUpperCase() : "CWE-?";
	// path keeps its slashes (readable dedupe key); only the extension goes
	const p =
		path
			.trim()
			.replace(/^\.\//, "")
			.replace(/\.[tj]sx?$/i, "")
			.toLowerCase() || "-";
	const s =
		symbol
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "-";
	return `${cw}:${p}:${s}`;
}

export function coerceAuditFinding(raw: unknown): AuditFinding | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	const title = typeof r.title === "string" ? r.title.trim() : "";
	if (!title) return null;
	const severity = SEVERITIES.includes(r.severity as AuditSeverity) ? (r.severity as AuditSeverity) : "medium";
	const cwe = typeof r.cwe === "string" ? r.cwe.trim() : "";
	const path = typeof r.path === "string" ? r.path.trim().replace(/^\.\//, "") : "";
	const line = Number(r.line);
	const key = normalizeFindingKey(cwe, path, typeof r.finding_key === "string" && r.finding_key.trim() ? r.finding_key : title);
	return {
		finding_key: key,
		title,
		severity,
		cwe,
		path,
		line: Number.isFinite(line) ? Math.trunc(line) : 0,
		trace_md: typeof r.trace_md === "string" ? r.trace_md : "",
		poc_md: typeof r.poc_md === "string" ? r.poc_md : "",
		evidence_md: typeof r.evidence_md === "string" ? r.evidence_md : "",
		suggestion_md: typeof r.suggestion_md === "string" && r.suggestion_md.trim() ? r.suggestion_md.trim() : null,
		introduced_by_pr: r.introduced_by_pr !== false,
		proven: r.proven === true,
	};
}

// Lifecycle rank for forward-only transitions. rejected is terminal; resolved
// may regress to open ONLY via a re-check that still exploits it.
const RANK: Record<ReviewerFindingStatus, number> = { open: 0, proven: 1, fix_suggested: 2, fixing: 3, resolved: 4, rejected: 5 };
export function nextStatus(current: ReviewerFindingStatus, computed: ReviewerFindingStatus): ReviewerFindingStatus {
	if (current === "rejected") return current;
	if (current === "resolved" && computed !== "resolved") return computed; // regression: still exploitable
	return RANK[computed] >= RANK[current] ? computed : current;
}

/** Upsert the audit's findings and return them joined with their row ids
 *  (result-page links need the DB id). */
export async function upsertAuditFindings(
	repo: string,
	prNumber: number | null,
	prGithubId: number | null,
	installationId: number,
	commitSha: string,
	findings: AuditFinding[],
): Promise<Array<{ row: typeof reviewerFindings.$inferSelect; finding: AuditFinding }>> {
	const out: Array<{ row: typeof reviewerFindings.$inferSelect; finding: AuditFinding }> = [];
	for (const f of findings) {
		const computed: ReviewerFindingStatus = f.proven ? "proven" : "open";
		const [existing] = await db
			.select()
			.from(reviewerFindings)
			.where(and(eq(reviewerFindings.repo, repo), eq(reviewerFindings.findingKey, f.finding_key)))
			.limit(1);
		const values = {
			installationId,
			repo,
			prNumber,
			prGithubId,
			findingKey: f.finding_key,
			title: f.title,
			severity: f.severity,
			cwe: f.cwe,
			traceMd: f.trace_md,
			pocMd: f.poc_md,
			evidenceMd: f.evidence_md,
			suggestionMd: f.suggestion_md,
			staticOnly: !f.proven,
			introducedByPr: f.introduced_by_pr,
			lastCheckedSha: commitSha,
		};
		if (!existing) {
			const [row] = await db
				.insert(reviewerFindings)
				.values({ ...values, status: computed })
				.returning();
			if (row) out.push({ row, finding: f });
			continue;
		}
		if (existing.status === "rejected") {
			out.push({ row: existing, finding: f }); // sticky human decision; evidence untouched
			continue;
		}
		const [row] = await db
			.update(reviewerFindings)
			.set({ ...values, status: nextStatus(existing.status as ReviewerFindingStatus, computed) })
			.where(eq(reviewerFindings.id, existing.id))
			.returning();
		if (row) out.push({ row, finding: f });
	}
	return out;
}

// ── audit-kind budget counters (per-installation, this calendar month) ──
async function countAuditsThisMonth(installationId: number, kind: "pr_audit" | "repo_audit"): Promise<number> {
	const monthStart = new Date();
	monthStart.setUTCDate(1);
	monthStart.setUTCHours(0, 0, 0, 0);
	const [row] = await db
		.select({ n: sql<number>`count(*)::int` })
		.from(reviewerReviews)
		.where(and(eq(reviewerReviews.installationId, installationId), eq(reviewerReviews.lane, "audit"), eq(reviewerReviews.kind, kind), gte(reviewerReviews.createdAt, monthStart)));
	return row?.n ?? 0;
}

// ── Spawn: the webhook's audit entry point (cheap-static per PR) ────────
export async function runAuditLane(deps: ReviewerDeps, payload: PullRequestEvent): Promise<void> {
	const { env, gh } = deps;
	const pr = payload.pull_request;
	const repo = payload.repository.full_name;
	const installationId = payload.installation?.id;
	const base = {
		installationId: payload.installation?.id ?? 0,
		repo,
		prNumber: pr.number,
		prGithubId: pr.id,
		commitSha: pr.head.sha,
		lane: "audit" as const,
	};
	const row = (status: string, extra: Partial<ReviewRow> = {}) =>
		recordReview({ ...base, status, requests: 0, kind: "pr_audit", ...extra }).then(() => undefined);

	if (!installationId || pr.state === "closed" || pr.merged) return;
	if (pr.draft) return void await row("skipped_draft");
	if (!env.flyApiToken) return; // sandbox lane disabled entirely — not even ledger noise

	const install = await getInstallation(installationId);
	if (!install?.approved) return void await row("skipped_unapproved");
	if (!install.enabled) return void await row("skipped_budget");

	if ((await countAuditsThisMonth(installationId, "pr_audit")) >= env.installMonthlyPrAudits) return void await row("skipped_budget");
	const { models, onlyFallback } = ladderFor(env, "audit", await installCounts(installationId), await globalRequests());
	// A degraded audit still spins a machine — skip instead of degrading.
	if (onlyFallback) return void await row("skipped_budget");

	let token: string;
	try {
		token = await gh.installToken(installationId);
	} catch {
		return void await row("failed", { error: "github token" });
	}

	// Static re-audit on synchronize: verify the flagged code paths changed.
	const openFindings = await db
		.select()
		.from(reviewerFindings)
		.where(
			and(
				eq(reviewerFindings.repo, repo),
				eq(reviewerFindings.prNumber, pr.number),
				notInArray(reviewerFindings.status, ["resolved", "rejected"]),
			),
		);
	const recheck = openFindings
		.filter((f) => f.traceMd.trim() || f.pocMd.trim())
		.map((f) => ({ finding_key: f.findingKey, title: f.title, cwe: f.cwe, trace_md: f.traceMd, poc_md: f.pocMd, pr_number: pr.number }));

	await spawnAuditJob(deps, {
		base,
		token,
		job: {
			jobId: `${repo.replace("/", "-")}-audit-${pr.number}-${Date.now()}`,
			kind: "audit",
			depth: "static",
			scope: "pr",
			repo,
			prNumber: pr.number,
			prGithubId: pr.id,
			commitSha: pr.head.sha,
			callbackUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-result`,
			stopUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-stop`,
			jobToken: "",
			models,
			recheck,
		},
		installationId,
		sizing: SIZING.auditStatic,
		timeoutMs: env.sandboxTimeoutMs,
		ledgerKind: "pr_audit",
		spawnEnv: { AUDIT_MAX_POCS: "0" },
	});
}

// ── Weekly deep audits (bring-up + PoC proving on the default branch) ───
// Called from the scheduler tick. Gates: installation opted in (audits),
// enabled + approved, no repo audit in 7 days, under the monthly cap, and
// no repo-scoped audit job already in flight.
export async function runDueDeepAudits(deps: ReviewerDeps): Promise<number> {
	const { env, gh } = deps;
	if (!env.flyApiToken) return 0;
	const { reviewerInstallations } = await import("~/db/schema");
	const installs = await db
		.select()
		.from(reviewerInstallations)
		.where(and(eq(reviewerInstallations.audits, true), eq(reviewerInstallations.approved, true), eq(reviewerInstallations.enabled, true)));

	let spawned = 0;
	const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
	for (const install of installs) {
		try {
			if (!install.accountLogin) continue;
			if ((await countAuditsThisMonth(install.installationId, "repo_audit")) >= env.installMonthlyAudits) continue;
			const [last] = await db
				.select({ createdAt: reviewerReviews.createdAt })
				.from(reviewerReviews)
				.where(and(eq(reviewerReviews.installationId, install.installationId), eq(reviewerReviews.lane, "audit"), eq(reviewerReviews.kind, "repo_audit")))
				.orderBy(desc(reviewerReviews.createdAt))
				.limit(1);
			if (last && last.createdAt > weekAgo) continue;

			// one repo-scoped audit at a time (static PR audits may overlap)
			const repos = await db
				.selectDistinct({ repo: reviewerFindings.repo })
				.from(reviewerFindings)
				.where(eq(reviewerFindings.installationId, install.installationId));
			// repos with findings get re-checked; repos without any findings rows
			// have never been audited — audit the installation's repos we know of
			// via the findings table; an install with no findings rows has nothing
			// scoped yet, so skip (repo discovery lands with ISS-177's tech-asset wiring).
			if (!repos.length) continue;

			const { models, onlyFallback } = ladderFor(env, "audit", await installCounts(install.installationId), await globalRequests());
			if (onlyFallback) continue;

			const token = await gh.installToken(install.installationId);
			for (const { repo } of repos) {
				if (hasRepoJob(repo)) continue; // already auditing this repo
				const baseBranch = await defaultBranch(repo, token);
				const openFindings = await db
					.select()
					.from(reviewerFindings)
					.where(and(eq(reviewerFindings.repo, repo), notInArray(reviewerFindings.status, ["resolved", "rejected"])));
				const recheck = openFindings
					.filter((f) => f.pocMd.trim())
					.map((f) => ({ finding_key: f.findingKey, title: f.title, cwe: f.cwe, trace_md: f.traceMd, poc_md: f.pocMd, pr_number: f.prNumber ?? 0 }));
				const jobId = `${repo.replace("/", "-")}-repo-audit-${Date.now()}`;
				await spawnAuditJob(deps, {
					base: {
						installationId: install.installationId,
						repo,
						prNumber: 0,
						prGithubId: 0,
						commitSha: baseBranch,
						lane: "audit" as const,
					},
					token,
					job: {
						jobId,
						kind: "audit",
						depth: "deep",
						scope: "repo",
						repo,
						prNumber: 0,
						prGithubId: 0,
						baseBranch,
						callbackUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-result`,
						stopUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-stop`,
						jobToken: "",
						models,
						recheck,
					},
					installationId: install.installationId,
					sizing: SIZING.auditDeep,
					timeoutMs: env.auditTimeoutMs,
					ledgerKind: "repo_audit",
					spawnEnv: { AUDIT_MAX_POCS: String(env.auditMaxPoCs) },
				});
				spawned++;
			}
		} catch (err) {
			console.error(`[audit] weekly deep audit failed for install ${install.installationId}:`, err);
		}
	}
	return spawned;
}

/** True when a repo-scoped audit job is already in flight for `repo`. */
export function hasRepoJob(repo: string): boolean {
	for (const p of pendingRepos()) if (p === repo) return true;
	return false;
}


// ── Shared spawn + timeout plumbing for both depths ─────────────────────
type SpawnOpts = {
	base: {
		installationId: number;
		repo: string;
		prNumber: number;
		prGithubId: number;
		commitSha: string;
		lane: "audit";
	};
	token: string;
	job: AuditJob;
	installationId: number;
	sizing: { cpus: number; memoryMb: number };
	timeoutMs: number;
	ledgerKind: "pr_audit" | "repo_audit";
	spawnEnv: Record<string, string>;
};

async function spawnAuditJob(deps: ReviewerDeps, opts: SpawnOpts): Promise<void> {
	const { env } = deps;
	const { base, token, job, sizing, timeoutMs, ledgerKind } = opts;
	const repo = base.repo;
	const row = (status: string, extra: Partial<ReviewRow> = {}) =>
		recordReview({ ...base, status, requests: 0, kind: ledgerKind, ...extra }).then(() => undefined);

	job.jobToken = makeJobToken(env.webhookSecret, job.jobId);
	const timer = setTimeout(() => {
		dropPending(job.jobId);
		void row("failed", { error: "audit timeout" });
	}, timeoutMs);
	trackPending(job.jobId, { ...base, token, timer });

	try {
		await flySpawn(
			env,
			job as unknown as Record<string, unknown>,
			{
				GITHUB_TOKEN: token,
				OPENCODE_API_KEY: env.opencodeApiKey,
				PI_CODING_AGENT_DIR: "/sandbox/pi-config",
				REVIEW_MODEL: env.reviewModel,
				TEST_MODEL: env.testModel,
				MODELS_LADDER: job.models.join(","),
				SANDBOX_TIMEOUT_MS: String(timeoutMs - 60_000), // runner leaves margin to report
				...opts.spawnEnv,
			},
			sizing,
		);
		await row("spawned", { sandboxTaskId: job.jobId });
		// Only PR-scoped audits get a handshake; repo audits are silent by design.
		if (base.prNumber > 0) {
			try {
				await deps.gh.comment(repo, base.prNumber, "🔒 Starting a security audit of this PR — findings post as a review when it finishes.", token);
			} catch {
				// best effort; the audit review is the deliverable
			}
		}
	} catch (err) {
		clearTimeout(timer);
		dropPending(job.jobId);
		// silent degradation: the fast review already posted; ledger only
		await row("failed", { error: `spawn: ${String(err)}`.slice(0, 500) });
	}
}

// ── Callback: turn the runner's report into rows + one audit review ─────
export async function handleAuditResult(deps: ReviewerDeps, body: AuditResultBody): Promise<{ ok: boolean }> {
	const { env, gh } = deps;
	if (!body.jobId || !body.jobToken || !verifyJobToken(env.webhookSecret, body.jobId, body.jobToken)) return { ok: false };
	let p = getPending(body.jobId);
	if (p) {
		dropPending(body.jobId);
		clearTimeout(p.timer);
	} else {
		// Restart survivor: claim the durable 'spawned' row (atomic).
		const row = await claimSpawnedJob(body.jobId);
		if (!row) return { ok: false }; // unknown, stopped, or timed out
		p = { ...row, token: await gh.installToken(row.installationId) } as unknown as Pending;
	}
	const repoScope = p.prNumber === 0; // repo-scoped deep audit
	const repo = body.repo ?? p.repo;
	const prNumber = body.prNumber ?? p.prNumber;
	const commitSha = body.commitSha ?? p.commitSha;
	const finish = (status: string, extra: Partial<ReviewRow> = {}) =>
		recordReview({
			installationId: p.installationId,
			repo,
			prNumber,
			prGithubId: body.prGithubId ?? p.prGithubId,
			commitSha,
			lane: "audit",
			status,
			requests: body.requests ?? 0,
			kind: repoScope ? "repo_audit" : "pr_audit",
			...extra,
		}).then(() => undefined);

	try {
		if (!body.repo || typeof body.prNumber !== "number") throw new Error(body.error ?? "audit produced no result");

		// ── Re-check: verdicts grouped per PR (deep = PoC re-runs, static = code check) ──
		if (Array.isArray(body.rechecks) && body.rechecks.length > 0) {
			const byPr = new Map<number, string[]>();
			for (const r of body.rechecks) {
				const [f] = await db
					.select()
					.from(reviewerFindings)
					.where(and(eq(reviewerFindings.repo, repo), eq(reviewerFindings.findingKey, r.finding_key)))
					.limit(1);
				if (!f || f.status === "rejected") continue;
				const resolved = r.status === "resolved";
				const updated = nextStatus(f.status as ReviewerFindingStatus, resolved ? "resolved" : "open");
				await db
					.update(reviewerFindings)
					.set(updated !== f.status ? { status: updated, lastCheckedSha: commitSha } : { lastCheckedSha: commitSha })
					.where(eq(reviewerFindings.id, f.id));
				const line = resolved
					? `✅ re-checked: **resolved** — ${f.title}`
					: `⚠️ re-checked: **still vulnerable** — ${f.title}${r.note ? `\n\n${r.note}` : ""}`;
				const pr = f.prNumber ?? 0;
				if (pr > 0) byPr.set(pr, [...(byPr.get(pr) ?? []), line]);
			}
			for (const [pr, lines] of byPr) {
				await gh.comment(repo, pr, `🔒 Audit re-check on ${commitSha.slice(0, 7)}:\n\n${lines.join("\n\n")}`, p.token);
			}
			await finish("posted", { body: [...byPr.values()].flat().join("\n") });
			return { ok: true };
		}

		// ── First audit: upsert findings, post ONE audit review (PR scope only) ──
		const findings = (Array.isArray(body.findings) ? body.findings : []).map(coerceAuditFinding).filter((f): f is AuditFinding => f !== null);
		const upserted = await upsertAuditFindings(
			repo,
			repoScope ? null : prNumber,
			repoScope ? null : body.prGithubId ?? p.prGithubId,
			p.installationId,
			commitSha,
			findings,
		);
		const preexistingCount = Number(body.preexistingCount ?? 0);
		const bringupNote = (body.bringupNote ?? "").trim();

		// repo-scoped audits have no PR to review on — findings + result pages
		// in the dashboard are the deliverable until Issues: write lands (ISS-177)
		if (repoScope) {
			await finish("posted", { body: (body.summary ?? "").slice(0, 4000), securityCount: upserted.length });
			return { ok: true };
		}

		let diffText = "";
		try {
			diffText = await gh.prDiff(repo, prNumber, p.token);
		} catch {
			// no diff → everything folds into the summary body
		}
		const { positions } = parseDiff(diffText);

		const introduced = upserted.filter(({ finding }) => finding.introduced_by_pr);
		const withLinks = introduced.map(({ row, finding }) => ({ finding, url: findingUrl(env, row.id), status: row.status }));
		const { inline, folded } = splitFindings(
			withLinks.map(({ finding }) => ({ path: finding.path, line: finding.line, severity: finding.severity, category: "security" as const, comment: finding.title })),
			positions,
		);
		const inlineEntries = inline
			.map((f) => withLinks.find(({ finding }) => finding.path === f.path && finding.line === f.line))
			.filter((x): x is (typeof withLinks)[number] => !!x);
		const foldedEntries = folded
			.map((f) => withLinks.find(({ finding }) => finding.path === f.path && finding.line === f.line))
			.filter((x): x is (typeof withLinks)[number] => !!x);

		const bodyText = renderAuditReview({
			summary: (body.summary ?? "").trim(),
			inline: inlineEntries,
			folded: foldedEntries,
			preexistingCount,
			bringupNote,
			staticEvidence: body.staticEvidence === true,
			total: withLinks.length,
		});
		await gh.postReview(
			repo,
			prNumber,
			commitSha,
			bodyText,
			inlineEntries.map(({ finding, url, status }) => ({ path: finding.path, line: finding.line, body: renderAuditInline(finding, url, status) })),
			p.token,
		);
		const posted = await recordReview({
			installationId: p.installationId,
			repo,
			prNumber,
			prGithubId: body.prGithubId ?? p.prGithubId,
			commitSha,
			lane: "audit",
			status: "posted",
			kind: "pr_audit",
			model: body.model ?? env.reviewModel,
			requests: body.requests ?? 0,
			securityCount: withLinks.length,
			qualityCount: 0,
			body: bodyText,
		});
		await linkToPullRequest(posted?.id ?? "", repo, prNumber);
		return { ok: true };
	} catch (err) {
		await finish("failed", { error: String(err).slice(0, 500) });
		return { ok: false };
	}
}
