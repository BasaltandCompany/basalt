// ISS-181 regression tripwire: admin surfaces must gate on the Supabase ROLE
// (app_metadata.role via isAdminSession), never on a bare session — the OAuth
// consent page signs ANY Supabase user in with the same mc-* cookies admins
// use, so "has tokens" authenticates portal members too. API-key, cron-secret,
// share-token and portal-cookie guards are different mechanisms and fine.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const API_DIR = join(import.meta.dir, "..", "routes", "api");

function tsFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		if (name.endsWith(".test.ts")) return [];
		return statSync(p).isDirectory() ? tsFiles(p) : name.endsWith(".ts") ? [p] : [];
	});
}

/** Routes where a bare Supabase session is legitimate (not an admin gate). */
const BARE_SESSION_ALLOWLIST = [
	// By-design dual audience: portal installers matched by email to client_members.
	"routes/api/reviewer/install.ts",
	// getAuthedClient() only picks the redirect target for authed non-admins;
	// the gate itself is isAdminSession().
	"routes/api/email/oauth.ts",
	"routes/api/github/authorize.ts",
];

describe("auth guards (ISS-181)", () => {
	test("isAdminSession discriminates on app_metadata.role, not session existence", () => {
		const src = readFileSync(join(import.meta.dir, "admin-session.ts"), "utf8");
		expect(src).toMatch(/app_metadata\?\.role === "admin"/);
	});

	test("no /api route trusts a bare Supabase session as an admin gate", () => {
		const offenders = tsFiles(API_DIR).filter((p) => {
			const rel = p.slice(p.indexOf("routes/api"));
			if (BARE_SESSION_ALLOWLIST.some((a) => rel.endsWith(a))) return false;
			const src = readFileSync(p, "utf8");
			return /\b(getAuthedClient|getCurrentUser)\b/.test(src);
		});
		expect(offenders.join("\n")).toBe("");
	});

	test("every requireAdmin definition roles through admin-session (no session-only copies)", () => {
		// recursive: session-only copies could hide in subdirectories (lib/brain/…)
		const offenders = tsFiles(import.meta.dir).flatMap((p) => {
			const src = readFileSync(p, "utf8");
			if (!/function requireAdmin/.test(src)) return [];
			// ok: re-export/import from admin-session, or a role check in the body
			const ok =
				src.includes('from "./admin-session"') ||
				src.includes('from "~/lib/admin-session"') ||
				/function requireAdmin[\s\S]{0,400}?isAdminSession\(\)/.test(src);
			return ok ? [] : [p.slice(p.indexOf("src/lib"))];
		});
		expect(offenders.join("\n")).toBe("");
	});
});
