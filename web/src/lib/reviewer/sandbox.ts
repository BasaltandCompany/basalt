// Deep lane: spawn an ephemeral Fly Machine per /review deep command, wait
// for its callback on /api/reviewer/internal/sandbox-result, post the review.
// The sandbox holds only: the repo checkout, a short-lived installation
// token, the model key, and the job token. No basalt data, no app key.
// Ported from BasaltandCompany/reviewer src/sandbox.ts (basalt db singleton).
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { reviewerReviews } from "~/db/schema";
import { parseReviewJson } from "./parse";
import { renderInlineBody, renderReview } from "./render";
import type { IssueCommentEvent, PrMeta } from "./github";
import { claimSpawnedJob, getInstallation, globalRequests, installCounts, linkToPullRequest, recordReview, type ReviewRow } from "./ledger";
import type { ReviewerDeps } from "./review";
import { ladderFor } from "./caps";
import { evaluateApprovals } from "./approvals";

export function makeJobToken(secret: string, jobId: string): string {
	return createHmac("sha256", secret).update(jobId).digest("hex");
}

export function verifyJobToken(secret: string, jobId: string, token: string): boolean {
	const expected = makeJobToken(secret, jobId);
	const a = Buffer.from(expected);
	const b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}

export type Pending = {
	installationId: number;
	repo: string;
	prNumber: number;
	prGithubId: number;
	commitSha: string;
	token: string;
	timer: NodeJS.Timeout;
	stopped?: boolean; // set via the sandbox-stop endpoint; runner checks before pushing
	chainFix?: boolean; // /ship: after this review posts, one fix attempt + approvals eval
	meta?: PrMeta; // kept for the approvals eval
};
const pending = new Map<string, Pending>();

export function trackPending(jobId: string, entry: Pending): void {
	pending.set(jobId, entry);
}
export function getPending(jobId: string): Pending | undefined {
	return pending.get(jobId);
}
export function dropPending(jobId: string): void {
	pending.delete(jobId);
}
export function markStopped(jobId: string): void {
	const p = pending.get(jobId);
	if (p) p.stopped = true;
}
export function pendingStopped(jobId: string): boolean {
	return pending.get(jobId)?.stopped ?? false;
}

/** Stop every in-flight job for a PR (the `@basalt stop` comment path — the
 *  stop doesn't know jobIds). Repo-scoped jobs (prNumber 0 — weekly deep
 *  audits) also match any stop on their repo. Returns true when something
 *  was stopped. */
export function stopFixFor(repo: string, prNumber: number): boolean {
	let found = false;
	for (const p of pending.values()) {
		if (p.repo === repo && (p.prNumber === prNumber || p.prNumber === 0)) {
			p.stopped = true;
			found = true;
		}
	}
	return found;
}

/** Repos with in-flight jobs — the weekly audit trigger's in-flight dedupe. */
export function pendingRepos(): string[] {
	return [...new Set([...pending.values()].map((p) => p.repo))];
}
export type MachineSizing = { cpus: number; memoryMb: number };

export const SIZING = {
	review: { cpus: 2, memoryMb: 2048 },
	fix: { cpus: 2, memoryMb: 2048 },
	finding_fix: { cpus: 2, memoryMb: 2048 },
	auditStatic: { cpus: 2, memoryMb: 2048 }, // cheap per-PR scan — no services, no runtime
	auditDeep: { cpus: 4, memoryMb: 4096 }, // weekly deep audit — bring-up runs postgres + redis + the app
} as const;

