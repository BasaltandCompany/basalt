// Sandbox runner — the ONLY process an ephemeral Fly Machine executes.
// Two job kinds arrive via JOB_JSON:
//   kind "review" (default): clone the PR, flash runs the tests, the review
//     model produces the verdict.
//   kind "fix": clone the PR branch, an agent edits until the failing checks
//     pass, and the RUNNER (never the model) commits and pushes to the PR
//     branch — honoring a stop-check before pushing.
// Both POST the result to the service callback; the machine auto-destroys.
//
// Environment: JOB_JSON, GITHUB_TOKEN (installation token), OPENCODE_API_KEY,
// PI_CODING_AGENT_DIR, REVIEW_MODEL, TEST_MODEL, MODELS_LADDER,
// SANDBOX_TIMEOUT_MS, CHECK_LOG_MAX_CHARS.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripExternalHosts } from "./loopback";

// Git auth WITHOUT persisting credentials: pass the installation token as a
// per-invocation http header (`git -c ...`). `-c` never touches .git/config,
// so the audit/fix agent can't read the token out of the checkout.
const GIT_AUTH = "-c http.extraHeader=\"Authorization: Basic $(printf 'x-access-token:%s' \"$GITHUB_TOKEN\" | base64 | tr -d '\\n')\"";
type Job = {
	jobId: string;
	kind?: "review" | "fix" | "finding_fix" | "audit";
	repo: string;
	prNumber?: number;
	prGithubId?: number;
	commitSha?: string;
	callbackUrl: string;
	jobToken: string;
	models: string[];
	onlyFallback: boolean;
	// finding_fix jobs:
	baseRef?: string; // repo default branch
	branchName?: string; // basalt/fix-<slug>
	title?: string; // PR title
	instruction?: string; // the agent's brief (fix text / review findings)
	// fix jobs:
	headSha?: string;
	headRef?: string;
	stopUrl?: string;
	conflict?: boolean;
	fixInstruction?: string | null;
	failingChecks?: Array<{ name: string; conclusion: string; log: string }>;
	// audit jobs: depth (static = cheap per-PR scan; deep = bring-up + PoC),
	// scope (pr = diff-aware; repo = full default-branch weekly audit)
	depth?: "static" | "deep";
	scope?: "pr" | "repo";
	baseBranch?: string;
	// findings whose checks get re-run (deep: PoC re-runs; static: code check)
	recheck?: Array<{ finding_key: string; title: string; cwe: string; trace_md: string; poc_md: string; pr_number: number }>;
};

const job: Job = JSON.parse(process.env.JOB_JSON ?? "{}");
const TEST_MODEL = process.env.TEST_MODEL ?? "glm-5.3-flash";
const REVIEW_MODEL = process.env.REVIEW_MODEL ?? "glm-5.3";
const TIMEOUT_MS = Number(process.env.SANDBOX_TIMEOUT_MS ?? 14 * 60 * 1000);
const started = Date.now();
let piRuns = 0;

function hardDeadline(): number {
	return TIMEOUT_MS - (Date.now() - started);
}

function runPi(opts: { cwd: string; systemPrompt: string; userPrompt: string; model: string; tools?: string[]; timeoutMs: number }): Promise<{ ok: boolean; output: string }> {
	const args = ["--print", "--no-session", "--provider", "opencode-go", "--model", opts.model, "--system-prompt", opts.systemPrompt];
	args.push(...(opts.tools?.length ? ["--tools", opts.tools.join(",")] : ["-nt"]));
	const child = spawn("pi", args, {
		cwd: opts.cwd,
		env: { ...process.env, NO_COLOR: "1" },
		stdio: ["pipe", "pipe", "pipe"],
	});
	let out = "";
	const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs);
	child.stdout.on("data", (d: Buffer) => (out += d.toString()));
	child.stderr.on("data", () => {});
	return new Promise((resolve) => {
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ ok: code === 0, output: out });
		});
		child.stdin.write(opts.userPrompt);
		child.stdin.end();
	});
}

async function sh(cmd: string, cwd?: string): Promise<{ ok: boolean; out: string }> {
	const child = spawn("bash", ["-c", cmd], { cwd, stdio: ["ignore", "pipe", "pipe"] });
	let out = "";
	child.stdout.on("data", (d: Buffer) => (out += d.toString()));
	child.stderr.on("data", (d: Buffer) => (out += d.toString()));
	return new Promise((resolve) => {
		child.on("close", (code) => resolve({ ok: code === 0, out }));
	});
}

