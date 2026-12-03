import { expect, test, spyOn } from "bun:test";
import extension, { collectUsage } from "./pi-agent-run-extension";

test("counts each assistant model, cache and compaction, but not child tool usage twice", () => {
	const usage = collectUsage([
		{ type: "message", message: { role: "user" } },
		{ type: "message", message: { role: "assistant", provider: "anthropic", model: "sonnet", usage: { input: 10, output: 2, cacheRead: 8, cacheWrite: 0, cost: { total: 0.03 } } } },
		{ type: "message", message: { role: "assistant", provider: "openai", model: "codex", usage: { input: 4, output: 3, cost: { total: 0.02 } } } },
		{ type: "message", message: { role: "toolResult", toolName: "agent", usage: { input: 5, output: 1, cost: { total: 0.01 } } } },
		{ type: "usage", provider: "anthropic", model: "sonnet", usage: { cacheRead: 7, cost: { total: 0.01 } } },
		{ type: "compaction", usage: { input: 3, output: 2, cost: { total: 0.01 } } },
	]);
	expect(usage).toEqual([
		{ provider: "anthropic", model: "sonnet", input: 10, output: 2, cacheRead: 15, cacheWrite: 0, totalTokens: 27, apiCostUsd: 0.04 },
		{ provider: "openai", model: "codex", input: 4, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 7, apiCostUsd: 0.02 },
		{ provider: "pi", model: "unreported", input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5, apiCostUsd: 0.01 },
	]);
});

test("a settled task persists one replayable run, excluding attribution time", async () => {
	const entries: Record<string, unknown>[] = [];
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const pi = {
		on: (name: string, handler: (...args: unknown[]) => unknown) => { handlers.set(name, handler); },
		appendEntry: (customType: string, data: unknown) => { entries.push({ type: "custom", customType, data }); },
	} as unknown as Parameters<typeof extension>[0];
	const ctx = { cwd: "/tmp/example-client", hasUI: false, sessionManager: { getSessionId: () => "2fe3a7f2-5caf-46af-9f55-865781dca232", getSessionName: () => null, getEntries: () => entries, getBranch: () => [] } };
	// Hermetic: never touch the real config file, network, or a running dev server.
	const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
	const now = spyOn(Date, "now").mockReturnValueOnce(1_000).mockReturnValueOnce(31_000);
	try {
		extension(pi);
		handlers.get("before_agent_start")!({}, ctx);
		entries.push({ type: "message", message: { role: "assistant", provider: "openai", model: "test", usage: { input: 2, output: 3, cost: { total: 0.05 } } } });
		await handlers.get("agent_settled")!({}, ctx);
		await handlers.get("agent_settled")!({}, ctx); // repeated notification is harmless
		const runs = entries.filter((e) => e.customType === "basalt-agent-run");
		expect(runs).toHaveLength(1);
		expect(runs[0].data).toMatchObject({ elapsedMs: 30_000, workspace: "example-client", target: null, usage: [{ model: "test", totalTokens: 5, apiCostUsd: 0.05 }] });
	} finally { now.mockRestore(); fetchSpy.mockRestore(); }
});
