import { defineConfig } from "@playwright/test";

// 127.0.0.1, not localhost: localhost can resolve to ::1, where a DIFFERENT
// worktree's dev server may be listening (IPv4/IPv6 split-brain on one port).
// E2E_PORT lets a worktree pin its own port: E2E_PORT=3012 bunx playwright test.
const port = process.env.E2E_PORT ?? "3011";
const base = `http://127.0.0.1:${port}`;

export default defineConfig({
	testDir: "./e2e",
	globalSetup: "./e2e/global-setup.ts",
	fullyParallel: false,
	workers: 1,
	use: {
		baseURL: base,
	},
	webServer: {
		// E2E=1: the app's boot scheduler runs digest/automation jobs that
		// deadlock fresh-seeded login flows and write behind the fixtures
		command: `E2E=1 bun run dev -- --port ${port} --strictPort --host 127.0.0.1`,
		url: base,
		reuseExistingServer: true,
		timeout: 60_000,
	},
});
