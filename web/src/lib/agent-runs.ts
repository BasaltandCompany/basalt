import type { AgentRunModelUsage } from "~/db/schema";

export type RunTarget = { kind: "deliverable" | "project" | "issue"; id: string };
export type RunInput = {
	sessionId: string;
	runId: string;
	startedAt: Date;
	endedAt: Date;
	elapsedMs: number;
	title: string;
	workspace: string | null;
	usage: AgentRunModelUsage[];
	target: RunTarget | null;
	personal: boolean;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;

export function parseRun(value: unknown): RunInput | null {
	if (!value || typeof value !== "object") return null;
	const r = value as Record<string, unknown>;
	if (typeof r.sessionId !== "string" || !uuid.test(r.sessionId) || typeof r.runId !== "string" || !uuid.test(r.runId)) return null;
	if (typeof r.startedAt !== "string" || typeof r.endedAt !== "string") return null;
	const startedAt = new Date(r.startedAt);
	const endedAt = new Date(r.endedAt);
	if (!Number.isFinite(startedAt.getTime()) || !Number.isFinite(endedAt.getTime()) || endedAt < startedAt) return null;
	if (!count(r.elapsedMs) || Number(r.elapsedMs) > 7 * 86_400_000) return null;
	if (typeof r.title !== "string" || !r.title.trim() || r.title.length > 160) return null;
	if (r.workspace !== null && (typeof r.workspace !== "string" || r.workspace.length > 100)) return null;
	if (!Array.isArray(r.usage) || r.usage.length > 50) return null;
	const usage: AgentRunModelUsage[] = [];
	for (const entry of r.usage) {
		if (!entry || typeof entry !== "object") return null;
		const u = entry as Record<string, unknown>;
		if (typeof u.provider !== "string" || !u.provider || u.provider.length > 60 || typeof u.model !== "string" || !u.model || u.model.length > 120) return null;
		if (![u.input, u.output, u.cacheRead, u.cacheWrite, u.totalTokens].every(count)) return null;
		if (!Number.isFinite(u.apiCostUsd) || Number(u.apiCostUsd) < 0 || Number(u.apiCostUsd) > 1e9) return null;
		if (Number(u.totalTokens) !== Number(u.input) + Number(u.output) + Number(u.cacheRead) + Number(u.cacheWrite)) return null;
		usage.push(u as AgentRunModelUsage);
	}
	let target: RunTarget | null = null;
	if (r.target !== null && r.target !== undefined) {
		if (!r.target || typeof r.target !== "object") return null;
		const t = r.target as Record<string, unknown>;
		if ((t.kind !== "deliverable" && t.kind !== "project" && t.kind !== "issue") || typeof t.id !== "string" || !uuid.test(t.id)) return null;
		target = { kind: t.kind, id: t.id };
	}
	const personal = r.personal === undefined || r.personal === true ? r.personal === true : null;
	if (personal === null) return null;
	return { sessionId: r.sessionId, runId: r.runId, startedAt, endedAt, elapsedMs: r.elapsedMs as number, title: r.title.trim(), workspace: r.workspace as string | null, usage, target, personal };
}

export function totals(usage: AgentRunModelUsage[]) {
	return usage.reduce((sum, u) => ({ tokens: sum.tokens + u.totalTokens, apiCostUsd: sum.apiCostUsd + u.apiCostUsd }), { tokens: 0, apiCostUsd: 0 });
}
