// Doc-staleness gate: agent-facing prose must not reference MCP tools that
// don't exist. This is the mechanical fix for the recurring rot class where a
// tool is removed/renamed and docs keep recommending it (e.g. get_component
// after its removal — caught only by bot review, PR #287).
// Scans ONLY agent-facing docs (AGENTS.md, GATES.md, README.md, docs/*.md
// top level, .agents/skills/**) — docs/research and case studies are frozen
// historical writing. A token is flagged when it looks like a tool call
// (get_/list_/create_/update_/delete_/add_/link_/search_/set_/lint_ prefixed
// snake_case) but isn't in the live tool surface extracted from brain-mcp.ts.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { test, expect } from "bun:test";

const WEB = dirname(dirname(import.meta.dir)); // repo/web
const ROOT = dirname(WEB); // repo root

const SCAN_FILES = [
	"AGENTS.md",
	"GATES.md",
	"README.md",
	"docs/transactional-ui.md",
	"docs/agent-entry-map.md",
	"docs/agent-work.md",
	"docs/oauth-provider.md",
	"docs/onboarding.md",
	"docs/offer-and-proof.md",
	"docs/security-onboarding.md",
];

function walkMd(dir: string): string[] {
	const out: string[] = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) out.push(...walkMd(p));
		else if (e.name.endsWith(".md")) out.push(p);
	}
	return out;
}

const skillDir = join(ROOT, ".agents/skills");
const skillFiles = statSync(skillDir, { throwIfNoEntry: false }) ? walkMd(skillDir) : [];

/** live tool names: literals in the route + registry-generated named tools (get_/create_/update_<kind>) */
const routeSrc = readFileSync(join(WEB, "src/routes/api/brain-mcp.ts"), "utf8");
const catalogSrc = readFileSync(join(WEB, "src/lib/brain-mcp/tool-catalog.ts"), "utf8");
const liveTools = new Set([...(routeSrc + catalogSrc).matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1]!));
const regSrc = readFileSync(join(WEB, "src/registry/registry.ts"), "utf8");
for (const m of regSrc.matchAll(/kind: "([a-z_]+)"/g)) {
	liveTools.add(`get_${m[1]}`);
	liveTools.add(`create_${m[1]}`);
	liveTools.add(`update_${m[1]}`);
}
expect(liveTools.size).toBeGreaterThan(30); // extractor sanity: the real surface has 65+ tools

// the `create_/update_<kind>` whitelist prose — deliberately not a concrete tool;
// `foo.tool` member calls (e.g. SQL vault.create_secret) are not MCP tools either
const TOOLISH = /(?<![.\w])\b(?:get|list|create|update|delete|add|link|search|set|lint)_[a-z][a-z0-9]*_[a-z0-9_]+|(?<![.\w])\b(?:get|list|create|update|delete|add|link|search|set|lint)_[a-z][a-z0-9]+\b/g;

function staleRefs(src: string): string[] {
	const hits = new Set<string>();
	for (const m of src.matchAll(TOOLISH)) {
		const tok = m[0];
		if (liveTools.has(tok)) continue;
		// registry wildcard prose (create_<kind>, update_<kind>) is fine
		if (tok.endsWith("_kind")) continue;
		hits.add(tok);
	}
	return [...hits];
}

test("classifier flags invented tool names (fixture self-check)", () => {
	expect(staleRefs("call `get_issue(id)` then `list_component_types`")).toEqual([]); // both live
	expect(staleRefs("use `get_component(id)` for reads")).toEqual(["get_component"]);
	expect(staleRefs("set raw_app_meta_data")).toEqual([]); // no tool prefix
	expect(staleRefs("run create_/update_<kind> tools")).toEqual([]); // wildcard prose
	// plural tool names are NOT exempt — reviewer examples (get_components,
	// get_prospects) must flag
	expect(staleRefs("call get_components and get_prospects")).toEqual(["get_components", "get_prospects"]);
});

test("agent-facing docs reference only live MCP tools", () => {
	const violations: string[] = [];
	for (const f of [...SCAN_FILES, ...skillFiles]) {
		const p = join(ROOT, f);
		let src: string;
		try {
			src = readFileSync(p, "utf8");
		} catch {
			continue;
		}
		for (const tok of staleRefs(src)) {
			violations.push(`${f}: "${tok}" looks like an MCP tool but is not in the live surface (web/src/routes/api/brain-mcp.ts) — update the doc or restore the tool`);
		}
	}
	expect(violations).toEqual([]);
});