function extractJson(text: string): unknown | null {
	const unfenced = text.replace(/```(?:json)?\s*/g, "").replace(/```/g, "");
	const start = unfenced.indexOf("{");
	const end = unfenced.lastIndexOf("}");
	if (start === -1 || end <= start) return null;
	try {
		return JSON.parse(unfenced.slice(start, end + 1));
	} catch {
		return null;
	}
}

/** Ask the service whether this job was stopped (`@basalt stop`). Best effort:
 *  network trouble returns false — never silently drops a real fix. */
async function checkStop(): Promise<boolean> {
	if (!job.stopUrl) return false;
	try {
		const res = await fetch(`${job.stopUrl}?jobId=${encodeURIComponent(job.jobId)}&jobToken=${encodeURIComponent(job.jobToken)}`);
		const j = (await res.json()) as { stopped?: boolean };
		return !!j.stopped;
	} catch {
		return false;
	}
}

async function report(payload: Record<string, unknown>): Promise<void> {
	const res = await fetch(job.callbackUrl, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			jobId: job.jobId,
			jobToken: job.jobToken,
			repo: job.repo,
			prNumber: job.prNumber,
			prGithubId: job.prGithubId,
			...payload,
		}),
	});
	console.log(`[runner] callback status ${res.status} jobId=${job.jobId} kind=${job.kind ?? "review"}`);
	if (!res.ok) {
		const detail = (await res.text().catch(() => "")).slice(0, 200);
		console.log(`[runner] callback rejected: ${detail}`);
	}
}

// ── finding_fix mode (one-click fix PRs from the basalt dashboard) ────
async function runFindingFixJob(): Promise<void> {
	if (!job.baseRef || !job.branchName) throw new Error("finding_fix job missing baseRef/branchName");
	const ladder = job.models?.length ? job.models : [REVIEW_MODEL];
	const workdir = mkdtempSync(join(tmpdir(), "fixpr-"));
	const repoDir = `${workdir}/repo`;

	const clone = await sh(
		`git ${GIT_AUTH} clone --quiet --branch ${job.baseRef} https://github.com/${job.repo}.git ${repoDir}`,
	);
	if (!clone.ok) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);

	if (await checkStop()) {
		await report({ kind: "finding_fix", status: "stopped" });
		return;
	}

	const fixSystem = `You are Basalt's automated security engineer. You are working inside a checked-out repository. Apply the required fix exactly and minimally.
Rules:
- Change ONLY what the finding requires. No drive-by refactors, no dependency bumps beyond what the fix demands.
- Never edit CI workflow files (.github/workflows) and never weaken tests to make a problem invisible.
- Do NOT run git commands — the runner commits, pushes, and opens the PR for you.
- If the fix is not mechanical (needs design decisions or credentials you don't have): {"canFix": false, "summary": "why not"}.
Respond with ONLY a JSON object, no prose, no fences:
{"canFix": true, "summary": "2-4 sentences: what you changed and how it addresses the finding"}`;

	let summary = "";
	let usedModel = ladder[0]!;
	const agentTimeout = Math.max(hardDeadline() - 90_000, 60_000);
	for (const model of ladder) {
		const run = await runPi({
			cwd: repoDir,
			model,
			tools: ["read", "grep", "find", "ls", "bash", "edit"],
			systemPrompt: fixSystem,
			userPrompt: job.instruction ?? "Apply the described fix.",
			timeoutMs: agentTimeout,
		});
		piRuns++;
		const parsed = run.ok ? (extractJson(run.output) as { canFix?: boolean; summary?: string } | null) : null;
		if (parsed?.summary) {
			summary = parsed.summary;
			usedModel = model;
			break;
		}
		if (!summary) summary = run.output.slice(0, 800);
	}

	const dirty = await sh("git status --porcelain", repoDir);
	if (!dirty.out.trim()) {
		await report({ kind: "finding_fix", status: "cant_fix", summary: summary || "the agent made no changes", model: usedModel, requests: piRuns });
		return;
	}

	if (await checkStop()) {
		await report({ kind: "finding_fix", status: "stopped" });
		return;
	}

	const title = (job.title ?? "Basalt: automated fix").replace(/["\\]/g, "");
	const commit = await sh(
		`git config user.name "basalt-reviewer[bot]" && git config user.email "basalt-reviewer[bot]@users.noreply.github.com" && git checkout -q -b ${job.branchName} && git add -A && git commit -q -m "${title}" -m "Automated fix by Basalt. Review before merging."`,
		repoDir,
	);
	if (!commit.ok) throw new Error(`commit failed: ${commit.out.slice(0, 300)}`);

	const push = await sh(`git ${GIT_AUTH} push --quiet -u origin ${job.branchName}`, repoDir);
	if (!push.ok) {
		await report({ kind: "finding_fix", status: "push_blocked", summary, model: usedModel, requests: piRuns, error: push.out.slice(0, 300) });
		return;
	}

	// Open the PR (runner-owned, like every git action).
	const prRes = await fetch(`https://api.github.com/repos/${job.repo}/pulls`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
			Accept: "application/vnd.github+json",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			title: job.title ?? "Basalt: automated fix",
			head: job.branchName,
			base: job.baseRef,
			body: `${summary || "Automated fix for a Basalt security finding."}\n\n---\n🪨 Automated fix by **Basalt** — review before merging.`,
		}),
	});
	if (!prRes.ok) {
		const text = await prRes.text();
		await report({ kind: "finding_fix", status: "push_blocked", summary, model: usedModel, requests: piRuns, error: `PR create failed: ${prRes.status} ${text.slice(0, 250)}` });
		return;
	}
	const pr = (await prRes.json()) as { html_url: string; number: number };
	await report({ kind: "finding_fix", status: "opened", prUrl: pr.html_url, prNumber: pr.number, branchName: job.branchName, summary, model: usedModel, requests: piRuns });
}

