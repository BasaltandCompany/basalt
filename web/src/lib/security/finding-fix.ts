// Fix requests — the one-click "open a fix PR" path shared by security
// findings (/admin/security) and PR reviews (/admin/github/reviews). Creates
// a fix_requests row, spawns the shared sandbox (kind "finding_fix"), and
// the callback lands the PR URL back on this row + the finding/review card.
// Guardrails mirror the steward: max 3 attempts per target per day.
import { and, eq, gte, isNotNull, sql } from "drizzle-orm";
import { db } from "~/db";
import { fixRequests, reviewerFindings, reviewerInstallations, reviewerReviews, securityFindings } from "~/db/schema";
import { flySpawn, makeJobToken, verifyJobToken } from "~/lib/reviewer/sandbox";
import { ladderFor } from "~/lib/reviewer/caps";
import { getInstallation, installCounts, globalRequests, linkEntity } from "~/lib/reviewer/ledger";
import type { ReviewerDeps } from "~/lib/reviewer/review";
import { revalidate } from "@solidjs/router";

export type FixRequestSource =
	| { kind: "security_finding"; findingId: string }
	| { kind: "pr_review"; reviewId: string }
	| { kind: "reviewer_finding"; reviewerFindingId: string };

const MAX_ATTEMPTS_PER_DAY = 3;

export type FindingFixJob = {
	jobId: string;
	kind: "finding_fix";
	repo: string;
	installationId: number;
	callbackUrl: string;
	jobToken: string;
	stopUrl: string;
	models: string[];
	baseRef: string; // repo default branch
	branchName: string; // basalt/fix-<slug>
	title: string; // PR title
	instruction: string; // the fix text + context the agent applies
};

