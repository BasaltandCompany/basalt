// Q&A lane: when someone @-mentions the reviewer bot on a PR (or uses /ask),
// answer the question with the PR context + the latest posted review in view.
// Read-only, no tools — the model sees the PR, the thread, and the review body.
import { and, desc, eq } from "drizzle-orm";
import { db } from "~/db";
import { reviewerReviews } from "~/db/schema";
import { isBotAuthor, type GitHub, type IssueCommentEvent, type PrMeta } from "./github";
import { runPi } from "./pi";
import { getInstallation, recordReview, type ReviewRow } from "./ledger";
import { FOOTER } from "./render";
import type { ReviewerEnv } from "./env";

export const ASK_SYSTEM = `You are the Basalt PR reviewer assistant. A pull request, the conversation so far, the latest automated review, and a new question follow. Answer the question directly and concretely, grounded in that material. If the answer is not in the material, say so plainly and suggest what would settle it (test, log, file). Keep it under 200 words, plain markdown, no emojis.`;

export function isBotMention(body: string, botLogin: string): boolean {
	// botLogin accepts a comma-separated list so app renames are zero-touch
	// (e.g. "basalt-company, basalt-company-pr-reviewer").
	const logins = botLogin.split(",").map((s) => s.trim()).filter(Boolean);
	const mentions = (login: string) => new RegExp(`@${login.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i").test(body);
	return logins.some(mentions) || body.startsWith("/ask");
}

export function askUserPrompt(
	meta: PrMeta,
	question: string,
	asker: string,
	latestReview: string | null,
	thread: string[],
): string {
	const reviewBlock = latestReview ? `## Latest automated review\n${latestReview.slice(0, 8000)}` : "(no automated review posted yet)";
	const threadBlock = thread.length ? `## Recent comments\n${thread.join("\n").slice(0, 6000)}` : "(no other comments)";
	return `## PR\n${meta.title} (+${meta.additions}/-${meta.deletions} across ${meta.changedFiles} files)\n${(meta.body ?? "").slice(0, 4000)}\n\n${threadBlock}\n\n${reviewBlock}\n\n## Question from @${asker}\n${question.slice(0, 2000)}`;
}

export async function latestReviewBody(repo: string, prNumber: number): Promise<string | null> {
	const [row] = await db
		.select({ body: reviewerReviews.body })
		.from(reviewerReviews)
		.where(and(eq(reviewerReviews.repo, repo), eq(reviewerReviews.prNumber, prNumber), eq(reviewerReviews.status, "posted")))
		.orderBy(desc(reviewerReviews.createdAt))
		.limit(1);
	return row?.body ?? null;
}

export async function answerQuestion(
	deps: { env: ReviewerEnv; gh: GitHub },
	ctx: { installationId: number; repo: string; prNumber: number; prGithubId: number; headSha: string; meta: PrMeta; question: string; asker: string; thread: string[] },
): Promise<void> {
	try {
		const models = [deps.env.reviewModel, ...deps.env.fallbackModels];
		let answer: string | null = null;
		let attempts = 0;
		const latestReview = await latestReviewBody(ctx.repo, ctx.prNumber);
		const prompt = askUserPrompt(ctx.meta, ctx.question, ctx.asker, latestReview, ctx.thread);
		for (const model of models) {
			attempts++;
			const run = await runPi({ cwd: "/tmp", systemPrompt: ASK_SYSTEM, userPrompt: prompt, model, timeoutMs: 90_000 });
			if (run.ok && run.output.trim()) {
				answer = run.output.trim();
				break;
			}
		}
		const token = await deps.gh.installToken(ctx.installationId);
		// handshake so the asker knows the bot saw the mention (answers take ~30-60s)
		try {
			await deps.gh.comment(ctx.repo, ctx.prNumber, `🤖 Working on ${ctx.asker}'s question — answer coming in a minute.`, token);
		} catch {
			// best effort; the real answer posts either way
		}
		if (!answer) {
			await deps.gh.comment(
				ctx.repo,
				ctx.prNumber,
				`I couldn't process that question (model error). Try again in a minute.${FOOTER}`,
				token,
			);
		} else {
			await deps.gh.comment(ctx.repo, ctx.prNumber, `${answer}\n\n---\n<img src="https://basalt.ac/logo-email.png" width="18" valign="absmiddle" alt="" /> Answer by **Basalt & Company** · reply and mention me to continue the thread.`, token);
		}
		const row: ReviewRow = {
			installationId: ctx.installationId,
			repo: ctx.repo,
			prNumber: ctx.prNumber,
			prGithubId: ctx.prGithubId,
			commitSha: ctx.headSha,
			lane: "ask",
			status: answer ? "posted" : "failed",
			requests: attempts,
			error: answer ? null : "all model attempts failed",
		};
		await recordReview(row);
	} catch (err) {
		console.error(`[ask] ${ctx.repo}#${ctx.prNumber} failed`, err);
	}
}

import type { ReviewerDeps } from "./review";

/** Webhook entry: handle a mention//ask comment on a PR. Never throws. */
export async function runAskLane(deps: ReviewerDeps, payload: IssueCommentEvent): Promise<void> {
	try {
		const installationId = payload.installation?.id;
		if (!installationId) return;
		const install = await getInstallation(installationId);
		if (!install?.approved || !install.enabled) return;

		const repo = payload.repository.full_name;
		const prNumber = payload.issue.number;
		const asker = payload.comment.user?.login ?? "unknown";
		const question = payload.comment.body
			// Longest-first + boundary so a prefix login can't leave residue like "-pr-reviewer".
			.replace(
				new RegExp(
					`@(${deps.env.botLogin.split(",").map((s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).filter(Boolean).sort((a, b) => b.length - a.length).join("|")})(?![\\w-])(\\[bot\\])?`,
					"gi",
				),
				"",
			)
			.replace(/^\/ask\b/, "")
			.trim();

		const token = await deps.gh.installToken(installationId);
		const meta = await deps.gh.prMeta(repo, prNumber, token);
		const thread = (await deps.gh.fetchComments(repo, prNumber, token))
			.filter((c) => !(c.login === asker && c.body === payload.comment.body))
			.map((c) => `**${c.login}**: ${c.body.slice(0, 800)}`);

		await answerQuestion(deps, {
			installationId,
			repo,
			prNumber,
			prGithubId: payload.issue.id,
			headSha: meta.headSha,
			meta,
			question: question || "Review the thread above and add anything the team still needs to decide before merge.",
			asker,
			thread,
		});
	} catch (err) {
		console.error("[ask] lane failed", err);
	}
}
