import { test, expect } from "@playwright/test";
import { SQL } from "bun";
import dotenv from "dotenv";
import { ADMIN_EMAIL, PASSWORD, loginAdmin } from "./helpers";

dotenv.config();
dotenv.config({ override: true, path: ".env.local" });

// getDeliverableAgentTotalsQuery passed the raw short-id URL param into the
// uuid column deliverables.project_id → Postgres 22P02 → the page's server
// function 500'd. Pins the resolveId fix.

// Rows this spec seeded, deleted in afterAll so repeat runs stay clean
// (entity_links and short_ids have no FK to the project row — explicit deletes).
let seeded: { projectId: string; deliverableId: string; shortId: string; runId: string } | null = null;

test.afterAll(async () => {
	if (!seeded) return;
	const sql = new SQL(process.env.DATABASE_URL!, { max: 1 });
	try {
		await sql`delete from entity_links where from_kind = 'agent-run' and from_id = ${seeded.runId}`;
		await sql`delete from agent_runs where id = ${seeded.runId}`;
		await sql`delete from short_ids where kind = 'project' and entity_id = ${seeded.projectId}`;
		await sql`delete from deliverables where id = ${seeded.deliverableId}`;
		await sql`delete from projects where id = ${seeded.projectId}`;
	} finally {
		await sql.close();
	}
});

test.beforeAll(async () => {
	// Seed the admin user + role if missing (same as admin-logtime.spec.ts —
	// idempotent, so both specs can own it).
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
	// Admin role: app_metadata is service-role-writable only — GoTrue admin API
	// can't set it. auth.users lives in the AUTH database (SUPABASE_URL port + 1;
	// AUTH_DATABASE_URL overrides the supabase-local default in other environments).
	const authUrl = new URL(process.env.SUPABASE_URL!);
	authUrl.port = String(Number(authUrl.port) + 1);
	// Default-credential fallback is only safe against the local stack — refuse
	// to silently target a remote auth DB with postgres:postgres.
	const isLocalAuth = ["localhost", "127.0.0.1", "::1"].includes(authUrl.hostname);
	if (!process.env.AUTH_DATABASE_URL && !isLocalAuth) {
		throw new Error(`AUTH_DATABASE_URL required when SUPABASE_URL is not localhost (got ${authUrl.hostname})`);
	}
	const grant = new SQL(process.env.AUTH_DATABASE_URL ?? `postgresql://postgres:postgres@${authUrl.host}/postgres`, { max: 1 });
	const granted = await grant`update auth.users
		set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
		where email = ${ADMIN_EMAIL} returning email`;
	if (granted.length !== 1) throw new Error(`admin role grant updated ${granted.length} rows — seed failed?`);
	await grant.close();
});

test("project page opens by short id without 500", async ({ page }) => {
	const sql = new SQL(process.env.DATABASE_URL!, { max: 1 });
	// Seed: project + short id + a deliverable with one confirmed agent run,
	// linked via entity_links — exactly what getDeliverableAgentTotalsQuery joins.
	const [project] = await sql`
		insert into projects (name, company_id)
		select 'e2e short-id project ' || floor(random() * 1e6)::text, c.id
		from companies c limit 1
		returning id`;
	if (!project) throw new Error("need at least one company to seed against");
	// 12 chars like lib/short-id.ts SHORT_ID_LEN; UUID hex — no collisions short of 2.8e14.
	const shortId = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
	await sql`insert into short_ids (short_id, kind, entity_id)
		values (${shortId}, 'project', ${project.id})`;
	const [{ id: deliverableId }] = await sql`
		insert into deliverables (project_id, title) values (${project.id}, 'e2e DEL') returning id`;
	const usage = JSON.stringify([{ provider: "zai", model: "glm-test", input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, apiCostUsd: 0.25 }]);
	const [run] = await sql`
		insert into agent_runs (session_id, run_id, started_at, ended_at, elapsed_ms, title, usage, status)
		values (gen_random_uuid()::text, gen_random_uuid()::text, now() - interval '5 minutes', now(), 300000, 'e2e agent run', ${usage}::jsonb, 'confirmed')
		returning id`;
	await sql`insert into entity_links (from_kind, from_id, to_kind, to_id, link_type, created_by)
		values ('agent-run', ${run.id}, 'deliverable', ${deliverableId}, 'attribution', 'human')`;
	await sql.close();
	seeded = { projectId: project.id, deliverableId, shortId, runId: run.id };

	const errors: string[] = [];
	page.on("response", (r) => {
		if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`);
	});

	await loginAdmin(page);
	await page.goto(`/admin/projects/${shortId}`);

	await expect(page.locator("h1", { hasText: "e2e short-id project" })).toBeVisible({ timeout: 10_000 });
	// The totals span renders only when getDeliverableAgentTotalsQuery succeeds —
	// the behavior check that fails while the query still throws.
	await expect(page.locator("span", { hasText: "min agent · 150 tokens · $0.25 API-equiv" })).toBeVisible({ timeout: 10_000 });
	expect(errors, "no 5xx from server functions").toEqual([]);
});
