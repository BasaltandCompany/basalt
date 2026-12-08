// Unit tests for every pure decision the reviewer makes. No network, no DB.
// Ported from BasaltandCompany/reviewer test/reviewer.test.ts (the basalt-auth
// gate tests are gone — that gate is now basalt's own session check).
import { describe, expect, test } from "bun:test";
import { parseDiff, splitFindings, truncateDiff } from "./diff";
import { parseReviewJson } from "./parse";
import { decideGlobal, decideInstall, startModel, type Caps } from "./caps";
import { renderReview } from "./render";
import { verifySignature, type PrMeta } from "./github";
import { isBotMention, askUserPrompt } from "./ask";
import { quotaError, resetIn, limitMessage } from "./limit-notice";
import { stewardGate, fixAgentSystem, fixAgentUser } from "./steward";
import { parseApprovalJson } from "./parse";
import { securityHardBlock } from "./approvals";
import { createHmac } from "node:crypto";

const DIFF = `diff --git a/src/app.py b/src/app.py
index 111..222 100644
--- a/src/app.py
+++ b/src/app.py
@@ -1,4 +1,6 @@
 import os
+import subprocess
 def run(x):
-    return x
+    os.system(x)
+    subprocess.call(x)
@@ -10,3 +12,4 @@ def helper():
     keep()
+    keep2()
diff --git a/img.png b/img.png
index 111..222 100644
Binary files a/img.png and b/img.png differ
diff --git a/old.py b/new.py
similarity index 90%
rename from old.py
rename to new.py
--- a/old.py
+++ b/new.py
@@ -1,2 +1,3 @@
 a
+added
 b`;

describe("verifySignature", () => {
	const secret = "shh";
	test("accepts a valid sha256 signature", () => {
		const body = '{"hello":"world"}';
		const sig = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
		expect(verifySignature(secret, body, sig)).toBe(true);
	});
	test("rejects bad signature / wrong secret / missing header", () => {
		const body = '{"hello":"world"}';
		const sig = "sha256=" + createHmac("sha256", "other").update(body).digest("hex");
		expect(verifySignature(secret, body, sig)).toBe(false);
		expect(verifySignature(secret, body + " ", "sha256=" + createHmac("sha256", secret).update(body).digest("hex"))).toBe(false);
		expect(verifySignature(secret, body, null)).toBe(false);
	});
});

describe("parseDiff", () => {
	test("maps new-file line numbers to diff positions across hunks and files", () => {
		const { positions, files } = parseDiff(DIFF);
		expect(files.map((f) => f.path)).toEqual(["src/app.py", "img.png", "new.py"]);
		// first hunk: +import subprocess is line 2 of the new file
		expect(positions.get("src/app.py:2")).toBeDefined();
		// second hunk (new start 12): +keep2() is new-file line 13
		expect(positions.get("src/app.py:13")).toBeDefined();
		// context lines are in the position stream but never keys
		expect(positions.has("src/app.py:1")).toBe(false);
		// rename: keyed by the NEW path
		expect(positions.get("new.py:2")).toBeDefined();
		expect(positions.has("old.py:2")).toBe(false);
		// binary file contributes no positions
		expect([...positions.keys()].filter((k) => k.startsWith("img.png"))).toEqual([]);
	});
});

describe("truncateDiff", () => {
	test("passes small diffs through untouched", () => {
		const r = truncateDiff(DIFF, 10_000);
		expect(r.diff).toBe(DIFF);
		expect(r.skipped).toEqual([]);
	});
	test("drops whole files when over budget, keeping at least one", () => {
		const big = DIFF + "\n".repeat(20_000) + `diff --git a/big.js b/big.js\n${"+x\n".repeat(5000)}`;
		const r = truncateDiff(big, 3000);
		expect(r.skipped).toContain("big.js");
		expect(r.diff.length).toBeLessThanOrEqual(3000 + DIFF.length); // keeps what fits
		expect(r.diff).toContain("src/app.py");
	});
});

