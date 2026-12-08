// Fast lane: every non-draft PR on an approved installation.
// Post to GitHub first, ledger second — GitHub comments are the
// client-facing source of truth; a ledger failure retries, never blocks.
// Ported from BasaltandCompany/reviewer src/review.ts (basalt db singleton).
import { parseDiff, splitFindings, truncateDiff } from "./diff";
import { parseReviewJson } from "./parse";
import { GitHub, isBotAuthor, type PullRequestEvent } from "./github";
import { fastSystemPrompt, fastUserPrompt } from "./prompt";
import { renderInlineBody, renderReview } from "./render";
import { postLimitNotice, quotaError } from "./limit-notice";
import { runWithLadder } from "./pi";
import { installCaps, ladderFor } from "./caps";
import { evaluateApprovals } from "./approvals";
import { getInstallation, globalRequests, installCounts, linkToPullRequest, recordReview, type ReviewRow } from "./ledger";
import type { ReviewerEnv } from "./env";

export type ReviewerDeps = {
	env: ReviewerEnv;
	gh: GitHub;
};

async function baseRow(payload: PullRequestEvent) {
	const pr = payload.pull_request;
	return {
		installationId: payload.installation?.id ?? 0,
		repo: payload.repository.full_name,
		prNumber: pr.number,
		prGithubId: pr.id,
		commitSha: pr.head.sha,
		lane: "fast" as const,
	};
}

export async function runFastLane(deps: ReviewerDeps, payload: PullRequestEvent): Promise<void> {
	const { env, gh } = deps;
	const pr = payload.pull_request;
	const repo = payload.repository.full_name;
	const installationId = payload.installation?.id;
	const base = await baseRow(payload);
	const row = (status: string, extra: Partial<ReviewRow> = {}) =>
		recordReview({ ...base, status, requests: 0, ...extra }).then(() => undefined);

	if (!installationId || pr.state === "closed" || pr.merged) return;
	if (pr.draft) return void await row("skipped_draft");
	if (isBotAuthor(pr.user?.login)) return void await row("skipped_bot");

	const install = await getInstallation(installationId);
	if (!install?.approved) return void await row("skipped_unapproved");
	if (!install.enabled) return void await row("skipped_budget");

	const icounts = await installCounts(installationId);
	const gcounts = await globalRequests();
	const { models, onlyFallback } = ladderFor(env, "fast", icounts, gcounts);

	let token: string;
	let meta, diffText, instructions;
	try {
		token = await gh.installToken(installationId);
		meta = await gh.prMeta(repo, pr.number, token);
		diffText = await gh.prDiff(repo, pr.number, token);
		instructions = await gh.instructions(repo, meta.baseRef, token);
	} catch (err) {
		await row("failed", { error: `github api: ${String(err)}`.slice(0, 500) });
		return;
	}
	if (meta.draft) return void await row("skipped_draft");

	const { diff, skipped } = truncateDiff(diffText, env.diffMaxChars);
	if (!diff.trim()) {
		await row("failed", { error: "empty diff" });
		return;
	}
	const parsed = parseDiff(diff);

	const result = await runWithLadder(
		models,
		(model) => ({
			cwd: "/tmp",
			systemPrompt: fastSystemPrompt(instructions),
			userPrompt: fastUserPrompt(meta, diff, skipped),
			model,
			timeoutMs: 120_000,
		}),
		parseReviewJson,
	);

	if (!result.ok) {
		// out of OpenCode Go credits/rate? tell the PR plainly (deduped daily)
		if (quotaError(result.lastOutput)) {
			await postLimitNotice(env, gh, {
				installationId,
				repo,
				prNumber: pr.number,
				prGithubId: pr.id,
				commitSha: meta.headSha,
				meta,
				token,
				lastOutput: result.lastOutput,
			});
		} else {
			// never fail silently: one plain comment (upsert key dedupes re-runs)
			try {
				await gh.comment(repo, pr.number, "Basalt review is temporarily unavailable — every model attempt failed. Re-run with `/review`.", token);
			} catch {
				// the ledger row still records the failure
			}
		}
		await row("failed", { model: env.reviewModel, requests: result.attempts, error: "all model attempts failed" });
		return;
	}

	const review = parseReviewJson(result.run.output)!;
	const { inline, folded } = splitFindings(review.findings, parsed.positions);
	const body = renderReview(review, { folded, skippedFiles: skipped, lane: "fast" });
	await gh.postReview(
		repo,
		pr.number,
		meta.headSha,
		body,
		inline.map((f) => ({ path: f.path, line: f.line, body: renderInlineBody(f) })),
		token,
	);
	await recordReview({
		...base,
		status: "posted",
		model: result.run.model,
		fallbackUsed: onlyFallback || result.run.model !== env.reviewModel,
		requests: result.run.requests,
		securityCount: review.findings.filter((f) => f.category === "security").length,
		qualityCount: review.findings.filter((f) => f.category === "quality").length,
		body,
	});
	// Approvals lane fires on every posted review (observe/active per install).
	if (installationId) {
		await evaluateApprovals(deps, {
			installationId,
			repo,
			prNumber: pr.number,
			prGithubId: meta.id,
			headSha: meta.headSha,
			meta,
			review,
			lane: "fast",
		});
	}
}
