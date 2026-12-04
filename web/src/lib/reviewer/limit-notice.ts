// Out-of-limits notice: when every model attempt fails because the OpenCode
// Go subscription is out of credits/rate, tell the PR plainly instead of the
// generic "temporarily unavailable" line — including when limits reset.
// Posted at most once per PR per day (ledger rows, lane = "limit-notice").
import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "~/db";
import { reviewerReviews } from "~/db/schema";
import type { GitHub, PrMeta } from "./github";
import { recordReview, type ReviewRow } from "./ledger";
import { FOOTER } from "./render";
import type { ReviewerEnv } from "./env";

export function quotaError(lastOutput: string): boolean {
	return /40[23]\b|insufficient|quota|rate.?limit|billing|credit/i.test(lastOutput);
}

/** Optional REVIEWER_LIMIT_RESET_UTC ("HH:MM", UTC) — the daily reset time of
 *  the Go subscription. Returns "Xh Ym" until the next reset, or null. */
export function resetIn(resetUtc: string | undefined, now = new Date()): string | null {
	if (!resetUtc || !/^\d{1,2}:\d{2}$/.test(resetUtc)) return null;
	const [h, m] = resetUtc.split(":").map(Number);
	if (h > 23 || m > 59) return null;
	const target = new Date(now);
	target.setUTCHours(h, m, 0, 0);
	if (target <= now) target.setUTCDate(target.getUTCDate() + 1);
	const mins = Math.round((target.getTime() - now.getTime()) / 60_000);
	const hh = Math.floor(mins / 60);
	const mm = mins % 60;
	return hh > 0 ? `${hh}h ${mm}m` : `${mm}m`;
}

export function limitMessage(resetUtc: string | undefined): string {
	const countdown = resetIn(resetUtc);
	const when = countdown
		? `Its usage window resets in **${countdown}** — re-run the review with \`/review\` after that.`
		: "Usage resets on the subscription's billing window — re-run the review with `/review` once it does.";
	return (
		`**The reviewer has reached its model limit** and can't review this push right now. ${when}\n\n` +
		`Manage usage at [opencode.ai/console](https://opencode.ai/console). Nothing was lost — the next push or a \`/review\` gets a full review.` +
		FOOTER
	);
}

/** True if a limit notice was already posted for this PR in the last 24h. */
export async function noticePostedRecently(repo: string, prNumber: number): Promise<boolean> {
	const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
	const [row] = await db
		.select({ id: reviewerReviews.id })
		.from(reviewerReviews)
		.where(
			and(
				eq(reviewerReviews.repo, repo),
				eq(reviewerReviews.prNumber, prNumber),
				eq(reviewerReviews.lane, "limit-notice"),
				gt(reviewerReviews.createdAt, since),
			),
		)
		.orderBy(desc(reviewerReviews.createdAt))
		.limit(1);
	return !!row;
}

/** Post the limit notice (deduped) + ledger it. Never throws into the lane. */
export async function postLimitNotice(
	env: ReviewerEnv,
	gh: GitHub,
	ctx: { installationId: number; repo: string; prNumber: number; prGithubId: number; commitSha: string; meta: PrMeta; token: string; lastOutput: string },
): Promise<void> {
	try {
		if (await noticePostedRecently(ctx.repo, ctx.prNumber)) return;
		await gh.comment(ctx.repo, ctx.prNumber, limitMessage(env.limitResetUtc), ctx.token);
		const row: ReviewRow = {
			installationId: ctx.installationId,
			repo: ctx.repo,
			prNumber: ctx.prNumber,
			prGithubId: ctx.prGithubId,
			commitSha: ctx.commitSha,
			lane: "limit-notice",
			status: "posted",
			requests: 0,
		};
		await recordReview(row);
	} catch (err) {
		console.error(`[limit-notice] ${ctx.repo}#${ctx.prNumber} failed`, err);
	}
}