// ── fix mode ─────────────────────────────────────────────────────────────
async function runFixJob(): Promise<void> {
	if (!job.headRef) throw new Error("fix job missing headRef");
	const ladder = job.models?.length ? job.models : [REVIEW_MODEL];
	const workdir = mkdtempSync(join(tmpdir(), "fix-"));
	const repoDir = `${workdir}/repo`;

	const clone = await sh(
		`git ${GIT_AUTH} clone --quiet https://github.com/${job.repo}.git ${repoDir} &&
		 cd ${repoDir} && git ${GIT_AUTH} fetch --quiet origin pull/${job.prNumber}/head && git checkout --quiet -B steward-work FETCH_HEAD`,
	);
	if (!clone.ok) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);

	// Runner-owned merge of base (the agent resolves the conflict markers).
	if (job.conflict && job.baseRef) {
		await sh(`git ${GIT_AUTH} fetch --quiet origin ${job.baseRef} && git merge --no-commit --no-ff origin/${job.baseRef} || true`, repoDir);
	}

	if (await checkStop()) {
		await report({ kind: "fix", status: "stopped" });
		return;
	}

	const fixSystem = `You are the Basalt steward: an automated engineer whose job is to make a pull request's failing checks pass. You are working inside a checked-out repository.
${job.conflict ? "A merge of the base branch has already been attempted and left conflict markers in the working tree. Resolve those conflicts first.\n" : ""}
Rules:
- Fix ONLY what the failing checks or the user instruction require. Keep changes minimal.
- Never edit CI workflow files (.github/workflows), never weaken or delete tests to force them green, never disable the failing check.
- Do NOT run git commands — the runner commits and pushes for you.
- You have at most 2 rounds: run the failing check, edit, re-run. Install dependencies if needed.
Respond with ONLY a JSON object, no prose, no fences:
{"canFix": true, "summary": "2-4 sentences: what you changed and why it fixes the failures"}
If it needs a human (flaky infra, missing credentials, design change): {"canFix": false, "summary": "why not"}`;

	const checkLines = (job.failingChecks ?? []).length
		? (job.failingChecks ?? []).map((c) => `- ${c.name} (${c.conclusion})\n  log tail:\n${c.log || "  (no log available)"}`).join("\n")
		: "(no check logs available — find and run the project's checks yourself)";
	const fixUser = `Failing checks:\n${checkLines}\n\n${job.fixInstruction ? `User instruction: ${job.fixInstruction}\n\n` : ""}Fix it now.`;

	let summary = "";
	let usedModel = ladder[0]!;
	const agentTimeout = Math.max(hardDeadline() - 90_000, 60_000);
	for (const model of ladder) {
		const run = await runPi({
			cwd: repoDir,
			model,
			tools: ["read", "grep", "find", "ls", "bash", "edit"],
			systemPrompt: fixSystem,
			userPrompt: fixUser,
			timeoutMs: agentTimeout,
		});
		piRuns++;
		const parsed = run.ok ? (extractJson(run.output) as { canFix?: boolean; summary?: string } | null) : null;
		if (parsed?.summary) {
			summary = parsed.summary;
			usedModel = model;
			break;
		}
		if (!summary) summary = run.output.slice(0, 800); // degraded fallback text
	}

	// The agent edited nothing → honest give-up (never push an empty commit).
	const dirty = await sh("git status --porcelain", repoDir);
	if (!dirty.out.trim()) {
		await report({ kind: "fix", status: "cant_fix", summary: summary || "the agent made no changes", model: usedModel, requests: piRuns });
		return;
	}

	// Stop check before pushing (the point of no return).
	if (await checkStop()) {
		await report({ kind: "fix", status: "stopped" });
		return;
	}

	const commit = await sh(
		`git config user.name "basalt-reviewer[bot]" && git config user.email "basalt-reviewer[bot]@users.noreply.github.com" &&
		 git add -A && git commit -q -m "🪨 Basalt steward: fix failing checks" -m "Automated fix by Basalt. Revert with: git revert <sha>."`,
		repoDir,
	);
	if (!commit.ok) throw new Error(`commit failed: ${commit.out.slice(0, 300)}`);

	const push = await sh(`git ${GIT_AUTH} push --quiet origin HEAD:refs/heads/${job.headRef}`, repoDir);
	if (!push.ok) {
		await report({ kind: "fix", status: "push_blocked", summary, model: usedModel, requests: piRuns, error: push.out.slice(0, 300) });
		return;
	}
	const pushedSha = (await sh("git rev-parse HEAD", repoDir)).out.trim();
	const changedFiles = (await sh(`git diff --name-only ${job.headSha ?? "HEAD"}..HEAD`, repoDir)).out.trim().split("\n").filter(Boolean);
	await report({ kind: "fix", status: "pushed", pushedSha, changedFiles, summary, model: usedModel, requests: piRuns });
}

