import { describe, expect, test } from "bun:test";
import { parseRun, totals } from "./agent-runs";

const run = {
	sessionId: "41423752-676f-4000-8000-000000000001",
	runId: "41423752-676f-4000-8000-000000000002",
	startedAt: "2026-12-01T12:00:00.000Z",
	endedAt: "2026-12-01T12:04:00.000Z",
	elapsedMs: 240_000,
	title: "Build a draft",
	workspace: "my-project",
	usage: [
		{ provider: "anthropic", model: "sonnet", input: 100, output: 20, cacheRead: 50, cacheWrite: 0, totalTokens: 170, apiCostUsd: 0.04 },
		{ provider: "openai", model: "codex", input: 70, output: 15, cacheRead: 0, cacheWrite: 10, totalTokens: 95, apiCostUsd: 0.02 },
	],
	target: { kind: "deliverable" as const, id: "41423752-676f-4000-8000-000000000003" },
};

describe("agent run boundary", () => {
	test("keeps model breakdown, elapsed time and confirmed target", () => {
		const parsed = parseRun(run)!;
		expect(parsed.target).toEqual(run.target);
		expect(parsed.elapsedMs).toBe(240_000);
		expect(totals(parsed.usage)).toEqual({ tokens: 265, apiCostUsd: 0.06 });
	});
	test("accepts an unassigned run without guessing a deliverable", () => {
		expect(parseRun({ ...run, target: null })?.target).toBeNull();
	});
	test("accepts issue targets and personal runs", () => {
		const issueTarget = { kind: "issue" as const, id: "41423752-676f-4000-8000-000000000004" };
		expect(parseRun({ ...run, target: issueTarget })?.target).toEqual(issueTarget);
		const personal = parseRun({ ...run, target: null, personal: true })!;
		expect(personal.personal).toBe(true);
		expect(parseRun({ ...run, target: null, personal: "yes" })).toBeNull();
	});
	test("rejects corrupted counts, unbounded values, invalid target and time", () => {
		expect(parseRun({ ...run, usage: [{ ...run.usage[0], input: -1 }] })).toBeNull();
		expect(parseRun({ ...run, elapsedMs: Number.NaN })).toBeNull();
		expect(parseRun({ ...run, target: { kind: "company", id: run.target.id } })).toBeNull();
		expect(parseRun({ ...run, endedAt: "2026-12-01T11:00:00Z" })).toBeNull();
		expect(parseRun({ ...run, usage: [{ ...run.usage[0], totalTokens: 10000 }] })).toBeNull();
	});
});
