// Budget gates. OpenCode Go bills per request; the ledger counts requests.
// Gate on completed counts (in-flight requests aren't tracked — a burst can
// overshoot by a few requests; Go's own monthly allowance is the real wall).

import type { ReviewerEnv } from "./env";

export type Lane = "fast" | "deep" | "fix" | "approvals" | "audit";
export type Verdict = "primary" | "fallback-only" | "deny";

export type InstallCounts = { fast: number; deep: number; fix: number; approvals: number; audit: number };
export type Caps = {
	fast: number; // per-installation monthly fast reviews
	deep: number; // per-installation monthly deep reviews
	fix: number; // per-installation monthly steward fixes
	audit: number; // per-installation monthly PR audits
};

/** Over the per-installation cap → fall straight to the cheap/free ladder.
 *  "approvals" has no cap of its own: it fires at most once per posted
 *  review (which is capped), so the review caps bound it transitively. */
export function decideInstall(lane: Lane, counts: InstallCounts, caps: Caps): Verdict {
	const cap = (caps as Record<Lane, number | undefined>)[lane];
	if (cap !== undefined && counts[lane] >= cap) return "fallback-only";
	return "primary";
}

export type GlobalCounts = { requests: number };
/** Global monthly request budget — past it, only the free tier serves. */
export function decideGlobal(counts: GlobalCounts, monthlyRequests: number): Verdict {
	return counts.requests >= monthlyRequests ? "fallback-only" : "primary";
}

/** Combine gates → where the model ladder starts. */
export function startModel(lane: Lane, install: Verdict, global: Verdict, primary: string, fallbacks: string[]): string {
	if (install === "primary" && global === "primary") return primary;
	return fallbacks[0] ?? primary;
}

/** True when only free-tier models may serve at all. */
export function fallbackOnly(global: Verdict, install: Verdict): boolean {
	return global === "fallback-only" || install === "fallback-only";
}

export function installCaps(env: ReviewerEnv): Caps {
	return { fast: env.installMonthlyReviews, deep: env.installMonthlyDeep, fix: env.installMonthlyFixes, audit: env.installMonthlyPrAudits };
}

/** Budget gate decides where the ladder starts and whether only the
 *  free/cheap fallback tier may serve. */
export function ladderFor(env: ReviewerEnv, lane: Lane, icounts: InstallCounts, gcounts: number): { models: string[]; onlyFallback: boolean } {
	const caps = installCaps(env);
	const installV = decideInstall(lane, icounts, caps);
	const globalV = decideGlobal({ requests: gcounts }, env.globalMonthlyRequests);
	const start = startModel(lane, installV, globalV, env.reviewModel, env.fallbackModels);
	const onlyFallback = installV === "fallback-only" || globalV === "fallback-only";
	const models = onlyFallback ? env.fallbackModels : [start, ...env.fallbackModels];
	return { models, onlyFallback };
}
