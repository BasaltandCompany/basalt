// Fix lane (PR Steward): failing CI / merge conflicts / a /fix comment spawn
// an ephemeral sandbox where an agent edits code, and the runner (never the
// model) commits and pushes to the PR branch. Never approves, never merges,
// never touches forks. Every push is commented with a revert command.
// Ported from BasaltandCompany/reviewer src/steward.ts (basalt db singleton).
import { and, eq } from "drizzle-orm";
import { db } from "~/db";
import { reviewerReviews } from "~/db/schema";
import type { PrMeta, PullRequestEvent } from "./github";
import { fixAttempts, getInstallation, globalRequests, hasFixStatus, installCounts, linkToPullRequest, recordReview, type ReviewRow } from "./ledger";
import { ladderFor } from "./caps";
import type { ReviewerDeps } from "./review";
import { dropPending, flySpawn, getPending, makeJobToken, trackPending, verifyJobToken, type Pending } from "./sandbox";
export type FixTrigger = "checks" | "conflict" | "manual";

export type FailingCheck = { name: string; conclusion: string; log: string };

/** Job JSON for the sandbox runner's fix mode (kind === "fix"). */
export type FixJob = {
	jobId: string;
	kind: "fix";
	repo: string;
	prNumber: number;
	prGithubId: number;
	headSha: string;
	headRef: string;
	baseRef: string;
	callbackUrl: string;
	jobToken: string;
	stopUrl: string;
	models: string[];
	conflict: boolean;
	fixInstruction: string | null;
	failingChecks: FailingCheck[];
};

/** Callback body from the runner's fix mode. */
export type FixResultBody = {
	jobId?: string;
	jobToken?: string;
	kind?: "fix";
	attemptKey?: string;
	repo?: string;
	prNumber?: number;
	prGithubId?: number;
	status?: "pushed" | "push_blocked" | "stopped" | "cant_fix";
	pushedSha?: string | null;
	changedFiles?: string[] | null;
	summary?: string | null;
	model?: string;
	requests?: number;
	error?: string | null;
};

/** Pure decision: may the steward act on this PR right now? */
export function stewardGate(g: {
	install: { approved: boolean; enabled: boolean; steward: boolean } | null;
	draft: boolean;
	authorIsBot: boolean;
	closed: boolean;
	isFork: boolean;
	attempts: { in24h: number; atSha: number };
	maxPerDay: number;
	stoppedRecently: boolean;
	auto: boolean;
}): "go" | "skip_closed" | "skip_draft" | "skip_bot" | "skip_unapproved" | "skip_budget" | "skip_no_steward" | "skip_fork" | "skip_stopped" | "skip_attempts" | "skip_same_sha" {
	if (g.closed) return "skip_closed";
	if (g.draft) return "skip_draft";
	if (g.authorIsBot) return "skip_bot";
	if (!g.install?.approved) return "skip_unapproved";
	if (!g.install.enabled) return "skip_budget";
	if (g.auto && !g.install.steward) return "skip_no_steward";
	if (g.isFork) return "skip_fork";
	if (g.auto && g.stoppedRecently) return "skip_stopped";
	if (g.attempts.in24h >= g.maxPerDay) return "skip_attempts";
	if (g.attempts.atSha >= 2) return "skip_same_sha";
	return "go";
}

/** True for skip outcomes that are loud-worthy (a human asked, or a real
 *  auto-trigger the client should know about exactly once). */
export function isLoudSkip(decision: string): boolean {
	return decision === "skip_fork" || decision === "skip_attempts" || decision === "skip_same_sha";
}

export const SKIP_COPY: Record<string, string> = {
	skip_fork: "Basalt steward can't push to fork branches — fork PRs need a human.",
	skip_attempts: "Basalt steward is at its daily attempt limit for this PR — needs a human.",
	skip_same_sha: "Basalt steward already tried this commit twice without success — needs a human.",
};

