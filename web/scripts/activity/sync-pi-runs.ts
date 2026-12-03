#!/usr/bin/env bun
// Replay completed Pi runs from every session, including sessions never resumed.
import { globSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config, request, type Run } from "./pi-agent-run-extension";

const cfg = config();
if (!cfg) throw new Error("Configure ~/.config/basalt/agent-runs.json first.");
const dir = join(homedir(), ".pi/agent/sessions");
let uploaded = 0;
let failed = 0;
for (const file of globSync("**/*.jsonl", { cwd: dir })) {
	for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
		if (!line) continue;
		let entry: { type?: string; customType?: string; data?: Run };
		try { entry = JSON.parse(line); } catch { continue; } // live files may end in a partial line
		if (entry.type !== "custom" || entry.customType !== "basalt-agent-run" || !entry.data) continue;
		try { await request(cfg, "POST", entry.data); uploaded++; }
		catch (error) { failed++; console.error(`${file}: ${String(error)}`); }
	}
}
console.log(`${uploaded} runs synced, ${failed} failed (safe to rerun)`);
if (failed) process.exitCode = 1;