export async function flySpawn(env: ReviewerDeps["env"], job: Record<string, unknown>, machineEnv: Record<string, string>, sizing: MachineSizing = SIZING.review): Promise<void> {
	if (!env.flyApiToken) throw new Error("FLY_API_TOKEN not set — deep lane disabled");
	const res = await fetch(`https://api.machines.dev/v1/apps/${env.flySandboxApp}/machines`, {
		method: "POST",
		headers: { Authorization: `Bearer ${env.flyApiToken}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			name: `review-${job.jobId}`,
			config: {
				image: env.sandboxImage,
				env: { JOB_JSON: JSON.stringify(job), ...machineEnv },
				// cpu_kind is REQUIRED by the machines.dev API (omission → 400)
				guest: { cpu_kind: "shared", cpus: sizing.cpus, memory_mb: sizing.memoryMb },
				auto_destroy: true,
			},
		}),
	});
	if (!res.ok) throw new Error(`fly machine create failed: ${res.status} ${await res.text()}`);
}

export async function runDeepLane(deps: ReviewerDeps, payload: IssueCommentEvent, opts?: { chainFix?: boolean }): Promise<void> {
	const { env, gh } = deps;
	const repo = payload.repository.full_name;
	const prNumber = payload.issue.number;
	const installationId = payload.installation?.id;
	if (!installationId) return;

	const install = await getInstallation(installationId);
	if (!install?.approved || !install.enabled) return;

	let token: string;
	let meta;
	try {
		token = await gh.installToken(installationId);
		meta = await gh.prMeta(repo, prNumber, token);
	} catch (err) {
		console.error("[deep] meta fetch failed", err);
		return;
	}
	const base = {
		installationId,
		repo,
		prNumber,
		prGithubId: meta.id,
		commitSha: meta.headSha,
		lane: "deep" as const,
	};

	const icounts = await installCounts(installationId);
	const { models, onlyFallback } = ladderFor(env, "deep", icounts, await globalRequests());
	if (icounts.deep >= env.installMonthlyDeep) {
		await recordReview({ ...base, status: "skipped_budget", requests: 0 });
		return;
	}

	// Redelivery dedupe, ATOMIC: one /review often arrives twice seconds apart;
	// naive check-then-spawn (TOCTOU) double-spawns machines whose ledger rows
	// upsert-collapse into one row — the second machine's callback 401s
	// forever. Instead, claim the (prGithubId, commitSha, lane) slot with the
	// spawn row itself: onConflictDoUpdate takes over ONLY when the existing
	// row is terminal or stale (>30 min — a stuck sentinel), so a concurrent
	// second delivery loses the returning() check and skips. Lane-specific
	// (deep rows can't collide with audit rows) and sha-specific (a new push
	// after a review is a fresh slot).
	const jobId = `${repo.replace("/", "-")}-${prNumber}-${Date.now()}`;
	const [claim] = await db
		.insert(reviewerReviews)
		.values({
			...base,
			prGithubId: meta.id,
			commitSha: meta.headSha,
			status: "spawned",
			sandboxTaskId: jobId,
			requests: 0,
		})
		.onConflictDoUpdate({
			target: [reviewerReviews.prGithubId, reviewerReviews.commitSha, reviewerReviews.lane],
			// created_at from the DB clock: the staleness WHERE uses now(), so an
			// app/DB clock skew could make a just-claimed row look stale (or block
			// a live one) if the app set it from its own clock.
			set: { status: "spawned", sandboxTaskId: jobId, error: null, body: null, requests: 0, createdAt: sql`now()` },
			where: sql`reviewer_reviews.status not in ('spawned', 'processing') or reviewer_reviews.created_at < now() - interval '30 minutes'`,
			})
		.returning({ sandboxTaskId: reviewerReviews.sandboxTaskId });
	if (claim?.sandboxTaskId !== jobId) return; // in-flight elsewhere — skip quietly

	const job = {
		jobId,
		repo,
		prNumber,
		prGithubId: meta.id,
		commitSha: meta.headSha,
		callbackUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-result`,
		jobToken: makeJobToken(env.webhookSecret, jobId),
		models, // the sandbox walks the ladder itself
		onlyFallback,
	};

	const timer = setTimeout(() => {
		const p = getPending(jobId);
		if (!p) return;
		dropPending(jobId);
		void (async () => {
			try {
				await gh.comment(repo, prNumber, "🪨 Deep review timed out. Try `/review` again — if it recurs, the diff may be too heavy for the sandbox.", p.token);
			} catch {
				// best effort
			}
			await recordReview({ ...base, status: "failed", error: "sandbox timeout", requests: 0 });
		})();
	}, env.sandboxTimeoutMs);

	// "Starting a deep review" — the sandbox takes a minute to spin up; don't
	// leave the command author wondering whether the command was seen.
	try {
		await gh.comment(repo, prNumber, "🪨 Starting a deep review — results post here in a few minutes.", token);
	} catch {
		// best effort; the review will still post when the sandbox reports back
	}
	trackPending(jobId, { ...base, token, timer, chainFix: opts?.chainFix, meta });

	try {
		// The claim row above IS the durable spawn record (status "spawned",
		// sandboxTaskId = jobId) — claimSpawnedJob finds it even after a
		// restart of this auto-stop process.
		await flySpawn(env, job, {
			GITHUB_TOKEN: token, // short-lived installation token, this repo only
			OPENCODE_API_KEY: env.opencodeApiKey,
			PI_CODING_AGENT_DIR: "/sandbox/pi-config",
			REVIEW_MODEL: env.reviewModel,
			TEST_MODEL: env.testModel,
			MODELS_LADDER: models.join(","),
			SANDBOX_TIMEOUT_MS: String(env.sandboxTimeoutMs - 60_000), // runner leaves margin to report
		});
	} catch (err) {
		dropPending(jobId);
		try {
			await gh.comment(repo, prNumber, "🪨 Deep review failed to start (sandbox spawn error).", token);
		} catch {
			// ledger below still records
		}
		// failed is TERMINAL for the claim: a dead spawn must not block
		// subsequent /review commands for the staleness window.
		await recordReview({ ...base, status: "failed", error: `spawn: ${String(err)}`.slice(0, 500), requests: 0 });
	}
}

export type SandboxResultBody = {
	jobId?: string;
	jobToken?: string;
	repo?: string;
	prNumber?: number;
	prGithubId?: number;
	commitSha?: string;
	model?: string;
	requests?: number;
	reviewJson?: string | null;
	reviewMarkdown?: string | null;
	testReport?: string | null;
	testsPassed?: number | null;
	testsFailed?: number | null;
	error?: string | null;
};

/** POST /api/reviewer/internal/sandbox-result — the sandbox's phase-2 report. */
export async function handleSandboxResult(deps: ReviewerDeps, body: SandboxResultBody): Promise<{ ok: boolean }> {
	const { env, gh } = deps;
	if (!body.jobId || !body.jobToken || !verifyJobToken(env.webhookSecret, body.jobId, body.jobToken)) {
		return { ok: false };
	}
	let p = getPending(body.jobId);
	if (p) {
		dropPending(body.jobId);
		clearTimeout(p.timer);
	} else {
		// Restart survivor: the auto-stop machine woke a fresh process that
		// never saw this spawn. Claim the durable 'spawned' ledger row instead —
		// atomic so a concurrent retry or live process can't double-process.
		const row = await claimSpawnedJob(body.jobId);
		if (!row) return { ok: false }; // unknown, already handled, or timed out
		p = { ...row, token: (await gh.installToken(row.installationId)) } as unknown as Pending;
	}

	const model = body.model ?? env.reviewModel;
	const finish = (status: string, extra: Partial<ReviewRow>) =>
		recordReview({
			installationId: p.installationId,
			repo: p.repo,
			prNumber: p.prNumber,
			prGithubId: body.prGithubId ?? p.prGithubId,
			commitSha: body.commitSha ?? p.commitSha,
			lane: "deep",
			status,
			requests: body.requests ?? 0,
			...extra,
		});

	try {
		// TEMP DEBUG (deep-lane 401/no-review hunt): log the report shape
		console.error(
			`[sandbox-result] jobId=${body.jobId} kind=review reviewJson=${body.reviewJson ? `len=${body.reviewJson.length}` : "null"} reviewMarkdown=${body.reviewMarkdown ? `len=${body.reviewMarkdown.length}` : "null"}`,
		);
		const review = body.reviewJson ? parseReviewJson(body.reviewJson) : null;
		console.error(`[sandbox-result] parseReviewJson → ${review ? `summary=${JSON.stringify(review.summary.slice(0, 80))} findings=${review.findings.length}` : "null"}`);
		// commitSha: the runner's review report doesn't carry it — fall back to
		// the spawn context (pending entry or claimed ledger row). This missing
		// fallback silently killed every deep review ("no review" + 401).
		const commitSha = body.commitSha ?? p.commitSha;
		if (review && body.repo && body.prNumber && commitSha) {
			const bodyText = renderReview(review, {
				folded: [], // the sandbox validates positions against its own checkout; a 422 retry folds them server-side
				skippedFiles: [],
				lane: "deep",
				testReport: body.testReport ?? null,
			});
			await gh.postReview(
				body.repo,
				body.prNumber,
				commitSha,
				bodyText,
				review.findings.map((f) => ({ path: f.path, line: f.line, body: renderInlineBody(f) })),
				p.token,
			);
			const posted = await recordReview({
				installationId: p.installationId,
				repo: body.repo,
				prNumber: body.prNumber,
				prGithubId: body.prGithubId ?? p.prGithubId,
				commitSha,
				lane: "deep",
				status: "posted",
				model,
				fallbackUsed: model !== env.reviewModel,
				requests: body.requests ?? 0,
				securityCount: review.findings.filter((f) => f.category === "security").length,
				qualityCount: review.findings.filter((f) => f.category === "quality").length,
				testsPassed: body.testsPassed ?? null,
				testsFailed: body.testsFailed ?? null,
				body: bodyText,
			});
			await linkToPullRequest(posted?.id ?? "", body.repo, body.prNumber);
			// Approvals (observe/active) + the /ship chain: deep review posted →
			// evaluate the repo's approval policy, and (if it found problems) one
			// steward fix attempt. Dynamic import: steward imports this module.
			if (p.meta) {
				await evaluateApprovals(deps, {
					installationId: p.installationId,
					repo: body.repo,
					prNumber: body.prNumber,
					prGithubId: body.prGithubId ?? p.prGithubId,
					headSha: commitSha,
					meta: p.meta,
					review,
					lane: "deep",
				});
			}
			if (p.chainFix && review.findings.length > 0) {
				const { runFixLane } = await import("./steward");
				void runFixLane(deps, { installationId: p.installationId, repo: body.repo, prNumber: body.prNumber, trigger: "manual" });
			}
			return { ok: true };
		}
		if (body.reviewMarkdown && body.repo && body.prNumber) {
			await gh.postReview(body.repo, body.prNumber, commitSha, body.reviewMarkdown, [], p.token);
			await recordReview({
				installationId: p.installationId,
				repo: body.repo,
				prNumber: body.prNumber,
				prGithubId: body.prGithubId ?? p.prGithubId,
				commitSha,
				lane: "deep",
				status: "posted",
				model,
				fallbackUsed: true,
				requests: body.requests ?? 0,
				testsPassed: body.testsPassed ?? null,
				testsFailed: body.testsFailed ?? null,
				body: body.reviewMarkdown,
			});
			return { ok: true };
		}
		throw new Error(body.error ?? "sandbox produced no review");
	} catch (err) {
		console.error(`[sandbox-result] handler threw: ${String(err).slice(0, 300)}`);
		try {
			await finish("failed", { error: String(err).slice(0, 500) });
		} catch (finishErr) {
			console.error(`[sandbox-result] finish also threw: ${String(finishErr).slice(0, 300)}`);
		}
		return { ok: false };
	}
}