/** Fix agent prompt. Pure — unit-tested and replayable. */
export function fixAgentSystem(conflict: boolean): string {
	return `You are the Basalt steward: an automated engineer whose job is to make a pull request's failing checks pass. You are working inside a checked-out repository.
${conflict ? "A merge of the base branch has already been attempted and left conflict markers in the working tree. Resolve those conflicts first.\n" : ""}
Rules:
- Fix ONLY what the failing checks or the user instruction require. Keep changes minimal.
- Never edit CI workflow files (.github/workflows), never weaken or delete tests to force them green, never disable the failing check.
- Do NOT run git commands — the runner commits and pushes for you.
- You have at most 2 rounds: run the failing check, edit, re-run. Install dependencies if needed.
Respond with ONLY a JSON object, no prose, no fences:
{"canFix": true, "summary": "2-4 sentences: what you changed and why it fixes the failures"}
If it needs a human (flaky infra, missing credentials, design change): {"canFix": false, "summary": "why not"}`;
}

export function fixAgentUser(checks: FailingCheck[], instruction: string | null): string {
	const checkLines = checks.length
		? checks.map((c) => `- ${c.name} (${c.conclusion})\n  log tail:\n${c.log || "  (no log available)"}`).join("\n")
		: "(no check logs available — find and run the project's checks yourself)";
	return `Failing checks:\n${checkLines}\n\n${instruction ? `User instruction: ${instruction}\n\n` : ""}Fix it now.`;
}

/** Auto-triggers are suppressed for 1h after `@basalt stop` (in-memory; a
 *  deploy resets it, which is acceptable for a courtesy window). */
const stopSuppression = new Map<string, number>();
export function markStopped1h(repo: string, prNumber: number): void {
	stopSuppression.set(`${repo}#${prNumber}`, Date.now());
}
export function stoppedRecently(repo: string, prNumber: number): boolean {
	const key = `${repo}#${prNumber}`;
	const ts = stopSuppression.get(key);
	if (!ts) return false;
	if (Date.now() - ts > 60 * 60 * 1000) {
		stopSuppression.delete(key);
		return false;
	}
	return true;
}

export type FixContext = {
	installationId: number;
	repo: string;
	prNumber: number;
	trigger: FixTrigger;
	instruction?: string | null;
};

