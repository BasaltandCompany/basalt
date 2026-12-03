import { test, expect } from "@playwright/test";
import postgres from "postgres";
import dotenv from "dotenv";

dotenv.config();
dotenv.config({ override: true, path: ".env.local" });

// Hours per quote part: Log Time attributes entries to a quote line item, the
// per-part burn summary updates, the entry shows its part, and the quote page
// shows logged hours per line. Pins the "logging hours per deliverable part" feature.
const ADMIN_EMAIL = "e2e-admin@basalt.test";
const PASSWORD = "e2e-cactus-2026!";

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const STAMP = Date.now();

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
});

test.afterAll(async () => {
	await sql.end();
});

test("log time against a quote part updates the burn summary, entry list, and quote page", async ({ page }) => {
	// Fresh company → project → quote with two parts, self-contained per run.
	const [company] = await sql`
		insert into companies (name) values (${"e2e parts co " + STAMP}) returning id`;
	const [project] = await sql`
		insert into projects (name, company_id, engagement_type)
		values (${"e2e parts project " + STAMP}, ${company.id}, 'project') returning id`;
	const [doc] = await sql`
		insert into docs (title, markdown, status, genre)
		values (${"e2e quote " + STAMP}, 'quote body', 'final', 'quote') returning id`;
	const [quote] = await sql`
		insert into quotes (company_id, project_id, body_doc_id, title, status)
		values (${company.id}, ${project.id}, ${doc.id}, ${"e2e quote " + STAMP}, 'accepted') returning id`;
	const [partA] = await sql`
		insert into quote_line_items (quote_id, sort_order, "group", name, hours, unit_rate)
		values (${quote.id}, 1, 'required', ${"Build the thing " + STAMP}, 2, 150) returning id`;
	await sql`
		insert into quote_line_items (quote_id, sort_order, "group", name, hours, unit_rate)
		values (${quote.id}, 2, 'optional', ${"Polish pass " + STAMP}, 3, 150)`;

	const partName = `Build the thing ${STAMP}`;
	try {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(String(e)));

		await page.goto("/admin/login");
		// The login form is inert until hydration — retry the submit until the
		// server action actually lands us in /admin.
		for (let i = 0; i < 5; i++) {
			await page.fill('input[name="email"]', ADMIN_EMAIL);
			await page.fill('input[name="password"]', PASSWORD);
			await Promise.all([
				page.waitForURL("**/admin", { timeout: 4000 }).catch(() => {}),
				page.click('button[type="submit"]'),
			]);
			if (page.url().endsWith("/admin")) break;
			await page.waitForTimeout(1000);
		}
		await page.goto(`/admin/projects/${project.id}`);

		// The Quote part select lists the quote's line items with quoted hours.
		const partSelect = page.locator('select[name="quote_item_id"]');
		await expect(partSelect).toBeVisible();
		await expect(partSelect.locator("option", { hasText: partName })).toHaveText(new RegExp(`quoted 2h`));

		// Burn summary starts at 0h logged for both parts.
		const burn = page.locator("div", { hasText: "Hours per quote part" }).locator("visible=true").first();
		await expect(burn).toContainText(partName);
		await expect(burn).toContainText("0h / 2h");

		// Log 0.25h against the part.
		const optionValue = await partSelect.locator("option", { hasText: partName }).getAttribute("value");
		await partSelect.selectOption(optionValue!);
		const form = page.locator('form:has(textarea[name="description"])');
		await form.locator('input[name="hours"]').fill("0.25");
		await form.locator('textarea[name="description"]').fill(`e2e part log ${STAMP}`);
		await page.click('button:has-text("Log Entry")');

		// Entry list shows the attributed part; burn summary ticks up to 13%.
		await expect(page.getByText(`e2e part log ${STAMP}`).first()).toBeVisible({ timeout: 15000 });
		await expect(page.getByText(`· ${partName}`).first()).toBeVisible();
		await expect(burn).toContainText("0.25h / 2h");

		// Quote page: the line shows its logged hours.
		await page.goto(`/admin/quotes/${quote.id}`);
		await expect(page.getByText("0.25h logged").first()).toBeVisible();

		expect(errors, "no client exceptions").toEqual([]);
	} finally {
		// Cascade deletes: project → quote/doc/entries.
		await sql`delete from projects where id = ${project.id}`;
		await sql`delete from companies where id = ${company.id}`;
	}
});
