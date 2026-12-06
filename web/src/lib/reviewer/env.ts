// Environment + tuning knobs for the reviewer lanes (ported from
// BasaltandCompany/reviewer src/env.ts — trimmed: basalt web provides auth,
// sessions, and DB; only the reviewer-specific knobs remain).
const req = (name: string): string => {
	const v = process.env[name];
	if (!v) throw new Error(`Missing env ${name}`);
	return v;
};
const num = (name: string, d: number): number => {
	const v = process.env[name];
	return v ? Number(v) : d;
};

export function loadEnv() {
	return {
		githubAppId: req("REVIEWER_GITHUB_APP_ID"),
		githubPrivateKey: (process.env.REVIEWER_GITHUB_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n"),
		webhookSecret: req("REVIEWER_WEBHOOK_SECRET"),
		opencodeApiKey: req("OPENCODE_API_KEY"),
		reviewModel: process.env.REVIEW_MODEL ?? "glm-5.3-flash",
		testModel: process.env.TEST_MODEL ?? "glm-5.3-flash",
		fallbackModels: (process.env.FALLBACK_MODELS ?? "claude-haiku-5.5,gpt-6-luna,beam-free")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean),
		installMonthlyReviews: num("INSTALLATION_MONTHLY_REVIEWS", 200),
		installMonthlyDeep: num("INSTALLATION_MONTHLY_DEEP", 10),
		installMonthlyFixes: num("INSTALLATION_MONTHLY_FIXES", 20),
		stewardMaxAttemptsPerDay: num("STEWARD_MAX_ATTEMPTS_PER_DAY", 3),
		checkLogMaxChars: num("CHECK_LOG_MAX_CHARS", 8000),
		// login the reviewer bot listens for in PR comments (no [bot] suffix)
		botLogin: process.env.REVIEWER_BOT_LOGIN ?? "basalt-company-pr-reviewer",
		// OpenCode Go daily reset (UTC "HH:MM") — powers the out-of-limits countdown comment; unset = generic wording
		limitResetUtc: process.env.REVIEWER_LIMIT_RESET_UTC || undefined,
		globalMonthlyRequests: num("GLOBAL_MONTHLY_REQUESTS", 15000),
		diffMaxChars: num("DIFF_MAX_CHARS", 300_000),
		// Deep lane + fix requests: Fly Machines API spawns the sandbox.
		// Empty token disables both.
		flyApiToken: process.env.FLY_API_TOKEN ?? "",
		flySandboxApp: process.env.FLY_SANDBOX_APP ?? "basalt-reviewer-sandbox",
		sandboxImage: process.env.SANDBOX_IMAGE ?? "registry.fly.io/basalt-reviewer-sandbox:latest",
		sandboxTimeoutMs: num("SANDBOX_TIMEOUT_MS", 15 * 60 * 1000),
		// Audit lane (OpenSec-style PR audits): bigger machine, longer clock.
		auditTimeoutMs: num("AUDIT_TIMEOUT_MS", 25 * 60 * 1000),
		auditMaxPoCs: num("AUDIT_MAX_POCS", 3),
		installMonthlyPrAudits: num("INSTALLATION_MONTHLY_PR_AUDITS", 30),
		installMonthlyFixRequests: num("INSTALLATION_MONTHLY_FIX_REQUESTS", 10),
		// Weekly deep audits (bring-up + PoC proving on the default branch):
		// opt-in per installation, capped monthly, gated to one per 7 days.
		installMonthlyAudits: num("INSTALLATION_MONTHLY_AUDITS", 4),
		// Where GitHub webhook payloads and the sandbox callback reach us.
		publicUrl: process.env.PUBLIC_URL ?? "http://localhost:3000",
	};
}
export type ReviewerEnv = ReturnType<typeof loadEnv>;
