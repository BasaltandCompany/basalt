// Approvals lane: evaluate .basalt/approval-policy.md against the review just
// posted (findings + CI status + diff size). Observe mode comments the would-be
// decision; active mode posts a real APPROVE / REQUEST_CHANGES review.
// Hard rule in both modes: a high-severity security finding always blocks.
// Ported from BasaltandCompany/reviewer src/approvals.ts (basalt db singleton).
import { decideGlobal } from "./caps";
import type { GitHub, PrMeta } from "./github";
import type { ReviewJson } from "./parse";
import { getInstallation, globalRequests, recordReview, type ReviewRow } from "./ledger";
import { parseApprovalJson } from "./parse";
import { runPi } from "./pi";
import type { ReviewerEnv } from "./env";

export type ApprovalDecision = "approve" | "block";

export const APPROVALS_SYSTEM = `You are an approval gate for a pull request. A policy file (written by the repository's team) and a set of signals follow. Apply the policy STRICTLY and literally: if the policy does not clearly allow approval, block. Cite the policy line you applied for each reason.

Respond with ONLY a JSON object, no prose, no fences:
{"decision": "approve" | "block", "reasons": ["one short sentence per reason, citing the policy"]}`;

export function approvalsUser(policy: string, review: ReviewJson, checks: Array<{ name: string; conclusion: string }>, meta: PrMeta): string {
	const findings = review.findings.length
		? review.findings.map((f) => `- ${f.severity} ${f.category}: ${f.comment} (${f.path}:${f.line})`).join("\n")
		: "(none)";
	const checkLines = checks.length ? checks.map((c) => `- ${c.name}: ${c.conclusion}`).join("\n") : "(no check runs reported for this commit)";
	return `## Policy (.basalt/approval-policy.md)
${policy}

## Signals
PR: ${meta.title} (+${meta.additions}/-${meta.deletions} across ${meta.changedFiles} files)
Review findings:
${findings}
CI checks for the head commit:
${checkLines}

Apply the policy now.`;
}

/** A pure pre-evaluation filter the policy can never override. */
export function securityHardBlock(review: ReviewJson): boolean {
	return review.findings.some((f) => f.severity === "high" && f.category === "security");
}

export type ApprovalContext = {
	installationId: number;
	repo: string;
	prNumber: number;
	prGithubId: number;
	headSha: string;
	meta: PrMeta;
	review: ReviewJson;
	lane: "fast" | "deep";
};

/** Fired after a review is posted. Never throws into the review path — all
 *  failures are swallowed into console.error / ledger rows. */
export async function evaluateApprovals(deps: { env: ReviewerEnv; gh: GitHub }, ctx: ApprovalContext): Promise<void> {
	const { env, gh } = deps;
	try {
		const install = await getInstallation(ctx.installationId);
		const mode = install?.approvalsMode ?? "off";
		if (mode !== "observe" && mode !== "active") return;

		const token = await gh.installToken(ctx.installationId);
		const policy = await gh.fetchFile(ctx.repo, ctx.meta.baseRef, ".basalt/approval-policy.md", token, 8000);
		if (!policy) return; // no policy on the base branch → approvals idle

		const checks = await gh.failingChecks(ctx.repo, ctx.headSha, token, env.checkLogMaxChars);
		const ciStatus = checks.map((c) => ({ name: c.name, conclusion: c.conclusion }));

		const blocked = securityHardBlock(ctx.review);
		let decision: ApprovalDecision = blocked ? "block" : "approve";
		let reasons: string[] = blocked ? ["hard rule: high-severity security finding present, policy cannot override"] : [];
		let requestsUsed = 0;
		if (!blocked) {
			// Approvals is a cheap no-tools call; the review caps bound it
			// transitively (one eval per posted review), so no dedicated cap.
			const globalV = decideGlobal({ requests: await globalRequests() }, env.globalMonthlyRequests);
			const models = globalV === "fallback-only" ? env.fallbackModels : [env.reviewModel, ...env.fallbackModels];

			let parsedOut: { decision: ApprovalDecision; reasons: string[] } | null = null;
			let attempts = 0;
			for (const model of models) {
				attempts++;
				const run = await runPi({
					cwd: "/tmp",
					systemPrompt: APPROVALS_SYSTEM,
					userPrompt: approvalsUser(policy, ctx.review, ciStatus, ctx.meta),
					model,
					timeoutMs: 90_000,
				});
				parsedOut = run.ok ? parseApprovalJson(run.output) : null;
				if (parsedOut) break;
			}
			// fail-safe: an unevaluated policy never approves
			decision = parsedOut?.decision ?? "block";
			reasons = parsedOut?.reasons ?? ["approval evaluation failed — defaulting to block"];
			requestsUsed = attempts;
		}

		const reasonsText = reasons.length ? reasons.map((r) => `- ${r}`).join("\n") : "- (no reasons given)";
		const headline = `🛡️ **Basalt approvals** ${mode === "observe" ? "(observe mode): would " : ""}**${decision === "approve" ? "approve" : "block"}** this PR\n\n${reasonsText}${mode === "observe" ? "\n\nAdvisory only — a human makes the actual call." : ""}`;
		const body = `${headline}\n\n---\n🛡️ Automated approval evaluation by **Basalt** — policy: \`.basalt/approval-policy.md\`.`;

		if (mode === "active") {
			await gh.postDecision(ctx.repo, ctx.prNumber, ctx.headSha, decision === "approve" ? "APPROVE" : "REQUEST_CHANGES", body, token);
		} else {
			await gh.comment(ctx.repo, ctx.prNumber, body, token);
		}

		const row: ReviewRow = {
			installationId: ctx.installationId,
			repo: ctx.repo,
			prNumber: ctx.prNumber,
			prGithubId: ctx.prGithubId,
			commitSha: ctx.headSha,
			lane: "approvals",
			status: `evaluated_${decision}`,
			requests: requestsUsed,
		};
		await recordReview(row);
	} catch (err) {
		console.error(`[approvals] ${ctx.repo}#${ctx.prNumber} failed`, err);
	}
}