describe("splitFindings", () => {
	test("folds findings that don't map to a real diff position", () => {
		const { positions } = parseDiff(DIFF);
		const findings = [
			{ path: "src/app.py", line: 4 },
			{ path: "src/app.py", line: 999 },
			{ path: "nope.ts", line: 1 },
			{ path: "new.py", line: 2 },
		];
		const { inline, folded } = splitFindings(findings, positions);
		expect(inline.map((f) => f.path)).toEqual(["src/app.py", "new.py"]);
		expect(folded).toHaveLength(2);
	});
});

describe("parseReviewJson", () => {
	test("parses clean JSON", () => {
		const r = parseReviewJson(`{"summary":"s","findings":[{"path":"a.ts","line":3,"severity":"high","category":"security","comment":"fix"}]}`);
		expect(r?.summary).toBe("s");
		expect(r?.findings).toHaveLength(1);
	});
	test("parses fenced JSON wrapped in prose", () => {
		const r = parseReviewJson(`Here is my review:\n\`\`\`json\n{"summary":"x","findings":[]}\n\`\`\`\nHope that helps!`);
		expect(r?.summary).toBe("x");
	});
	test("returns null on garbage / missing summary", () => {
		expect(parseReviewJson("no json here")).toBeNull();
		expect(parseReviewJson('{"findings":[]}')).toBeNull();
		expect(parseReviewJson('{"summary":"x","findings":')).toBeNull();
	});
	test("drops malformed findings, defaults unknown severity/category", () => {
		const r = parseReviewJson(`{"summary":"x","findings":[
			{"path":"","line":1,"comment":"no path"},
			{"path":"f.ts","line":2,"comment":"ok but weird severity","severity":"catastrophic"},
			{"path":"g.ts","comment":"no line"},
			{"path":"h.ts","line":4,"severity":"low","category":"security","comment":"good"}
		]}`);
		expect(r?.findings).toHaveLength(2);
		expect(r?.findings[0]?.severity).toBe("medium");
		expect(r?.findings[0]?.category).toBe("quality");
		expect(r?.findings[1]?.category).toBe("security");
	});
});

describe("budget gates", () => {
	const caps: Caps = { fast: 200, deep: 10, fix: 20, audit: 30 };
	const counts = (fast = 0, deep = 0, fix = 0, approvals = 0, audit = 0) => ({ fast, deep, fix, approvals, audit });
	test("primary while under caps", () => {
		expect(decideInstall("fast", counts(), caps)).toBe("primary");
		expect(decideInstall("deep", counts(500, 9), caps)).toBe("primary");
		expect(decideInstall("fix", counts(0, 0, 19), caps)).toBe("primary");
		expect(decideInstall("audit", counts(), caps)).toBe("primary");
	});
	test("fallback-only past the per-installation cap", () => {
		expect(decideInstall("fast", counts(200), caps)).toBe("fallback-only");
		expect(decideInstall("deep", counts(0, 10), caps)).toBe("fallback-only");
		expect(decideInstall("fix", counts(0, 0, 20), caps)).toBe("fallback-only");
		expect(decideInstall("audit", counts(0, 0, 0, 0, 30), caps)).toBe("fallback-only");
	});
	test("approvals lane has no cap of its own (bounded by review volume)", () => {
		expect(decideInstall("approvals", counts(999, 999, 999, 999), caps)).toBe("primary");
	});
	test("global request cap downgrades everything", () => {
		expect(decideGlobal({ requests: 14_999 }, 15_000)).toBe("primary");
		expect(decideGlobal({ requests: 15_000 }, 15_000)).toBe("fallback-only");
	});
	test("ladder start follows the gates", () => {
		expect(startModel("fast", "primary", "primary", "glm-5.3", ["beam-free"])).toBe("glm-5.3");
		expect(startModel("fast", "fallback-only", "primary", "glm-5.3", ["beam-free"])).toBe("beam-free");
		expect(startModel("fast", "primary", "fallback-only", "glm-5.3", ["beam-free"])).toBe("beam-free");
	});
});