export async function defaultBranch(repo: string, token: string): Promise<string> {
	const res = await fetch(`https://api.github.com/repos/${repo}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
	});
	if (!res.ok) return "main";
	const j = (await res.json()) as { default_branch?: string };
	return j.default_branch ?? "main";
}

/** Resolve a finding to (repo, installation, instruction). Findings store the
 *  repo BASENAME in `where` (scan.ts convention); the owner comes from the
 *  company's approved reviewer installation. Infra/site findings have no repo
 *  → not machine-fixable. */
export async function resolveFindingTarget(deps: ReviewerDeps, findingId: string): Promise<{ repo: string; installationId: number; title: string; instruction: string }> {
	const [f] = await db.select().from(securityFindings).where(eq(securityFindings.id, findingId)).limit(1);
	if (!f) throw new Error("finding not found");
	const [inst] = await db
		.select()
		.from(reviewerInstallations)
		.where(and(eq(reviewerInstallations.companyId, f.companyId), eq(reviewerInstallations.approved, true), eq(reviewerInstallations.enabled, true)))
		.limit(1);
	if (!inst) throw new Error("no approved reviewer installation for this company — map the installation first");
	if (!f.where || f.where.includes("://") || f.where.includes(".")) throw new Error("finding is not repo-scoped (site/infra) — fix manually");
	const repo = `${inst.accountLogin}/${f.where}`;
	return {
		repo,
		installationId: inst.installationId,
		title: `Fix: ${f.title}`,
		instruction: `Security finding from the weekly Basalt audit:\n\nTitle: ${f.title}\nLocation: ${f.where}\nSeverity: ${f.severity}\nDetail: ${f.detail}\n\nRequired fix:\n${f.fixText}`,
	};
}

/** Resolve an audit-lane finding to (repo, installation, instruction). */
export async function resolveReviewerFindingTarget(reviewerFindingId: string): Promise<{
	repo: string;
	installationId: number;
	title: string;
	instruction: string;
}> {
	const [f] = await db.select().from(reviewerFindings).where(eq(reviewerFindings.id, reviewerFindingId)).limit(1);
	if (!f) throw new Error("finding not found");
	if (f.status === "rejected") throw new Error("finding was rejected by the owner — fix not available");
	return {
		repo: f.repo,
		installationId: f.installationId,
		title: `Fix: ${f.title}`,
		instruction: `Security finding from the Basalt audit of ${f.repo}${f.prNumber ? `#${f.prNumber}` : ""}:

Title: ${f.title}
Severity: ${f.severity}${f.cwe ? ` · ${f.cwe}` : ""}

Trace:
${f.traceMd}

Evidence:
${f.evidenceMd}

Required fix: ${f.suggestionMd ? `apply exactly this change:\n${f.suggestionMd}` : "patch the flagged behavior minimally so the PoC no longer reproduces."}`,
	};
}

/** Resolve a PR review to (repo, installation, instruction) from the stored
 *  review body. */
export async function resolveReviewTarget(reviewId: string): Promise<{ repo: string; installationId: number; title: string; instruction: string }> {
	const [r] = await db.select().from(reviewerReviews).where(eq(reviewerReviews.id, reviewId)).limit(1);
	if (!r) throw new Error("review not found");
	if (!r.body) throw new Error("review has no stored body to fix from");
	return {
		repo: r.repo,
		installationId: r.installationId,
		title: `Fix findings from Basalt review (${r.repo}#${r.prNumber})`,
		instruction: `Findings from the automated Basalt review of ${r.repo}#${r.prNumber}. Address the security and quality findings below in the current code:\n\n${r.body}`,
	};
}

/** Create + spawn a fix request. Throws on guardrail/lookup failure — the
 *  API route turns that into a 4xx for the admin UI. */
export async function createFixRequest(deps: ReviewerDeps, source: FixRequestSource): Promise<{ id: string }> {
	if (!deps.env.flyApiToken) throw new Error("FLY_API_TOKEN not set — fix requests disabled");

	const target =
		source.kind === "security_finding"
			? await resolveFindingTarget(deps, source.findingId)
			: source.kind === "reviewer_finding"
				? await resolveReviewerFindingTarget(source.reviewerFindingId)
				: await resolveReviewTarget(source.reviewId);

	// Guardrail: attempts per target per day.
	const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
	const perTarget =
		source.kind === "security_finding"
			? eq(fixRequests.findingId, source.findingId)
			: source.kind === "reviewer_finding"
				? eq(fixRequests.reviewerFindingId, source.reviewerFindingId)
				: eq(fixRequests.reviewId, source.reviewId);
	const attempts = await db
		.select({ id: fixRequests.id })
		.from(fixRequests)
		.where(and(perTarget, gte(fixRequests.createdAt, dayAgo)));
	if (attempts.length >= MAX_ATTEMPTS_PER_DAY) throw new Error("daily attempt limit reached for this target (3) — needs a human");

	// Result-page fix button: honest monthly cap per installation.
	if (source.kind === "reviewer_finding") {
		const monthStart = new Date();
		monthStart.setUTCDate(1);
		monthStart.setUTCHours(0, 0, 0, 0);
		const [used] = await db
			.select({ n: sql<number>`count(*)::int` })
			.from(fixRequests)
			.where(
				and(
					eq(fixRequests.installationId, target.installationId),
					isNotNull(fixRequests.reviewerFindingId),
					gte(fixRequests.createdAt, monthStart),
				),
			);
		if ((used?.n ?? 0) >= deps.env.installMonthlyFixRequests) {
			throw new Error(`monthly fix cap reached for this installation (${deps.env.installMonthlyFixRequests}) — ask Basalt to raise it`);
		}
	}

	const install = await getInstallation(target.installationId);
	if (!install) throw new Error("installation not found");
	const icounts = await installCounts(target.installationId);
	const gcounts = await globalRequests();
	const { models } = ladderFor(deps.env, "fix", icounts, gcounts);

	const token = await deps.gh.installToken(target.installationId);
	const base = await defaultBranch(target.repo, token);
	const jobId = `${target.repo.replace("/", "-")}-finding-fix-${Date.now()}`;
	const slug =
		source.kind === "security_finding"
			? `finding-${source.findingId.slice(0, 8)}`
			: source.kind === "reviewer_finding"
				? `security-fix-${source.reviewerFindingId.slice(0, 8)}`
				: `review-${source.reviewId.slice(0, 8)}`;
	const job: FindingFixJob = {
		jobId,
		kind: "finding_fix",
		repo: target.repo,
		installationId: target.installationId,
		callbackUrl: `${deps.env.publicUrl}/api/reviewer/internal/sandbox-result`,
		jobToken: makeJobToken(deps.env.webhookSecret, jobId),
		stopUrl: `${deps.env.publicUrl}/api/reviewer/internal/sandbox-stop`,
		models,
		baseRef: base,
		branchName: `basalt/fix-${slug}`,
		title: target.title,
		instruction: target.instruction,
	};

	const [row] = await db
		.insert(fixRequests)
		.values({
			...(source.kind === "security_finding"
				? { findingId: source.findingId }
				: source.kind === "reviewer_finding"
					? { reviewerFindingId: source.reviewerFindingId }
					: { reviewId: source.reviewId }),
			installationId: target.installationId,
			repo: target.repo,
			status: "running",
			sandboxTaskId: jobId,
		})
		.returning({ id: fixRequests.id });

	void flySpawn(deps.env, job as unknown as Record<string, unknown>, {
		GITHUB_TOKEN: token,
		OPENCODE_API_KEY: deps.env.opencodeApiKey,
		PI_CODING_AGENT_DIR: "/sandbox/pi-config",
		REVIEW_MODEL: deps.env.reviewModel,
		MODELS_LADDER: models.join(","),
		SANDBOX_TIMEOUT_MS: String(deps.env.sandboxTimeoutMs - 60_000),
	}).catch(async (err) => {
		await db.update(fixRequests).set({ status: "failed", error: `spawn: ${String(err)}`.slice(0, 500) }).where(eq(fixRequests.id, row!.id));
	});
	// Request-fix lifecycle: a line-local suggestion means the fix is already
	// on the table (fix_suggested); otherwise a job is now actively fixing.
	if (source.kind === "reviewer_finding") {
		const [f] = await db.select().from(reviewerFindings).where(eq(reviewerFindings.id, source.reviewerFindingId)).limit(1);
		if (f && (f.status === "open" || f.status === "proven")) {
			await db.update(reviewerFindings).set({ status: f.suggestionMd ? "fix_suggested" : "fixing" }).where(eq(reviewerFindings.id, f.id));
		}
	}

	return { id: row!.id };
}
/** Named-step readiness check for the one-click fix pipeline. Env checks are
 *  free; the Fly + GitHub steps are real network probes so a broken deploy
 *  names its broken dependency instead of dying inside a button click.
 *  Called by the admin "Test fix pipeline" action — not on page render.
 */
export async function checkFixPipeline(deps: ReviewerDeps): Promise<{ ok: boolean; steps: { name: string; ok: boolean; detail: string }[] }> {
	const env = deps.env;
	const steps: { name: string; ok: boolean; detail: string }[] = [
		{ name: "GitHub app credentials", ok: !!env.githubAppId && !!env.githubPrivateKey, detail: env.githubAppId && env.githubPrivateKey ? "app id + key set" : "REVIEWER_GITHUB_APP_ID / REVIEWER_GITHUB_APP_PRIVATE_KEY missing" },
		{ name: "Fly token", ok: !!env.flyApiToken, detail: env.flyApiToken ? "set" : "FLY_API_TOKEN missing on the dashboard deploy — fix requests disabled" },
		{
			name: "Fly sandbox app",
			ok: !!env.flySandboxApp,
			detail: !env.flySandboxApp
				? "FLY_SANDBOX_APP missing — set it to the sandbox app name"
				: env.flySandboxApp === "basalt-reviewer-sandbox"
					? `${env.flySandboxApp} (default — set FLY_SANDBOX_APP if your sandbox app is named differently)`
					: env.flySandboxApp,
		},
		{
			name: "Sandbox callback",
			ok: !!env.webhookSecret && !!(env.publicUrl ?? "") && !env.publicUrl.includes("localhost"),
			detail: !env.webhookSecret
				? "REVIEWER_WEBHOOK_SECRET missing"
				: !env.publicUrl
					? "PUBLIC_URL missing — the sandbox cannot call back"
					: env.publicUrl.includes("localhost")
						? `${env.publicUrl} — localhost: the sandbox cannot call back; set PUBLIC_URL to the deployed origin`
						: env.publicUrl,
		},
	];
	if (env.flyApiToken && env.flySandboxApp) {
		try {
			const res = await fetch(`https://api.machines.dev/v1/apps/${env.flySandboxApp}/machines`, {
				headers: { Authorization: `Bearer ${env.flyApiToken}` },
				signal: AbortSignal.timeout(10_000),
			});
			// A 200 with zero machines is the spun-down/deleted sandbox case (the
			// December outage mode) — "reachable" would be a false-ready.
			const machines = res.ok ? ((await res.json()) as { id?: string }[] | null) : null;
			const machineCount = Array.isArray(machines) ? machines.length : -1;
			steps.push({
				name: `Fly sandbox app (${env.flySandboxApp})`,
				ok: res.ok && machineCount !== 0,
				detail: !res.ok
					? `machines API said ${res.status} — ${res.status === 404 ? "app not found (renamed or deleted?)" : res.status === 401 ? "token rejected" : "see flyctl logs"}`
					: machineCount === 0
						? "app reachable but 0 machines — spun down or scaled to zero; fix-request spawns would need the app started"
						: `machines API reachable (${machineCount} machine${machineCount === 1 ? "" : "s"})`,
			});
		} catch (e) {
			steps.push({ name: `Fly sandbox app (${env.flySandboxApp})`, ok: false, detail: `machines API unreachable: ${String(e instanceof Error ? e.message : e).slice(0, 120)}` });
		}
	}
	if (env.githubAppId && env.githubPrivateKey) {
		try {
			const [inst] = await db
				.select({ installationId: reviewerInstallations.installationId })
				.from(reviewerInstallations)
				.where(eq(reviewerInstallations.approved, true))
				.limit(1);
			if (!inst) {
				steps.push({ name: "Installation token", ok: false, detail: "no approved reviewer installation to mint a token for" });
			} else {
				let timerId: ReturnType<typeof setTimeout> | undefined;
				try {
					// Late-rejection guard: if the timeout wins the race and the mint later
					// fails, an unhandled rejection would crash the server. The catch is
					// attached to the ORIGINAL promise (not raced through) so fast failures
					// still reach the race and name the broken step.
					const mint = deps.gh.installToken(inst.installationId);
					mint.catch(() => {});
					const timeout = new Promise<never>((_, reject) => {
						timerId = setTimeout(() => reject(new Error("timed out after 10s")), 10_000);
					});
					await Promise.race([mint, timeout]);
					steps.push({ name: "Installation token", ok: true, detail: `minted for installation ${inst.installationId}` });
				} catch (e) {
					steps.push({ name: "Installation token", ok: false, detail: `mint failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}` });
				} finally {
					if (timerId) clearTimeout(timerId); // a fast mint must not leave a 10s dangling timer
				}
			}
		} catch (e) {
			// a transient DB failure must never read as "ready" with the mint untested
			steps.push({ name: "Installation token", ok: false, detail: `could not read reviewer installations: ${String(e instanceof Error ? e.message : e).slice(0, 140)}` });
		}
	}
	return { ok: steps.every((s) => s.ok), steps };
}


export type FindingFixResultBody = {
	jobId?: string;
	jobToken?: string;
	kind?: "finding_fix";
	status?: "opened" | "push_blocked" | "cant_fix" | "stopped";
	prUrl?: string | null;
	prNumber?: number | null;
	branchName?: string | null;
	summary?: string | null;
	model?: string;
	requests?: number;
	error?: string | null;
};

/** Callback for kind === "finding_fix" jobs: land the PR on the fix_requests
 *  row, the finding, and the entity graph. Job-token verified by the caller
 *  (the sandbox-result route). */
export async function handleFindingFixResult(secret: string, body: FindingFixResultBody): Promise<{ ok: boolean }> {
	if (!body.jobId || !body.jobToken || !verifyJobToken(secret, body.jobId, body.jobToken)) return { ok: false };
	const [row] = await db.select().from(fixRequests).where(eq(fixRequests.sandboxTaskId, body.jobId)).limit(1);
	if (!row) return { ok: false }; // unknown or already handled

	if (body.status === "opened" && body.prUrl) {
		await db
			.update(fixRequests)
			.set({ status: "opened", prUrl: body.prUrl, prNumber: body.prNumber ?? null })
			.where(eq(fixRequests.id, row.id));
		// Cross-reference the PR on the source card; links degrade gracefully if
		// the target row is ever deleted.
		if (row.findingId) {
			await db.update(securityFindings).set({ prUrl: body.prUrl }).where(eq(securityFindings.id, row.findingId));
			await linkEntity("security_finding", row.findingId, "pull_request", `pr:${row.repo}#${body.prNumber ?? "?"}`, body.prUrl);
		}
		if (row.reviewerFindingId) {
			await db.update(reviewerFindings).set({ fixRef: body.prUrl, status: "fix_suggested" }).where(eq(reviewerFindings.id, row.reviewerFindingId));
			await linkEntity("reviewer_finding", row.reviewerFindingId, "pull_request", `pr:${row.repo}#${body.prNumber ?? "?"}`, body.prUrl);
		}
		if (row.reviewId) {
			await linkEntity("pr_review", row.reviewId, "pull_request", `pr:${row.repo}#${body.prNumber ?? "?"}`, body.prUrl);
		}
		nudgeOpenTabs();
		return { ok: true };
	}
	const status = body.status === "cant_fix" ? "cant_fix" : body.status === "stopped" ? "stopped" : "failed";
	await db
		.update(fixRequests)
		.set({ status, error: (body.summary ?? body.error ?? "no fix produced").slice(0, 500) })
		.where(eq(fixRequests.id, row.id));
	// A failed fix attempt puts the finding back where the audit left it.
	if (row.reviewerFindingId) {
		const [f] = await db.select().from(reviewerFindings).where(eq(reviewerFindings.id, row.reviewerFindingId)).limit(1);
		if (f && (f.status === "fixing" || f.status === "fix_suggested")) {
			await db.update(reviewerFindings).set({ status: f.staticOnly ? "open" : "proven" }).where(eq(reviewerFindings.id, f.id));
		}
	}
	nudgeOpenTabs();
	return { ok: true };
}

/** Push the outcome to any open /admin/security tab. Key of
 *  getSecurityFindingsQuery — literal to avoid a circular import. No-op
 *  when not in a router request context. */
function nudgeOpenTabs() {
	try {
		revalidate("security-findings");
	} catch {
		// outside a request context — harmless
	}
}
