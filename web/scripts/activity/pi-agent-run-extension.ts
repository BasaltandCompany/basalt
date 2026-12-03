// Opt-in global Pi extension. Each settled task is a separate, replayable run.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const configFile = join(homedir(), ".config/basalt/agent-runs.json");
const endpoint = "/api/agent-runs";
type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type Entry = { type: string; message?: { role?: string; provider?: string; model?: string; toolName?: string; usage?: Usage }; provider?: string; model?: string; usage?: Usage; customType?: string; data?: unknown };
type ModelUsage = { provider: string; model: string; input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; apiCostUsd: number };
type Target = { kind: "deliverable" | "project" | "issue"; id: string };
export type Run = { sessionId: string; runId: string; startedAt: string; endedAt: string; elapsedMs: number; title: string; workspace: string; usage: ModelUsage[]; target: Target | null; personal?: true };
type Config = { baseUrl: string; apiKey: string };
type Choices = { deliverables: { id: string; number: number | null; title: string; projectName: string }[]; projects: { id: string; name: string }[]; issues: { id: string; number: number; title: string }[] };

export function collectUsage(entries: Entry[]): ModelUsage[] {
	const byModel = new Map<string, ModelUsage>();
	for (const e of entries) {
		const msg = e.type === "message" ? e.message : undefined;
		// Nested tool usage can include a child Pi session's entire usage; that
		// session is captured separately, so including it here would double-count.
		if (msg && msg.role !== "assistant") continue;
		const u = msg?.usage ?? (["usage", "compaction", "branch_summary"].includes(e.type) ? e.usage : undefined);
		if (!u) continue;
		const provider = msg?.provider ?? e.provider ?? "pi";
		const model = msg?.model ?? e.model ?? "unreported";
		const key = JSON.stringify([provider, model]);
		const current = byModel.get(key) ?? { provider, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, apiCostUsd: 0 };
		for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) current[k] += u[k] ?? 0;
		current.totalTokens = current.input + current.output + current.cacheRead + current.cacheWrite;
		current.apiCostUsd += u.cost?.total ?? 0;
		byModel.set(key, current);
	}
	return [...byModel.values()];
}