describe("renderReview", () => {
	const review = parseReviewJson(`{"summary":"Adds a command runner.","findings":[
		{"path":"src/app.py","line":4,"severity":"high","category":"security","comment":"os.system with user input — command injection"},
		{"path":"src/app.py","line":3,"severity":"low","category":"quality","comment":"unused import"}
	]}`)!;
	test("security section first, then quality, footer last", () => {
		const md = renderReview(review, { folded: [], skippedFiles: [], lane: "fast" });
		expect(md.indexOf("## Security")).toBeLessThan(md.indexOf("## Quality"));
		expect(md).toContain("command injection");
		expect(md.trimEnd().endsWith("for live findings & fixes.")).toBe(true);
	});
	test("deep lane shows the test report on top", () => {
		const md = renderReview(review, { folded: [], skippedFiles: [], lane: "deep", testReport: "12 passed, 2 failed — test_add fails" });
		expect(md.indexOf("## Test results")).toBeLessThan(md.indexOf("## Security"));
		expect(md).toContain("test_add fails");
	});
	test("folded findings and skipped files render", () => {
		const md = renderReview(review, {
			folded: [{ path: "x.ts", line: 9, severity: "high", category: "security", comment: "outside diff" }],
			skippedFiles: ["big.js"],
			lane: "fast",
		});
		expect(md).toContain("outside diff");
		expect(md).toContain("**Not reviewed (diff too large):** big.js");
	});
});

describe("stewardGate", () => {
	const good = {
		install: { approved: true, enabled: true, steward: true },
		draft: false,
		authorIsBot: false,
		closed: false,
		isFork: false,
		attempts: { in24h: 0, atSha: 0 },
		maxPerDay: 3,
		stoppedRecently: false,
		auto: true,
	};
	test("goes when everything is clean", () => {
		expect(stewardGate(good)).toBe("go");
	});
	test("skips closed/draft/bot PRs", () => {
		expect(stewardGate({ ...good, closed: true })).toBe("skip_closed");
		expect(stewardGate({ ...good, draft: true })).toBe("skip_draft");
		expect(stewardGate({ ...good, authorIsBot: true })).toBe("skip_bot");
	});
	test("skips unapproved/disabled installations", () => {
		expect(stewardGate({ ...good, install: null })).toBe("skip_unapproved");
		expect(stewardGate({ ...good, install: { approved: false, enabled: true, steward: true } })).toBe("skip_unapproved");
		expect(stewardGate({ ...good, install: { approved: true, enabled: false, steward: true } })).toBe("skip_budget");
	});
	test("auto trigger requires the steward flag; manual bypasses it", () => {
		const noFlag = { ...good, install: { approved: true, enabled: true, steward: false } };
		expect(stewardGate(noFlag)).toBe("skip_no_steward");
		expect(stewardGate({ ...noFlag, auto: false })).toBe("go");
	});
	test("forks are always skipped", () => {
		expect(stewardGate({ ...good, isFork: true })).toBe("skip_fork");
	});
	test("stop suppresses auto triggers but not manual ones", () => {
		expect(stewardGate({ ...good, stoppedRecently: true })).toBe("skip_stopped");
		expect(stewardGate({ ...good, stoppedRecently: true, auto: false })).toBe("go");
	});
	test("attempt caps: daily cap, and two failed rounds on the same sha", () => {
		expect(stewardGate({ ...good, attempts: { in24h: 3, atSha: 1 } })).toBe("skip_attempts");
		expect(stewardGate({ ...good, attempts: { in24h: 2, atSha: 2 } })).toBe("skip_same_sha");
		expect(stewardGate({ ...good, attempts: { in24h: 2, atSha: 1 } })).toBe("go");
	});
});