/** The fix lane: guard → gather signals → spawn sandbox → (callback later). */
export async function runFixLane(deps: ReviewerDeps, ctx: FixContext): Promise<void> {
	const { env, gh } = deps;
	const base = {
		installationId: ctx.installationId,
		repo: ctx.repo,
		prNumber: ctx.prNumber,
		lane: "fix" as const,
	};
	if (!env.flyApiToken) {
		console.error("[steward] FLY_API_TOKEN not set — fix lane disabled");
		return;
	}

	const install = await getInstallation(ctx.installationId);
	let token: string;
	let meta: PrMeta;
	try {
		token = await gh.installToken(ctx.installationId);
		meta = await gh.prMeta(ctx.repo, ctx.prNumber, token);
	} catch (err) {
		// no prGithubId yet → no upsert key; console is the record
		console.error(`[steward] ${ctx.repo}#${ctx.prNumber} meta fetch failed`, err);
		return;
	}

	const attempts = await fixAttempts(ctx.repo, ctx.prNumber, meta.headSha);
	const decision = stewardGate({
		install,
		draft: meta.draft,
		authorIsBot: meta.authorIsBot,
		closed: false, // meta comes from an open PR endpoint; closed PRs 404 earlier
		isFork: !!meta.headRepo && meta.headRepo !== ctx.repo,
		attempts,
		maxPerDay: env.stewardMaxAttemptsPerDay,
		stoppedRecently: stoppedRecently(ctx.repo, ctx.prNumber),
		auto: ctx.trigger !== "manual",
	});

	if (decision !== "go") {
		if (ctx.trigger === "manual" || isLoudSkip(decision)) {
			const status = decision.replace("skip_", "skipped_");
			await recordReview({
				...base,
				prGithubId: meta.id,
				commitSha: meta.headSha,
				status,
				requests: 0,
			});
			if (isLoudSkip(decision) && ctx.trigger !== "manual" && (await hasFixStatus(ctx.repo, ctx.prNumber, status))) return; // comment once per PR
			try {
				await gh.comment(ctx.repo, ctx.prNumber, SKIP_COPY[decision] ?? "Basalt steward skipped this PR.", token);
			} catch {
				// ledger row still records the skip
			}
		}
		return;
	}

	// Gather the failure evidence (conflict trigger: the merge itself is the failure).
	const failing = ctx.trigger === "conflict" ? [] : await gh.failingChecks(ctx.repo, meta.headSha, token, env.checkLogMaxChars);
	if (ctx.trigger === "checks" && failing.length === 0) return; // webhook race; nothing to fix

	const icounts = await installCounts(ctx.installationId);
	const gcounts = await globalRequests();
	const { models } = ladderFor(env, "fix", icounts, gcounts);

	const jobId = `${ctx.repo.replace("/", "-")}-${ctx.prNumber}-fix-${Date.now()}`;
	// Attempt-scoped ledger key: same-sha retries get -r2, -r3 so each
	// attempt costs against the caps. Fix rows never drive postReview.
	const attemptKey = attempts.atSha > 0 ? `${meta.headSha}-r${attempts.atSha + 1}` : meta.headSha;
	const job: FixJob = {
		jobId,
		kind: "fix",
		repo: ctx.repo,
		prNumber: ctx.prNumber,
		prGithubId: meta.id,
		headSha: meta.headSha,
		headRef: meta.headRef,
		baseRef: meta.baseRef,
		callbackUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-result`,
		jobToken: makeJobToken(env.webhookSecret, jobId),
		stopUrl: `${env.publicUrl}/api/reviewer/internal/sandbox-stop`,
		models,
		conflict: ctx.trigger === "conflict",
		fixInstruction: ctx.instruction ?? null,
		failingChecks: failing,
	};

	// "Starting a fix" ack — manual /fix needs a visible handshake (the gate
	// above already screened skips; trigger stays manual-only so automatic
	// CI-triggered fixes stay silent).
	if (ctx.trigger === "manual") {
		try {
			await gh.comment(ctx.repo, ctx.prNumber, "Starting a fix — the steward will push or report back here.", token);
		} catch {
			// best effort; failures still surface via the timeout/spawn paths
		}
	}
	await recordReview({ ...base, prGithubId: meta.id, commitSha: attemptKey, status: "fixing", requests: 0, sandboxTaskId: jobId });

	const entry: Pending = {
		installationId: ctx.installationId,
		repo: ctx.repo,
		prNumber: ctx.prNumber,
		prGithubId: meta.id,
		commitSha: attemptKey,
		token,
		timer: setTimeout(() => {
			dropPending(jobId);
			void (async () => {
				try {
					await recordReview({ ...base, prGithubId: meta.id, commitSha: attemptKey, status: "failed", error: "sandbox timeout", requests: 0 });
					if (ctx.trigger === "manual") await gh.comment(ctx.repo, ctx.prNumber, "Basalt steward timed out. Try `/fix` again — if it recurs, the fix may be too heavy for the sandbox.", token);
				} catch {
					// best effort
				}
			})();
		}, env.sandboxTimeoutMs),
	};
	trackPending(jobId, entry);

	try {
		await flySpawn(env, job as unknown as Record<string, unknown>, {
			GITHUB_TOKEN: token,
			OPENCODE_API_KEY: env.opencodeApiKey,
			PI_CODING_AGENT_DIR: "/sandbox/pi-config",
			REVIEW_MODEL: env.reviewModel,
			MODELS_LADDER: models.join(","),
			SANDBOX_TIMEOUT_MS: String(env.sandboxTimeoutMs - 60_000),
			CHECK_LOG_MAX_CHARS: String(env.checkLogMaxChars),
		});
	} catch (err) {
		dropPending(jobId);
		try {
			await recordReview({ ...base, prGithubId: meta.id, commitSha: attemptKey, status: "failed", error: `spawn: ${String(err)}`.slice(0, 500), requests: 0 });
			if (ctx.trigger === "manual") await gh.comment(ctx.repo, ctx.prNumber, "Basalt steward failed to start (sandbox spawn error).", token);
		} catch {
			// ledger still records
		}
	}
}

/** synchronize events: fast lane re-reviews the push; we additionally look
 *  for merge conflicts (mergeable_state dirty) and hand those to the fix lane. */
export async function maybeFixConflict(deps: ReviewerDeps, payload: PullRequestEvent): Promise<void> {
	if (!payload.installation?.id) return;
	const { gh } = deps;
	const repo = payload.repository.full_name;
	const prNumber = payload.pull_request.number;
	const install = await getInstallation(payload.installation.id);
	if (!install?.approved || !install.enabled || !install.steward) return;
	try {
		const token = await gh.installToken(payload.installation.id);
		const meta = await gh.prMeta(repo, prNumber, token);
		if (meta.mergeableState !== "dirty" || meta.draft || meta.authorIsBot) return;
		await runFixLane(deps, { installationId: payload.installation.id, repo, prNumber, trigger: "conflict" });
	} catch (err) {
		console.error(`[steward] ${repo}#${prNumber} conflict check failed`, err);
	}
}

