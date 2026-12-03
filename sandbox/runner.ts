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

type Job = {
	jobId: string;
	kind?: "review" | "fix" | "finding_fix";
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
	console.log(`[runner] callback status ${res.status}`);
}

// ── finding_fix mode (one-click fix PRs from the basalt dashboard) ────
async function runFindingFixJob(): Promise<void> {
	if (!job.baseRef || !job.branchName) throw new Error("finding_fix job missing baseRef/branchName");
	const ladder = job.models?.length ? job.models : [REVIEW_MODEL];
	const workdir = mkdtempSync(join(tmpdir(), "fixpr-"));
	const repoDir = `${workdir}/repo`;

	const clone = await sh(
		`git clone --quiet --branch ${job.baseRef} https://x-access-token:${process.env.GITHUB_TOKEN}@github.com/${job.repo}.git ${repoDir}`,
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

	const push = await sh(`git push --quiet -u origin ${job.branchName}`, repoDir);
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
		`git clone --quiet https://x-access-token:${process.env.GITHUB_TOKEN}@github.com/${job.repo}.git ${repoDir} &&
		 cd ${repoDir} && git fetch --quiet origin pull/${job.prNumber}/head && git checkout --quiet -B steward-work FETCH_HEAD`,
	);
	if (!clone.ok) throw new Error(`clone failed: ${clone.out.slice(0, 300)}`);

	// Runner-owned merge of base (the agent resolves the conflict markers).
	if (job.conflict && job.baseRef) {
		await sh(`git fetch --quiet origin ${job.baseRef} && git merge --no-commit --no-ff origin/${job.baseRef} || true`, repoDir);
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

	const push = await sh(`git push --quiet origin HEAD:refs/heads/${job.headRef}`, repoDir);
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
		`git clone --quiet https://x-access-token:${process.env.GITHUB_TOKEN}@github.com/${job.repo}.git ${workdir}/repo &&
		 cd ${workdir}/repo && git fetch --quiet origin pull/${job.prNumber}/head && git checkout --quiet --detach FETCH_HEAD`,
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
	const phase1 = extractJson(p1.output) ?? { available: false, passed: 0, failed: 0, notes: p1.output.slice(0, 400) || "test phase failed" };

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
		if (p2.ok) {
			const parsed = extractJson(p2.output);
			if (parsed) {
				reviewJson = p2.output;
				usedModel = model;
				break;
			}
			if (!reviewMarkdown) reviewMarkdown = p2.output;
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