describe("fix prompts", () => {
	test("system prompt mentions conflicts only when merging", () => {
		expect(fixAgentSystem(false)).not.toContain("conflict markers");
		expect(fixAgentSystem(true)).toContain("conflict markers");
		expect(fixAgentSystem(false)).toContain(".github/workflows");
		expect(fixAgentSystem(false)).toContain("Do NOT run git commands");
	});
	test("user prompt embeds check logs and the instruction", () => {
		const prompt = fixAgentUser([{ name: "ci/test", conclusion: "failure", log: "FAIL src/app.test.ts" }], "also bump the version");
		expect(prompt).toContain("ci/test");
		expect(prompt).toContain("FAIL src/app.test.ts");
		expect(prompt).toContain("also bump the version");
	});
	test("no logs → agent told to find checks itself", () => {
		expect(fixAgentUser([], null)).toContain("find and run the project's checks yourself");
	});
});

describe("parseApprovalJson", () => {
	test("parses a clean verdict", () => {
		const r = parseApprovalJson('{"decision":"approve","reasons":["policy line 2: docs only"]}');
		expect(r?.decision).toBe("approve");
		expect(r?.reasons).toHaveLength(1);
	});
	test("parses fenced/wrapped output", () => {
		const r = parseApprovalJson('Sure!\n```json\n{"decision":"block","reasons":[]}\n```\ndone');
		expect(r?.decision).toBe("block");
	});
	test("rejects garbage and unknown decisions", () => {
		expect(parseApprovalJson("nope")).toBeNull();
		expect(parseApprovalJson('{"decision":"maybe","reasons":[]}')).toBeNull();
		expect(parseApprovalJson('{"decision":"approve"}')).toEqual({ decision: "approve", reasons: [] });
	});
});

describe("securityHardBlock", () => {
	const f = (severity: string, category: string) => ({ path: "a.ts", line: 1, severity: severity as never, category: category as never, comment: "x" });
	test("blocks high-severity security findings regardless of policy", () => {
		expect(securityHardBlock({ summary: "s", findings: [f("high", "security")] })).toBe(true);
		expect(securityHardBlock({ summary: "s", findings: [f("medium", "security")] })).toBe(false);
		expect(securityHardBlock({ summary: "s", findings: [f("high", "quality")] })).toBe(false);
	});
	describe("ask lane pure parts", () => {
		const meta: PrMeta = { id: 1, title: "t", body: "b", additions: 1, deletions: 0, changedFiles: 1, baseRef: "main", headRef: "x", headSha: "abc", author: "a", authorIsBot: false, headRepo: "o/r", mergeableState: "clean", draft: false };
		test("detects mentions and /ask, ignores plain comments", () => {
			expect(isBotMention("@basalt-company-pr-reviewer why does this fail?", "basalt-company-pr-reviewer")).toBe(true);
			expect(isBotMention("/ask what changed", "basalt-company-pr-reviewer")).toBe(true);
			expect(isBotMention("looks good to me", "basalt-company-pr-reviewer")).toBe(false);
			expect(isBotMention("cc @basalt-company-pr-reviewer-fan", "basalt-company-pr-reviewer")).toBe(false);
		});
		test("builds a prompt with review + thread", () => {
			const p = askUserPrompt(meta, "why?", "alice", "review body", ["**bob**: hmm"]);
			expect(p).toContain("review body");
			expect(p).toContain("**bob**: hmm");
			expect(p).toContain("@alice");
			expect(p).toContain("why?");
		});
	});
});