export function config(): Config | null {
	try {
		const raw = JSON.parse(readFileSync(configFile, "utf8"));
		const baseUrl = raw.baseUrl ?? "https://basalt.ac";
		const url = new URL(baseUrl);
		if (typeof raw.apiKey !== "string" || !raw.apiKey || (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
		return { baseUrl: url.origin, apiKey: raw.apiKey };
	} catch { return null; }
}

export async function request<T>(cfg: Config, method: "GET" | "POST", body?: Run): Promise<T> {
	const res = await fetch(cfg.baseUrl + endpoint, {
		method,
		headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
		body: body && JSON.stringify(body),
		signal: AbortSignal.timeout(8000),
	});
	if (!res.ok) throw new Error(`Basalt ${method} ${res.status}`);
	return res.json() as Promise<T>;
}

async function chooseTarget(ctx: ExtensionContext, pi: ExtensionAPI, cfg: Config, workspace: string): Promise<Target | "personal" | null> {
	if (ctx.mode !== "tui") return null;
	let choices: Choices;
	try { choices = await request<Choices>(cfg, "GET"); } catch { return null; }
	const branch = await pi.exec("git", ["branch", "--show-current"], { cwd: ctx.cwd, timeout: 2000 }).catch(() => null);
	const key = `${branch?.code === 0 ? branch.stdout : ""} ${ctx.sessionManager.getSessionName() ?? ""}`.match(/DEL-(\d+)/i)?.[1];
	const suggested = choices.deliverables.find((d) => d.number === Number(key) && key !== undefined);
	const suggestion = suggested ? `DEL-${suggested.number} · ${suggested.title} (${suggested.projectName})` : null;
	const choice = await ctx.ui.select(`Where did this Pi task go? ${workspace}`, [
		...(suggestion ? [suggestion] : []), "Choose another deliverable…", "Choose a project…", "Choose an issue…", "Personal — don't count it", "Review later",
	]);
	if (suggested && choice === suggestion) return { kind: "deliverable", id: suggested.id };
	if (choice === "Choose another deliverable…") {
		const entered = await ctx.ui.input("Deliverable number (DEL-123)", "DEL-123");
		const number = entered?.trim().match(/^(?:DEL-)?(\d+)$/i)?.[1];
		const match = choices.deliverables.find((d) => d.number === Number(number) && number !== undefined);
		if (match) return { kind: "deliverable", id: match.id };
		if (entered) ctx.ui.notify("No matching deliverable. Left for review in Basalt.", "warning");
	}
	if (choice === "Choose a project…") {
		const names = choices.projects.map((p) => `${p.name} (${p.id.slice(0, 8)})`);
		const chosen = await ctx.ui.select("Project", [...names, "Review later"]);
		const index = names.indexOf(chosen ?? "");
		if (index >= 0) return { kind: "project", id: choices.projects[index].id };
	}
	if (choice === "Choose an issue…") {
		const names = choices.issues.map((i) => `ISS-${i.number} · ${i.title}`);
		const chosen = await ctx.ui.select("Issue", [...names, "Review later"]);
		const index = names.indexOf(chosen ?? "");
		if (index >= 0) return { kind: "issue", id: choices.issues[index].id };
	}
	if (choice === "Personal — don't count it") return "personal";
	return null;
}

export default function (pi: ExtensionAPI) {
	let active: { runId: string; startedAt: number; workspace: string } | null = null;
	pi.on("session_start", async (_event, ctx) => {
		const cfg = config();
		if (!cfg) return;
		const entries = ctx.sessionManager.getEntries().filter((e) => e.type === "custom");
		const synced = new Set(entries.filter((e) => e.customType === "basalt-agent-run-synced").map((e) => String((e.data as { runId?: string })?.runId)));
		// ponytail: retry 20 per resume to avoid blocking Pi startup; sync-pi-runs.ts replays the full backlog.
		const pending = entries.filter((e) => e.customType === "basalt-agent-run" && !synced.has((e.data as Run).runId)).slice(0, 20);
		for (const entry of pending) {
			try { await request(cfg, "POST", entry.data as Run); pi.appendEntry("basalt-agent-run-synced", { runId: (entry.data as Run).runId }); } catch { break; }
		}
	});
	pi.on("before_agent_start", (_event, ctx) => {
		active = { runId: randomUUID(), startedAt: Date.now(), workspace: basename(ctx.cwd) || "workspace" };
		pi.appendEntry("basalt-run-start", { runId: active.runId });
	});
	pi.on("agent_settled", async (_event, ctx) => {
		const task = active;
		active = null;
		const finishedAt = Date.now(); // exclude attribution prompts and network from agent runtime
		if (!task) return;
		// Abandoned Pi branches still incurred real usage during this task.
		const entries = ctx.sessionManager.getEntries() as Entry[];
		const start = entries.findLastIndex((e) => e.type === "custom" && e.customType === "basalt-run-start" && (e.data as { runId?: string })?.runId === task.runId);
		if (start < 0) return;
		const usage = collectUsage(entries.slice(start + 1));
		const cfg = config();
		let target: Target | null = null;
		let personal: true | undefined;
		if (cfg) try {
			const answer = await chooseTarget(ctx, pi, cfg, task.workspace);
			if (answer === "personal") personal = true;
			else target = answer;
		}
		catch { if (ctx.hasUI) ctx.ui.notify("Could not choose an attribution. Run saved for review.", "warning"); }
		const run: Run = {
			sessionId: ctx.sessionManager.getSessionId(), runId: task.runId,
			startedAt: new Date(task.startedAt).toISOString(), endedAt: new Date(finishedAt).toISOString(),
			elapsedMs: Math.min(7 * 86_400_000, finishedAt - task.startedAt),
			title: (ctx.sessionManager.getSessionName() || `Pi task · ${task.workspace}`).slice(0, 160),
			workspace: task.workspace.slice(0, 100), usage, target, ...(personal && { personal }),
		};
		// The session entry is the durable outbox; failed uploads retry on resume.
		pi.appendEntry("basalt-agent-run", run);
		if (!cfg) { if (ctx.hasUI) ctx.ui.notify(`Agent usage saved locally. Configure ${configFile} to sync.`, "warning"); return; }
		try { await request(cfg, "POST", run); pi.appendEntry("basalt-agent-run-synced", { runId: run.runId }); }
		catch (error) { if (ctx.hasUI) ctx.ui.notify(`${String(error)}. Run saved locally; it will retry on resume.`, "warning"); }
	});
}