// ── review mode (unchanged) ──────────────────────────────────────────────
async function runReviewJob(): Promise<void> {
	const workdir = mkdtempSync(join(tmpdir(), "review-"));

	// 1. clone + checkout the PR head
	const clone = await sh(
		`git ${GIT_AUTH} clone --quiet https://github.com/${job.repo}.git ${workdir}/repo &&
		 cd ${workdir}/repo && git ${GIT_AUTH} fetch --quiet origin pull/${job.prNumber}/head && git checkout --quiet --detach FETCH_HEAD`,
	);
	if (!clone.ok) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);
	const repoDir = `${workdir}/repo`;

	// files touched by the PR (names only, for the test-phase prompt)
	const files = await sh("git diff --name-only HEAD~1 2>/dev/null || git diff --name-only $(git merge-base HEAD origin/main 2>/dev/null || echo HEAD~1)", repoDir);

	// 2. phase 1 — flash model runs the test suite
	const phase1Timeout = Math.max(hardDeadline() - 90_000, 60_000);
	const p1 = await runPi({
		cwd: repoDir,
		model: TEST_MODEL,
		tools: ["read", "grep", "find", "ls", "bash"],
		systemPrompt: `You are a test engineer in a checked-out repository. Find and RUN the project's test suite (package.json scripts, Makefile, pytest.ini, go.mod, Cargo.toml). Do NOT fix anything. If the PR touches UI files and an e2e setup exists (playwright/cypress), run related e2e tests. Respond with ONLY JSON: {"available": bool, "command": string|null, "passed": int, "failed": int, "notes": "short paragraph naming failing tests"}. No suite → {"available": false, ...}.`,
		userPrompt: `Files touched by this PR:\n${files.out.trim() || "(unknown)"}\n\nRun the test suite now.`,
		timeoutMs: phase1Timeout,
	});
	piRuns++;
	console.log(`[runner] phase1 ok=${p1.ok} len=${p1.output?.length ?? 0}`);
	const phase1 = extractJson(p1.output ?? "") ?? { available: false, passed: 0, failed: 0, notes: (p1.output ?? "").slice(0, 400) || "test phase failed" };

	// 3. phase 2 — review model, with tools, over the working tree
	const diff = await sh("git log -1 --format=%H && git diff HEAD~1 2>/dev/null || true", repoDir);
	const phase2Timeout = Math.max(hardDeadline() - 60_000, 60_000);
	const ladder = job.models?.length ? job.models : [REVIEW_MODEL];
	let reviewJson: string | null = null;
	let reviewMarkdown: string | null = null;
	let usedModel = ladder[0]!;
	for (const model of ladder) {
		const p2 = await runPi({
			cwd: repoDir,
			model,
			tools: ["read", "grep", "find", "ls", "bash"],
			systemPrompt: `You are a senior code reviewer and security auditor reviewing the checked-out PR (HEAD commit). Review ONLY issues this PR introduces. Security findings matter most: injection, authn/authz, secrets, SSRF, path traversal, crypto misuse. Read files for context before claiming a bug; do NOT fix or edit anything.
Phase-1 test results are included — treat a failing test as strong evidence (high severity) and name the test in the finding.
Respond with ONLY JSON: {"summary": "2-4 sentences", "findings": [{"path": "repo/root/path", "line": <NEW-file line>, "severity": "high|medium|low", "category": "security|quality", "comment": "what's wrong + imperative fix"}]}`,
			userPrompt: `Test results from phase 1:\n${JSON.stringify(phase1)}\n\nPR: ${job.repo}#${job.prNumber}\n\nReview the working tree (PR is checked out at HEAD). Report findings with exact NEW-file line numbers.`,
			timeoutMs: phase2Timeout,
		});
		piRuns++;
		console.log(`[runner] phase2(${model}) ok=${p2.ok} len=${p2.output?.length ?? 0}`);
		if (p2.ok) {
			const parsed = extractJson(p2.output);
			// Only treat as JSON when it's a real review (summary present) — the
			// service's parseReviewJson requires it; prose with stray braces would
			// otherwise be sent as reviewJson and die server-side as 'no review'.
			if (parsed && typeof parsed === "object" && typeof (parsed as { summary?: unknown }).summary === "string" && (parsed as { summary: string }).summary.trim()) {
				reviewJson = p2.output;
				usedModel = model;
				break;
			}
		}
	}

	// 4. report back (machine auto-destroys after this process exits)
	await report({
		kind: "review",
		model: usedModel,
		requests: piRuns,
		reviewJson,
		reviewMarkdown: reviewJson ? null : reviewMarkdown,
		testReport: JSON.stringify(phase1),
		testsPassed: Number((phase1 as Record<string, unknown>).passed ?? 0),
		testsFailed: Number((phase1 as Record<string, unknown>).failed ?? 0),
	});
}

