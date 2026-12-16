import { test, expect } from "@playwright/test";
import { SQL } from "bun";
import dotenv from "dotenv";
import { loginAdmin, ADMIN_EMAIL, PASSWORD } from "./helpers";
dotenv.config();
dotenv.config({ override: true, path: ".env.local" });

// Hours per quote part: Log Time attributes entries to a quote line item, the
// per-part burn summary updates, the entry shows its part, and the quote page
// shows logged hours per line. Covers BOTH log surfaces — the project page
// form and the dashboard quick-log form.
/** The login form is inert until hydration — loginAdmin waits for it. */
async function login(page: Parameters<typeof loginAdmin>[0]) {
	await loginAdmin(page);
}

const sql = new SQL(process.env.DATABASE_URL!, { max: 1 });
const STAMP = Date.now();
const PART_NAME = `Build the thing ${STAMP}`;
const OPTIONAL_PART_NAME = `Polish pass ${STAMP}`;
// Dev-mode vite compiles + hydrates this heavy admin page slowly, and the
// login/pick flows need retries — the default 30s test timeout is too tight.
test.setTimeout(120_000);
let companyId: string;
let projectId: string;
let quoteId: string;

test.beforeAll(async () => {
	const res = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ email: ADMIN_EMAIL, password: PASSWORD, email_confirm: true }),
	});
	const body = (await res.json()) as { msg?: string; error_code?: string };
	if (!res.ok && body.error_code !== "email_exists") {
		throw new Error(`admin seed failed: ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
	}
	// Admin role: app_metadata is service-role-writable only — the GoTrue admin
	// API cannot set it. AFTER the seed above, same stamp dev-setup.sh gives
	// the manual admin (ISS-181). auth.users lives in the AUTH database
	// (SUPABASE_URL's postgres db — API port + 1), NOT the app's DATABASE_URL,
	// which locally points at the app's madcactus db. In CI they coincide.
	const authUrl = new URL(process.env.SUPABASE_URL!);
	authUrl.port = String(Number(authUrl.port) + 1);
	const authDb = new SQL(`postgresql://postgres:postgres@${authUrl.host}/postgres`, { max: 1 });
	const granted = await authDb`update auth.users
		set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
		where email = ${ADMIN_EMAIL} returning email`;
	await authDb.close();
	if (granted.length !== 1) throw new Error(`admin role grant updated ${granted.length} rows — seed failed?`);
	[companyId] = (await sql`
		insert into companies (name) values (${"e2e parts co " + STAMP}) returning id`).map((r) => r.id);
	[projectId] = (await sql`
		insert into projects (name, company_id, engagement_type)
		values (${"e2e parts project " + STAMP}, ${companyId}, 'project') returning id`).map((r) => r.id);
	const [doc] = await sql`
		insert into docs (title, markdown, status, genre)
		values (${"e2e quote " + STAMP}, 'quote body', 'final', 'quote') returning id`;
	[quoteId] = (await sql`
		insert into quotes (company_id, project_id, body_doc_id, title, status)
		values (${companyId}, ${projectId}, ${doc.id}, ${"e2e quote " + STAMP}, 'accepted') returning id`).map((r) => r.id);
	await sql`
		insert into quote_line_items (quote_id, sort_order, "group", name, hours, unit_rate)
		values (${quoteId}, 1, 'required', ${PART_NAME}, 2, 150)`;
	await sql`
		insert into quote_line_items (quote_id, sort_order, "group", name, hours, unit_rate)
		values (${quoteId}, 2, 'optional', ${OPTIONAL_PART_NAME}, 3, 150)`;
});

test.afterAll(async () => {
	// Cascade deletes: project → quote/doc/entries.
	await sql`delete from projects where id = ${projectId}`;
	await sql`delete from companies where id = ${companyId}`;
	await sql.close();
});


async function selectPart(page: Page, name: string) {
	const partSelect = page.locator('select[name="quote_item_id"]');
	await expect(partSelect).toBeVisible();
	const optionValue = await partSelect.locator("option", { hasText: name }).getAttribute("value");
	await partSelect.selectOption(optionValue!);
}