/** POST /api/reviewer/internal/sandbox-result for kind === "fix" jobs. */
export async function handleFixResult(deps: ReviewerDeps, body: FixResultBody): Promise<{ ok: boolean }> {
	const { env, gh } = deps;
	if (!body.jobId || !body.jobToken || !verifyJobToken(env.webhookSecret, body.jobId, body.jobToken)) {
		return { ok: false };
	}
	let p = getPending(body.jobId);
	if (p) {
		dropPending(body.jobId);
		clearTimeout(p.timer);
	} else {
		// Restart survivor: claim the durable 'fixing' ledger row (atomic).
		const [row] = await db
			.update(reviewerReviews)
			.set({ status: "processing" })
			.where(and(eq(reviewerReviews.sandboxTaskId, body.jobId), eq(reviewerReviews.status, "fixing")))
			.returning();
		if (!row) return { ok: false }; // unknown, already handled, or timed out
		p = { ...row, token: await deps.gh.installToken(row.installationId) } as unknown as Pending;
	}

	const attemptKey = body.attemptKey ?? p.commitSha;
	const record = (status: string, extra: Partial<ReviewRow> = {}) =>
		recordReview({
			installationId: p.installationId,
			repo: body.repo ?? p.repo,
			prNumber: body.prNumber ?? p.prNumber,
			prGithubId: body.prGithubId ?? p.prGithubId,
			commitSha: attemptKey,
			lane: "fix",
			status,
			requests: body.requests ?? 0,
			model: body.model,
			...extra,
		});

	try {
		if (body.status === "pushed" && body.pushedSha) {
			const files = (body.changedFiles ?? []).join(", ");
			// Deterministic FIRST configured login with a blank-list fallback (the
			// list order is set so the current login is first). GitHub App bots must
			// be mentioned WITH the [bot] suffix or the text won't link/notify.
			const stopLogin = env.botLogin.split(",").map((s) => s.trim()).filter(Boolean)[0] ?? "basalt-company";
			const stopMention = `@${stopLogin.replace(/\[bot\]$/, "")}[bot]`;
			const comment = `**Basalt steward pushed a fix** to this PR\n\n${body.summary?.trim() || "Changed the PR so its failing checks pass."}\n\n${files ? `Files: \`${files}\`\n` : ""}Revert with:\n\`\`\`\ngit revert ${body.pushedSha}\n\`\`\`\n\n---\nAutomated fix by **Basalt** — reply \`/fix <what>\` to iterate, \`${stopMention} stop\` to step back.`;
			await gh.comment(body.repo ?? p.repo, body.prNumber ?? p.prNumber, comment, p.token);
			const posted = await record("pushed", { commitSha: attemptKey });
			await linkToPullRequest(posted?.id ?? "", body.repo ?? p.repo, body.prNumber ?? p.prNumber);
			return { ok: true };
		}
		if (body.status === "push_blocked") {
			await gh.comment(body.repo ?? p.repo, body.prNumber ?? p.prNumber, "Basalt steward couldn't push the fix — the branch rejected the push (branch protection?). Needs a human.", p.token);
			await record("push_blocked");
			return { ok: true };
		}
		if (body.status === "stopped") {
			await gh.comment(body.repo ?? p.repo, body.prNumber ?? p.prNumber, "Basalt steward stepped back before pushing — no changes were made.", p.token);
			await record("stopped");
			return { ok: true };
		}
		if (body.status === "cant_fix") {
			await gh.comment(body.repo ?? p.repo, body.prNumber ?? p.prNumber, `Basalt steward couldn't produce a fix — needs a human.${body.summary ? `\n\n${body.summary.trim()}` : ""}`, p.token);
			await record("cant_fix");
			return { ok: true };
		}
		throw new Error(body.error ?? "sandbox produced no fix result");
	} catch (err) {
		await record("failed", { error: String(err).slice(0, 500) });
		return { ok: false };
	}
}
