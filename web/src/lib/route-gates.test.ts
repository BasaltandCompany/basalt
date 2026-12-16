// Route-gate manifest — mechanically enforces the ISS-181 lesson: admin data
// plane gates on app_metadata.role (requireAdmin), never on a bare session.
// Two checks, both structural (source-reading, no db):
//   1. every RPC export (query/formAction) in a manifest module calls
//      await requireAdmin(), unless explicitly allowlisted with a floor gate;
//   2. no /admin route imports RPC modules outside the manifest — a new admin
//      query module must join the manifest (and pass check 1) before use.
// Scope note: routes/api/** is excluded on purpose — those endpoints use
// heterogeneous auth (mc_ keys, funnel key, webhook signatures, portal
// sessions) where a single rule would be wrong. Modeled in tlaplus/AccessGate.tla.
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { test, expect } from "bun:test";

const WEB = dirname(dirname(import.meta.dir)); // repo/web

/** allowlist: exports that intentionally skip requireAdmin, with the gate that MUST be present instead */
const MANIFEST: Record<string, Record<string, { reason: string; floor?: RegExp }>> = {
	"~/lib/queries": {
		getUserQuery: { reason: "any authed account's own user record", floor: /getAuthedClient|getCurrentUser/ },
		loginAction: { reason: "public auth flow" },
		adminForgotPasswordAction: { reason: "public auth flow" },
		adminResetPasswordAction: { reason: "public auth flow" },
	},
	"~/lib/proof-queries": {
		getClientProofQuery: { reason: "portal surface — client membership gate", floor: /getClient\(/ },
		submitProofReviewAction: { reason: "portal surface — client membership gate", floor: /getClient\(/ },
		getPublishedProofsQuery: { reason: "public marketing /proof — only published, approved copy leaves" },
		getPublicProofQuery: { reason: "public marketing /proof — only published, approved copy leaves" },
	},
	"~/lib/admin-queries": {},
	"~/lib/overview": {},
	"~/lib/email-queries": {},
	"~/lib/docs-queries": {},
	"~/lib/dispatch-queries": {
		getDispatchIssuesQuery: { reason: "public published dispatch (newsletter archive)" },
		getDispatchIssueQuery: { reason: "public published dispatch (newsletter archive)" },
	},
	"~/lib/agent-run-queries": {},
	"~/lib/oauth-queries": {
		oauthLoginAction: { reason: "public IdP sign-in" },
		getConsentQuery: { reason: "any authed user's own consent state", floor: /getAuthedClient/ },
		approveConsentAction: { reason: "any authed user's own consent decision", floor: /consentDecision/ },
		denyConsentAction: { reason: "any authed user's own consent decision", floor: /consentDecision/ },
	},
	"~/lib/impersonation": {
		getImpersonatingQuery: { reason: "any authed user's own impersonation flag", floor: /getCurrentUser|getCookie/ },
	},
	"~/lib/brain/admin": {},
	"~/lib/reviewer/findings-page": {
		getFindingPageQuery: { reason: "external reviewer surface — HMAC capability token", floor: /verifyFindingToken/ },
	},
	"~/lib/waveform": {},
};

const PUBLIC_ADMIN_ROUTES = ["login.tsx", "logout.tsx", "reset-password.tsx"];

/** split source into RPC exports: {name, text-through-next-export} */
function rpcExports(src: string): { name: string; body: string }[] {
	const starts: { name: string; start: number }[] = [];
	const re = /export const (\w+) = (?:query|formAction)\(/g;
	for (let m: RegExpExecArray | null; (m = re.exec(src)); ) starts.push({ name: m[1]!, start: m.index });
	return starts.map((s, i) => ({
		name: s.name,
		body: src.slice(s.start, i + 1 < starts.length ? starts[i + 1]!.start : src.length),
	}));
}

function ungatedRpcs(moduleSpec: string, src: string): string[] {
	const allows = MANIFEST[moduleSpec] ?? {};
	return rpcExports(src)
		.filter((e) => {
			// DEFAULT-DENY: every RPC export needs await requireAdmin() or an
			// explicit allowlist entry — an export that leaks through an imported
			// helper (no db/service call in its body) must not bypass the gate.
			const guardZoneEnd = e.body.search(PROTECTED_OP);
			const guardZone = guardZoneEnd === -1 ? e.body : e.body.slice(0, guardZoneEnd);
			if (/await requireAdmin\(\)/.test(guardZone)) return false;
			const allow = allows[e.name];
			if (!allow) return true;
			if (!allow.floor) return false; // public-by-design allowlist
			// floor must exist in the guard zone when protected ops are present,
			// anywhere in the export otherwise
			return !(guardZoneEnd === -1 ? allow.floor.test(e.body) : allow.floor.test(guardZone));
		})
		.map((e) => `${moduleSpec} :: ${e.name}`);
}

function specToFile(spec: string): string {
	return join(WEB, spec.replace("~/", "src/") + ".ts");
}

test("classifier flags ungated RPC exports (fixture self-check)", () => {
	const gated = `export const a = query(async () => {\n\t"use server";\n\tawait requireAdmin();\n\treturn db.select().from(t);\n});\n`;
	const ungated = `export const b = query(async () => {\n\t"use server";\n\treturn db.select().from(t);\n});\n`;
	expect(ungatedRpcs("~/lib/x.ts", gated)).toEqual([]);
	expect(ungatedRpcs("~/lib/x.ts", ungated)).toEqual(["~/lib/x.ts :: b"]);
});

// protected = direct DB access OR privileged service/helper calls (storage,
// service-role clients, computeWaveform's storage read). A new privileged
// helper must be added here or the manifest gate can't see it.
const PROTECTED_OP = /await db\.|db\.(select|insert|update|delete|transaction)|supabaseService|supabaseAdmin|computeWaveform\(/;

test("classifier flags late gates (fixture self-check)", () => {
	// guard AFTER the first protected op must fail, guard before must pass
	const late = `export const c = query(async () => {\n\t"use server";\n\tconst rows = await db.select().from(t);\n\tawait requireAdmin();\n});\n`;
	expect(ungatedRpcs("~/lib/x.ts", late)).toEqual(["~/lib/x.ts :: c"]);
	// privileged helpers (storage via supabaseService) count as protected too —
	// an ungated storage read must flag (reviewer: getWaveformQuery case)
	const storage = `export const d = query(async () => {\n\t"use server";\n\treturn computeWaveform(p);\n});\n`;
	expect(ungatedRpcs("~/lib/x.ts", storage)).toEqual(["~/lib/x.ts :: d"]);
	const gatedStorage = `export const e = query(async () => {\n\t"use server";\n\tawait requireAdmin();\n\treturn computeWaveform(p);\n});\n`;
	expect(ungatedRpcs("~/lib/x.ts", gatedStorage)).toEqual([]);
	// DEFAULT-DENY: a leak through an imported helper (no direct db/service
	// call) must still flag without an allowlist entry (reviewer round 3)
	const helper = `export const f = query(async () => {\n\t"use server";\n\treturn getPersonDossier(p);\n});\n`;
	expect(ungatedRpcs("~/lib/x.ts", helper)).toEqual(["~/lib/x.ts :: f"]);
});

test("manifest modules: every RPC export calls requireAdmin (or allowlisted floor)", () => {
	const violations = Object.keys(MANIFEST).flatMap((spec) => {
		let src: string;
		try {
			src = readFileSync(specToFile(spec), "utf8");
		} catch (e) {
			return [`${spec}: manifest entry unreadable (${String(e).slice(0, 80)}) — stale manifest key`];
		}
		return ungatedRpcs(spec, src);
	});
	expect(violations).toEqual([]);
});

function walkAdminRoutes(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkAdminRoutes(p));
		else if (/\.(tsx|ts)$/.test(entry.name) && !PUBLIC_ADMIN_ROUTES.includes(entry.name)) out.push(p);
	}
	return out;
}

test("admin routes only import RPC modules that are in the manifest", () => {
	const adminDir = join(WEB, "src/routes/admin");
	const violations: string[] = [];
	for (const route of walkAdminRoutes(adminDir)) {
		const src = readFileSync(route, "utf8");
		// catch BOTH ~/lib/… and relative ../../lib/… specifiers — the latter
		// must not bypass the manifest
		const specs = [
			...[...src.matchAll(/from "(~\/lib\/[^"]+)"/g)].map((m) => m[1]!),
			...[...src.matchAll(/from "((?:\.\.\/)+lib\/[^"]+)"/g)].map(
				(m) => "~/" + m[1]!.replace(/^(?:\.\.\/)+lib\//, "lib/"),
			),
		];
		for (const spec of specs) {
			if (spec in MANIFEST) continue;
			let modSrc: string;
			try {
				modSrc = readFileSync(specToFile(spec), "utf8");
			} catch {
				continue; // not a .ts lib file (dir index etc.) — not an RPC module
			}
			if (/= (?:query|formAction)\(/.test(modSrc))
				violations.push(`${route.replace(WEB + "/", "")} imports ${spec} — RPC module outside the route-gates manifest; gate it and add it to MANIFEST in route-gates.test.ts`);
		}
	}
	expect(violations).toEqual([]);
});