test("project page: log time against a quote part updates the burn summary, entry list, and quote page", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await login(page);

	await page.goto(`/admin/projects/${projectId}`);

	// The Quote part select lists the quote's line items with quoted hours.
	const partSelect = page.locator('select[name="quote_item_id"]');
	// cold vite compiles the heavy project route on first load — 20s for the first assertions
	await expect(partSelect).toBeVisible({ timeout: 20_000 });
	await expect(partSelect.locator("option", { hasText: PART_NAME })).toHaveText(/quoted 2h/, { timeout: 20_000 });

	// Burn summary starts at 0h logged for both parts.
	const burn = page.locator("div", { hasText: "Hours per quote part" }).locator("visible=true").first();
	await expect(burn).toContainText(PART_NAME);
	await expect(burn).toContainText("0h / 2h");

	// Log 0.25h against the part.
	await selectPart(page, PART_NAME);
	const form = page.locator('form:has(textarea[name="description"])');
	await form.locator('input[name="hours"]').fill("0.25");
	await form.locator('textarea[name="description"]').fill(`e2e part log ${STAMP}`);
	await page.click('button:has-text("Log Entry")');

	// Entry list shows the attributed part; burn summary ticks up.
	await expect(page.getByText(`e2e part log ${STAMP}`).first()).toBeVisible({ timeout: 15000 });
	await expect(page.getByText(`· ${PART_NAME}`).first()).toBeVisible();
	await expect(burn).toContainText("0.25h / 2h");

	// Quote page: the line shows its logged hours.
	await page.goto(`/admin/quotes/${quoteId}`);
	await expect(page.getByText("0.25h logged").first()).toBeVisible();

	expect(errors, "no client exceptions").toEqual([]);
});

test("dashboard: picking a project reveals deliverable + quote part and attributes the entry", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await login(page);
	await page.goto("/admin");
	// First dashboard hit after a cold dev-server start compiles the whole module
	// graph and hydration lags — warm it with a reload before interacting.
	await page.waitForLoadState("networkidle");
	await page.reload();
	await page.waitForLoadState("networkidle");
	// Choose the seeded project in the quick-log Project select (Kobalte listbox).
	const projectPicker = page.locator('form:has(textarea[name="description"])').locator('button[aria-haspopup="listbox"]').first();
	// The dashboard hydrates late: an early click never opens the listbox, and a
	// click mid-open can dismiss without selecting. The picker label is the
	// source of truth — retry the whole pick until it shows the project.
	const option = page.locator('[role="option"]', { hasText: `e2e parts project ${STAMP}` });
	let picked = false;
	for (let i = 0; i < 6 && !picked; i++) {
		await projectPicker.click();
		try {
			await option.waitFor({ state: "visible", timeout: 2000 });
			await option.click();
			await expect(projectPicker).toContainText(`e2e parts project ${STAMP}`, { timeout: 2000 });
			picked = true;
		} catch {
			await page.keyboard.press("Escape");
			await page.waitForTimeout(1000);
		}
	}
	if (!picked) throw new Error("project listbox never hydrated");

	// Deliverable + Quote part selects appear for the chosen project.
	const deliverableSelect = page.locator('select[name="deliverable_id"]');
	await expect(deliverableSelect).toBeVisible({ timeout: 10000 });
	const partSelect = page.locator('select[name="quote_item_id"]');
	await expect(partSelect.locator("option", { hasText: PART_NAME })).toHaveCount(1);

	// Burn summary for the selected project, with quoted hours.
	const burn = page.locator("div", { hasText: "Hours per quote part" }).locator("visible=true").first();
	await expect(burn).toContainText(PART_NAME);
	await expect(burn).toContainText("/ 2h");

	// Flap check: the live-edit poll revalidate()s ALL queries every 3s on any
	// change event — with a tracked query read the selects flapped
	// loading/disabled every cycle and killed open popups. Fire change events
	// and cross at least one poll cycle: the selects must stay enabled.
	await sql`insert into change_events ("table", op, row_id) values ('projects', 'update', ${projectId})`;
	await page.waitForTimeout(4500);
	await sql`insert into change_events ("table", op, row_id) values ('projects', 'update', ${projectId})`;
	await page.waitForTimeout(4500);
	await expect(partSelect).toBeEnabled();
	await expect(partSelect.locator("option", { hasText: PART_NAME })).toHaveCount(1);
	await expect(deliverableSelect).toBeEnabled();
	await page.screenshot({ path: `test-results/dashboard-flap-check-${STAMP}.png`, fullPage: false });

	// Log 0.25h against the optional part on the dashboard.
	await selectPart(page, OPTIONAL_PART_NAME);
	const form = page.locator('form:has(textarea[name="description"])');
	await form.locator('input[name="hours"]').fill("0.25");
	await form.locator('textarea[name="description"]').fill(`e2e dashboard part log ${STAMP}`);
	await page.click('button:has-text("Log Entry")');

	// The action redirects to /admin, remounting the dashboard — the entry lands.
	await expect(page.getByText(`e2e dashboard part log ${STAMP}`).first()).toBeVisible({ timeout: 15000 });

	// Attribution verified on the project page: burn shows the optional part ticking up.
	await page.goto(`/admin/projects/${projectId}`);
	const projectBurn = page.locator("div", { hasText: "Hours per quote part" }).locator("visible=true").first();
	await expect(projectBurn).toContainText("0.25h / 3h");

	expect(errors, "no client exceptions").toEqual([]);
});
