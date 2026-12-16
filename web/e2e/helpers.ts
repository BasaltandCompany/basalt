import type { Page } from "@playwright/test";
import dotenv from "dotenv";

dotenv.config();
dotenv.config({ override: true, path: ".env.local" });

export const ADMIN_EMAIL = "e2e-admin@basalt.test";
export const PASSWORD = "e2e-cactus-2026!";

/**
 * Admin login that respects dev-mode hydration: vite compiles the page on
 * first hit, and a click before hydration attaches degenerates into a native
 * GET submit (credentials land in the URL, no session cookie). networkidle
 * before the click is the only ready signal SolidStart gives us here.
 */
export async function loginAdmin(page: Page, target = "**/admin"): Promise<void> {
	await page.goto("/admin/login");
	await page.waitForLoadState("networkidle");
	await page.fill('input[name="email"]', ADMIN_EMAIL);
	await page.fill('input[name="password"]', PASSWORD);
	await Promise.all([
		page.waitForURL(target, { timeout: 20_000 }),
		page.click('button[type="submit"]'),
	]);
}