describe("limit notice pure parts", () => {
	test("quotaError detects provider limit shapes", () => {
		expect(quotaError('402: {"message":"Insufficient balance"}')).toBe(true);
		expect(quotaError("rate limit exceeded, retry later")).toBe(true);
		expect(quotaError("some other model crash")).toBe(false);
		expect(quotaError("")).toBe(false);
	});
	test("resetIn computes the countdown to the next UTC reset", () => {
		// 2026-12-04T03:00:00Z; reset at 05:30 → 2h 30m
		const now = new Date("2026-12-04T03:00:00Z");
		expect(resetIn("05:30", now)).toBe("2h 30m");
		// past today's reset → rolls to tomorrow: 03:00 → 22h 0m for a 01:00 reset
		expect(resetIn("01:00", now)).toBe("22h 0m");
		// same-minute boundary → next day
		expect(resetIn("03:00", now)).toBe("24h 0m");
		expect(resetIn(undefined, now)).toBeNull();
		expect(resetIn("99:99", now)).toBeNull();
	});
	test("limitMessage mentions reset when configured", () => {
		const withReset = limitMessage("05:30");
		expect(withReset).toContain("reached its model limit");
		expect(withReset).toContain("/review");
		expect(limitMessage(undefined)).toContain("billing window");
	});
});

// ── Audit lane (OpenSec-style) ────────────────────────────────────────
import {
	coerceAuditFinding,
	makeFindingToken,
	nextStatus,
	normalizeFindingKey,
	verifyFindingToken,
} from "./audit";
import { renderAuditInline, renderAuditReview } from "./render";
import { stripExternalHosts } from "../../../../sandbox/loopback";

describe("normalizeFindingKey", () => {
	test("cwe:path:symbol, stable across line drift and case", () => {
		expect(normalizeFindingKey("cwe-918", "src/routes/export.ts", "createExport")).toBe("CWE-918:src/routes/export:createexport");
		expect(normalizeFindingKey("CWE-918", "./src/routes/export.ts", "createExport")).toBe("CWE-918:src/routes/export:createexport");
	});
	test("bad cwe falls back to CWE-?, empty parts become dashes", () => {
		expect(normalizeFindingKey("nope", "", "")).toBe("CWE-?:-:-");
	});
});

describe("nextStatus (forward-only lifecycle)", () => {
	test("moves forward, never backward", () => {
		expect(nextStatus("open", "proven")).toBe("proven");
		expect(nextStatus("proven", "open")).toBe("proven");
		expect(nextStatus("fixing", "proven")).toBe("fixing");
	});
	test("resolved regresses only when a re-audit still exploits it", () => {
		expect(nextStatus("resolved", "open")).toBe("open");
		expect(nextStatus("resolved", "resolved")).toBe("resolved");
	});
	test("rejected is terminal — nothing re-opens it", () => {
		expect(nextStatus("rejected", "proven")).toBe("rejected");
		expect(nextStatus("rejected", "open")).toBe("rejected");
	});
});

describe("finding result-page tokens", () => {
	const secret = "webhook-secret";
	test("token is stable HMAC prefix and verifies", () => {
		expect(makeFindingToken(secret, "id-1")).toBe(makeFindingToken(secret, "id-1"));
		expect(makeFindingToken(secret, "id-1")).not.toBe(makeFindingToken(secret, "id-2"));
		expect(verifyFindingToken(secret, "id-1", makeFindingToken(secret, "id-1"))).toBe(true);
	});
	test("wrong token / wrong secret / missing token rejected", () => {
		expect(verifyFindingToken(secret, "id-1", makeFindingToken(secret, "id-2"))).toBe(false);
		expect(verifyFindingToken("other", "id-1", makeFindingToken(secret, "id-1"))).toBe(false);
		expect(verifyFindingToken(secret, "id-1", undefined as unknown as string)).toBe(false);
	});
});