// ── audit mode (OpenSec-style PR audit) ─────────────────────────────
// 1. clone the PR head   2. scratch postgres + redis on loopback
// 3. agent-driven bring-up (migrations, seeds, SaaS mocks, start the app)
// 4. semgrep/osv-scanner candidates   5. diff-aware threat model (find)
// 6. prove loop: PoCs run against 127.0.0.1 ONLY   7. re-audit rechecks
// Non-loopback evidence URLs are redacted by the RUNNER, not by prompt-hope.
async function bringUpServices(repoDir: string): Promise<Record<string, string>> {
	const envExtra: Record<string, string> = {};
	const pgBin = (await sh("ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort | tail -1")).out.trim();
	if (pgBin) {
		const pgData = `${repoDir}/../pgdata`;
		const pgPort = 54329;
		const init = await sh(`"${pgBin}/initdb" -D ${pgData} -U runner --auth=trust && "${pgBin}/pg_ctl" -D ${pgData} -o \"-c listen_addresses=127.0.0.1 -p ${pgPort}\" -l ${repoDir}/../pg.log start && "${pgBin}/createdb" -h 127.0.0.1 -p ${pgPort} -U runner app`, repoDir);
		if (init.ok) {
			envExtra.DATABASE_URL = `postgres://runner@127.0.0.1:${pgPort}/app`;
			envExtra.PGPORT = String(pgPort);
			envExtra.PGHOST = "127.0.0.1";
			envExtra.PGUSER = "runner";
		}
	}
	const redis = await sh("redis-server --bind 127.0.0.1 --port 6390 --daemonize yes && redis-cli -p 6390 ping", repoDir);
	if (redis.ok) envExtra.REDIS_URL = "redis://127.0.0.1:6390";
	return envExtra;
}

type BringUp = { running: boolean; url: string; notes: string };

