// The brain: pi run headless (CLI print mode) with the model ladder.
// Every pi process reads our minimal agent config (PI_CODING_AGENT_DIR →
// models.json registering the OpenCode Zen provider with $OPENCODE_API_KEY),
// so no credential ever lives in argv or a mounted home dir.
import { spawn } from "node:child_process";

export type PiRun = {
	ok: boolean;
	output: string; // final assistant text (may be partial on length-cut)
	requests: number; // pi invocations made
	model: string;
};

export type PiOptions = {
	cwd: string;
	systemPrompt: string;
	userPrompt: string;
	model: string;
	tools?: string[]; // undefined → no tools (fast lane)
	timeoutMs?: number;
	piDirEnv?: string; // PI_CODING_AGENT_DIR
};

function args(opts: PiOptions): string[] {
	const a = ["--print", "--no-session", "--provider", "opencode-go", "--model", opts.model, "--system-prompt", opts.systemPrompt];
	a.push(...(opts.tools?.length ? ["--tools", opts.tools.join(",")] : ["-nt"]));
	return a;
}

/** One pi invocation. Piped stdin prepends to the first prompt, so the
 *  (possibly 300 KB) user prompt goes over stdin, never argv. */
export function runPi(opts: PiOptions): Promise<PiRun> {
	const timeoutMs = opts.timeoutMs ?? 120_000;
	return new Promise((resolve) => {
		const child = spawn("pi", args(opts), {
			cwd: opts.cwd,
			env: {
				...process.env,
				PI_CODING_AGENT_DIR: opts.piDirEnv ?? process.env.PI_CODING_AGENT_DIR ?? "",
				NO_COLOR: "1",
			},
			stdio: ["pipe", "pipe", "pipe"],
		});
		let out = "";
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		child.stdout.on("data", (d: Buffer) => {
			out += d.toString();
			if (out.length > 2_000_000) child.kill("SIGKILL"); // runaway guard
		});
		child.stderr.on("data", () => {}); // diagnostics — ignore, exit code decides
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ ok: code === 0 && !timedOut, output: out, requests: 1, model: opts.model });
		});
		child.stdin.write(opts.userPrompt);
		child.stdin.end();
	});
}

export type LadderResult =
	| { ok: true; run: PiRun; jsonParsed: boolean }
	| { ok: false; attempts: number; lastOutput: string };

/** Walk the model ladder: up to 2 attempts per model, move on when pi fails
 *  or the output won't parse as review JSON. `parse` is injected so tests
 *  and the sandbox runner share this logic. */
export async function runWithLadder(
	models: string[],
	opts: (model: string) => PiOptions,
	parse: (text: string) => unknown | null,
): Promise<LadderResult> {
	let attempts = 0;
	let last = "";
	for (const model of models) {
		for (let attempt = 0; attempt < 2; attempt++) {
			attempts++;
			const run = await runPi(opts(model));
			last = run.output;
			if (run.ok && parse(run.output) !== null) return { ok: true, run, jsonParsed: true };
			// a clean run whose output isn't JSON: try the second attempt only
			// if this one failed outright (exit code), otherwise move to next model
			if (run.ok) break;
		}
	}
	return { ok: false, attempts, lastOutput: last };
}