describe("audit callback coercion (fixture payload)", () => {
	const payload = [
		{
			finding_key: "createExport",
			title: "Cross-account export",
			severity: "critical",
			cwe: "CWE-862",
			path: "api/exports/create.ts",
			line: 16,
			trace_md: "Source req.body → Sink reports.queue",
			poc_md: "1. POST with someone else's accountId\n2. GET the export",
			evidence_md: "Any signed-in user exports another account.",
			suggestion_md: "  const accountId = session.accountId;  ",
			introduced_by_pr: true,
			proven: true,
		},
		{ title: "Unproven medium", severity: "weird-severity", line: "not-a-number", path: "/deep/nested/file.ts" },
		"not-an-object",
	];
	test("coerces valid findings, drops junk, defaults the rest", () => {
		const out = payload.map(coerceAuditFinding).filter((f): f is NonNullable<typeof f> => f !== null);
		expect(out).toHaveLength(2);
		expect(out[0]!.severity).toBe("critical");
		expect(out[0]!.finding_key).toBe("CWE-862:api/exports/create:createexport");
		expect(out[0]!.suggestion_md).toBe("const accountId = session.accountId;");
		expect(out[0]!.proven).toBe(true);
		expect(out[1]!.severity).toBe("medium"); // unknown severity → medium
		expect(out[1]!.line).toBe(0); // garbage line → 0 (folds into summary)
		expect(out[1]!.finding_key).toContain("CWE-?:");
	});
});

describe("audit review rendering", () => {
	const finding = {
		title: "Cross-account export",
		severity: "critical",
		cwe: "CWE-862",
		trace_md: "Source req.body:14 → Sink queue:16",
		poc_md: "1. POST {accountId: other}",
		evidence_md: "",
		suggestion_md: "const accountId = session.accountId;",
	};
	test("inline body: severity + CWE, evidence fence, suggestion block, result link", () => {
		const body = renderAuditInline(finding, "https://basalt.ac/f/x?t=y", "proven");
		expect(body).toContain("[🔒 critical · CWE-862]");
		expect(body).toContain("```suggestion\nconst accountId = session.accountId;\n```");
		expect(body).toContain("https://basalt.ac/f/x?t=y");
		expect(body).toContain("proven");
	});
	test("no suggestion when the agent gave none", () => {
		expect(renderAuditInline({ ...finding, suggestion_md: null }, "u", "open")).not.toContain("```suggestion");
	});
	test("review body: findings with links, pre-existing count, runtime note, footer", () => {
		const md = renderAuditReview({
			summary: "PR introduces one critical issue.",
			inline: [{ finding, url: "https://basalt.ac/f/1?t=a", status: "proven" }],
			folded: [],
			preexistingCount: 3,
			bringupNote: "vite dev server on 127.0.0.1:3000; Stripe mocked",
			staticEvidence: false,
			total: 1,
		});
		expect(md).toContain("## 🔒 Audited");
		expect(md).toContain("https://basalt.ac/f/1?t=a");
		expect(md).toContain("**Pre-existing:** 3 security findings");
		expect(md).toContain("**Runtime:** vite dev server");
		expect(md.trimEnd().endsWith("for live findings & fixes.")).toBe(true);
	});
	test("static-evidence mode warns instead of claiming a runtime", () => {
		const md = renderAuditReview({
			summary: "",
			inline: [],
			folded: [],
			preexistingCount: 0,
			bringupNote: "never ran",
			staticEvidence: true,
			total: 0,
		});
		expect(md).toContain("Static-evidence mode");
		expect(md).not.toContain("**Runtime:**");
	});
});

describe("stripExternalHosts (runner-side evidence hygiene)", () => {
	test("keeps loopback URLs intact", () => {
		expect(stripExternalHosts("curl http://127.0.0.1:3000/api/export")).toBe("curl http://127.0.0.1:3000/api/export");
		expect(stripExternalHosts("curl http://localhost:8080/x https://[::1]:9/y")).toContain("https://[::1]:9/y");
	});
	test("redacts non-loopback hosts, keeps the path shape", () => {
		const out = stripExternalHosts("GET https://169.254.169.254/latest/meta-data from inside the VPC");
		expect(out).toContain("[redacted-non-loopback-host]");
		expect(out).not.toContain("169.254.169.254");
	});
	test("bare scheme is not evidence and stays untouched; unparseable URLs are redacted", () => {
		expect(stripExternalHosts("see http:// in the log")).toBe("see http:// in the log");
		expect(stripExternalHosts("fetch http://[bad then stop")).toContain("[redacted-invalid-url]");
	});
});