async function runAuditJob(): Promise<void> {
	const maxPoCs = Number(process.env.AUDIT_MAX_POCS ?? 3);
	const workdir = mkdtempSync(join(tmpdir(), "audit-"));
	const repoDir = `${workdir}/repo`;

	// 1. clone — PR head (pr scope) or the default branch (repo scope)
	let headSha = job.commitSha ?? "";
	const clone =
		job.scope === "repo"
			? await sh(
					`git ${GIT_AUTH} clone --quiet --branch ${job.baseBranch ?? "main"} https://github.com/${job.repo}.git ${repoDir}`,
			  )
				: await sh(
					`git ${GIT_AUTH} clone --quiet https://github.com/${job.repo}.git ${repoDir} &&
					 cd ${repoDir} && git ${GIT_AUTH} fetch --quiet origin pull/${job.prNumber}/head && git checkout --quiet --detach FETCH_HEAD`,
			  );
	if (!clone.ok) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);
	if (job.scope === "repo") headSha = (await sh("git rev-parse HEAD", repoDir)).out.trim();
	// deep audits bring the app up; static per-PR audits are cheap by design
	const deep = job.depth !== "static";

	// 2+3. deterministic services + agent-driven bring-up (deep audits only):
	// migrations, seeds, SaaS mocks, start the app — ≤3 attempts, disclosed.
	let running = false;
	let appUrl = "";
	let bringupNote = "static audit — no runtime, findings are unproven code analysis";
	if (deep) {
		const svcEnv = await bringUpServices(repoDir);
		const bringupTimeout = Math.max(hardDeadline() - 150_000, 60_000);
		const envLines = Object.entries(svcEnv).map(([k, v]) => `${k}=${v}`).join("\n");
		const bringup = await runPi({
			cwd: repoDir,
			model: TEST_MODEL,
			tools: ["read", "grep", "find", "ls", "bash", "edit"],
			systemPrompt: `You are a release engineer bringing a repository up INSIDE an ephemeral sandbox. Postgres and Redis may already be running on loopback (env below). Your job: make the application RUN and answer HTTP on 127.0.0.1.
Steps:
- Read .basalt/runtime.md first if it exists (it wins over your own detection). Otherwise inspect compose files, package.json scripts, Makefile, supabase/config.toml, .env.example.
- Apply database migrations (drizzle/prisma/supabase SQL) against the local DATABASE_URL. Seed the minimum data the app needs to boot.
- For external SaaS the app calls at boot (Stripe, auth, email): write a tiny mock server under /tmp/mocks implementing just those endpoints and point the app's env at it. Never call real external services — the sandbox has no meaningful network.
- Start the app bound to 127.0.0.1 (pick a port, e.g. 3000), verify with curl.
- At most 3 start attempts. If it still won't run, stop and report honestly.
Do NOT modify app source code (config/env/mocks are fine). Do NOT run git commands.
Respond with ONLY JSON: {"running": bool, "url": "http://127.0.0.1:PORT" or null, "notes": "what ran, what was stubbed or skipped, and why"}. No prose, no fences.`,
			userPrompt: `Pre-set environment:\n${envLines || "(none)"}\n\nBring this repo up now.`,
			timeoutMs: bringupTimeout,
		});
		piRuns++;
		const bringupParsed = (extractJson(bringup.output) as Partial<BringUp> | null) ?? null;
		running = bringupParsed?.running === true;
		appUrl = typeof bringupParsed?.url === "string" && bringupParsed.url.startsWith("http://127.0.0.1") ? bringupParsed.url : "";
		bringupNote = String(bringupParsed?.notes ?? bringup.output.slice(0, 400)).slice(0, 1200);
	}

	// 4. deterministic candidate scans (best effort, cheap — run in both depths)
	const semgrep = await sh("semgrep --json --quiet . 2>/dev/null | head -c 6000", repoDir);
	const osv = await sh("osv-scanner --json --lockfile-dir=. 2>/dev/null | head -c 4000", repoDir);
	const candidates = [semgrep.ok ? `semgrep: ${semgrep.out}` : "", osv.out ? `osv-scanner: ${osv.out}` : ""].filter(Boolean).join("\n\n");

	// ── Re-audit mode: re-run stored PoCs against this fresh bring-up ──
	if (job.recheck?.length) {
		const rechecks: Array<{ finding_key: string; status: "resolved" | "still_vulnerable"; note: string }> = [];
		for (const f of job.recheck) {
			if (hardDeadline() < 120_000) {
				rechecks.push({ finding_key: f.finding_key, status: "still_vulnerable", note: "not re-checked — audit ran out of time" });
				continue;
			}
			const r = await runPi({
				cwd: repoDir,
				model: TEST_MODEL,
				tools: ["read", "grep", "find", "ls", "bash"],
				systemPrompt:
					deep
						? `You are verifying whether a security finding still reproduces against the app running at ${appUrl || "(app not running — static check only)"}. Re-run the PoC below EXACTLY where possible. Loopback targets ONLY — never touch external hosts. Do not modify the repo. The fix may have changed line numbers; judge the BEHAVIOR, not the lines.\nRespond with ONLY JSON: {"status": "resolved" | "still_vulnerable", "note": "what you ran and what happened, 1-3 sentences"}. No prose, no fences.`
						: `You are statically verifying whether a security finding's vulnerable code path still exists in the current checkout (no app runtime available). Look at the files and flows named in the trace: if the flagged behavior is gone or guarded (input validated, sink removed, authorization added), it is resolved; if the same reachable path remains, still_vulnerable. Be honest — uncertain means still_vulnerable with a note.\nRespond with ONLY JSON: {"status": "resolved" | "still_vulnerable", "note": "what you checked, 1-3 sentences"}. No prose, no fences.`,
				userPrompt: `Finding: ${f.title} (${f.cwe})\n\nTrace:\n${f.trace_md}\n\nPoC to re-run:\n${f.poc_md}`,
				timeoutMs: Math.max(hardDeadline() - 90_000, 60_000),
			});
			piRuns++;
			const parsed = extractJson(r.output) as { status?: string; note?: string } | null;
			const status = parsed?.status === "resolved" ? "resolved" : "still_vulnerable";
			rechecks.push({ finding_key: f.finding_key, status, note: String(parsed?.note ?? r.output.slice(0, 300)).slice(0, 600) });
		}
		await report({ kind: "audit", commitSha: job.commitSha, rechecks, bringupNote, model: TEST_MODEL, requests: piRuns });
		return;
	}
	const ladder = job.models?.length ? job.models : [REVIEW_MODEL];
	// 5. find phase: diff-aware threat model with repo-wide context
	const diffStat = await sh(`git ${GIT_AUTH} fetch --quiet origin HEAD 2>/dev/null; git diff origin/HEAD...HEAD 2>/dev/null || git diff HEAD~1 2>/dev/null || true`, repoDir);
	const findTimeout = Math.max(hardDeadline() - 180_000, 60_000);
	const find = await runPi({
		cwd: repoDir,
		model: ladder[0] ?? REVIEW_MODEL,
		tools: ["read", "grep", "find", "ls", "bash"],
		systemPrompt: `You are a senior security researcher doing a diff-aware audit of a pull request (checked out at HEAD) with the whole repository as context. The app ${running ? `runs at ${appUrl} — you may read behavior but the PoC phase happens later` : "could not be brought up — static analysis only"}.
Method:
- Threat-model the CHANGED code: new/changed entrypoints, trust boundaries crossed, data flows from attacker-controlled input (source) through parsing to dangerous operations (sink), multi-file traces.
- ONLY report issues this PR INTRODUCES or materially worsens (introduced_by_pr: true). Count pre-existing issues in preexisting_count — do NOT enumerate them.
- For each finding give: stable finding_key ("<short-symbol-or-slug>"), title, severity (critical|high|medium|low), CWE (e.g. CWE-918), path + line (NEW-file line), trace_md (Source→Parse→Sink with file:line hops), evidence_md (attacker perspective: what they'd do, why it works), and suggestion_md ONLY when the fix is 1-5 replacement lines for that exact location (the suggestion content ONLY — the lines that should replace the flagged lines).
- Severity honesty: critical/high = exploitable auth/injection/SSRF/broken-access-control with attacker-visible impact. Style or hygiene issues are NOT findings.
- If the app is running you may curl 127.0.0.1 endpoints to confirm behavior. Never touch external hosts.
Respond with ONLY JSON: {"summary": "2-4 sentences", "preexisting_count": <int>, "findings": [...]}. No prose, no fences.`,
		userPrompt: `Diff under audit:\n${diffStat.out.slice(0, 120_000)}\n\nScanner candidates (unverified, may be noisy):\n${candidates || "(none)"}\n\nAudit now.`,
		timeoutMs: findTimeout,
	});
	piRuns++;
	type FindingsJson = { summary?: string; preexisting_count?: number; findings?: unknown[] };
	const findParsed = (extractJson(find.output) as FindingsJson | null) ?? {};

	const rawFindings = Array.isArray(findParsed.findings) ? findParsed.findings : [];
	const proven: Array<Record<string, unknown>> = [];
	for (const raw of rawFindings) {
		const r = raw as Record<string, unknown>;
		const sev = String(r.severity ?? "medium").toLowerCase();
		const provable = deep && (sev === "critical" || sev === "high") && running && !!appUrl;
		if (!provable) {
			proven.push({ ...r, proven: false });
			continue;
		}
		if (hardDeadline() < 120_000) {
			proven.push({ ...r, proven: false });
			continue;
		}
		const poc = await runPi({
			cwd: repoDir,
			model: ladder[0] ?? REVIEW_MODEL,
			tools: ["read", "grep", "find", "ls", "bash"],
			systemPrompt: `You are proving a security finding with a minimal PoC against the app running at ${appUrl} (loopback ONLY). You have at most ${maxPoCs} attempts: run the PoC, check the result, refine if needed.
Rules:
- Loopback targets only. NEVER touch external hosts, never exfiltrate anything, no destructive payloads (no rm, no DROP TABLE — use harmless proof like a read of another tenant's row or a 200 from an internal endpoint).
- Do NOT modify the repo; env/config tweaks to reach the vulnerable path are fine.
- proven=true ONLY when the observed response proves the impact (e.g. another account's data returned, internal host fetched).
Respond with ONLY JSON: {"proven": bool, "poc_md": "numbered reproduction with the actual commands you ran and the actual responses, trimmed to the essentials", "evidence_md": "why this proves impact", "suggestion_md": "replacement lines for the flagged location if unchanged from the finding, else omitted"}. No prose, no fences.`,
			userPrompt: `Finding: ${String(r.title ?? "")}\nSeverity: ${sev} · ${String(r.cwe ?? "")}\nTrace:\n${String(r.trace_md ?? "")}\n\nProposed PoC:\n${String(r.evidence_md ?? "")}`,
			timeoutMs: Math.max(hardDeadline() - 90_000, 60_000),
		});
		piRuns++;
		const pocParsed = (extractJson(poc.output) as { proven?: boolean; poc_md?: string; evidence_md?: string; suggestion_md?: string } | null) ?? null;
		proven.push({
			...r,
			proven: pocParsed?.proven === true,
			poc_md: String(pocParsed?.poc_md ?? "").slice(0, 6000),
			evidence_md: String(pocParsed?.evidence_md ?? r.evidence_md ?? "").slice(0, 6000),
			suggestion_md: typeof pocParsed?.suggestion_md === "string" && pocParsed.suggestion_md.trim() ? pocParsed.suggestion_md : typeof r.suggestion_md === "string" ? r.suggestion_md : null,
		});
	}

	const findings = proven.map((f) => ({
		finding_key: String(f.finding_key ?? f.title ?? ""),
		title: String(f.title ?? ""),
		severity: String(f.severity ?? "medium").toLowerCase(),
		cwe: String(f.cwe ?? ""),
		path: String(f.path ?? ""),
		line: Number(f.line ?? 0),
		trace_md: stripExternalHosts(String(f.trace_md ?? "")),
		poc_md: stripExternalHosts(String(f.poc_md ?? "")),
		evidence_md: stripExternalHosts(String(f.evidence_md ?? "")),
		suggestion_md: typeof f.suggestion_md === "string" ? stripExternalHosts(f.suggestion_md) : null,
		introduced_by_pr: f.introduced_by_pr !== false,
		proven: f.proven === true,
	}));

	await report({
		kind: "audit",
		commitSha: job.commitSha || headSha,
		summary: String(findParsed.summary ?? find.output.slice(0, 600)).slice(0, 2000),
		findings,
		preexistingCount: Number(findParsed.preexisting_count ?? 0),
		bringupNote,
		staticEvidence: !running,
		model: ladder[0] ?? REVIEW_MODEL,
		requests: piRuns,
	});
}

async function main(): Promise<void> {
	if (!job.jobId || !job.repo) throw new Error("JOB_JSON missing fields");
	if (job.kind === "fix") {
		await runFixJob();
		return;
	}
	if (job.kind === "finding_fix") {
		await runFindingFixJob();
		return;
	}
	if (job.kind === "audit") {
		await runAuditJob();
		return;
	}
	await runReviewJob();
}

main()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("[runner] fatal:", err);
		// report the failure so the service can ledger it
		if (job.jobId && job.callbackUrl) {
			report({
				kind: job.kind ?? "review",
				requests: piRuns,
				error: String(err).slice(0, 500),
			}).finally(() => process.exit(1));
		} else process.exit(1);
	});
