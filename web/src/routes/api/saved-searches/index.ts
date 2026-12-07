// Saved searches API — session (UI) or mc_ key (scripts/agents) guarded.
//   GET  /api/saved-searches                    → { searches } (seeds on first call)
//   POST /api/saved-searches {action: ...}      → run now | update | toggle
// The three seeded searches mirror Collin's Sales Navigator saved searches;
// runs land person cards on the outreach board (see lib/saved-searches.ts).
import type { APIEvent } from "filesystem-routing/api";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { savedSearches } from "~/db/schema";
import { funnelAuthed } from "~/lib/funnel-auth";
import { claimSavedSearch, ensureSavedSearches, runAndRecord } from "~/lib/saved-searches";
import { UUID_RE } from "~/lib/uuid";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const GET = async (event: APIEvent) => {
	if (!(await funnelAuthed(event.request))) return json({ error: "Unauthorized" }, 401);
	await ensureSavedSearches();
	const searches = await db.select().from(savedSearches).orderBy(savedSearches.name);
	return json({ searches });
};

export const POST = async (event: APIEvent) => {
	if (!(await funnelAuthed(event.request))) return json({ error: "Unauthorized" }, 401);
	const body = (await event.request.json().catch(() => null)) as {
		action?: string;
		id?: string;
		enabled?: boolean;
		intervalDays?: number;
		maxPages?: number;
		nextPage?: number;
		filters?: unknown;
	} | null;
	if (!body?.action || !body.id || !UUID_RE.test(body.id)) return json({ error: "action and id are required" }, 400);
	const [search] = await db.select().from(savedSearches).where(eq(savedSearches.id, body.id)).limit(1);
	if (!search) return json({ error: "saved search not found" }, 404);

	if (body.action === "run") {
		// claim first — Run-now and the scheduler share one atomic gate, so a
		// paid search never runs twice
		const claimed = await claimSavedSearch(search.id);
		if (!claimed) return json({ error: "already running — try again in a moment" }, 409);
		const run = await runAndRecord(claimed);
		return json({ run, search: (await db.select().from(savedSearches).where(eq(savedSearches.id, search.id)))[0] });
	}
	if (body.action === "update") {
		const patch: Record<string, unknown> = {};
		if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
		if (typeof body.intervalDays === "number" && body.intervalDays >= 1) patch.intervalDays = Math.round(body.intervalDays);
		if (typeof body.maxPages === "number" && body.maxPages >= 1) patch.maxPages = Math.min(50, Math.round(body.maxPages));
		if (typeof body.nextPage === "number" && body.nextPage >= 1) patch.nextPage = Math.round(body.nextPage);
		if (body.filters !== undefined) {
			if (typeof body.filters !== "object" || body.filters === null || Array.isArray(body.filters)) {
				return json({ error: "filters must be a JSON object (the /search-person payload)" }, 400);
			}
			patch.filters = body.filters;
		}
		if (Object.keys(patch).length === 0) return json({ error: "nothing to update" }, 400);
		const [updated] = await db.update(savedSearches).set(patch).where(eq(savedSearches.id, search.id)).returning();
		return json({ search: updated });
	}
	return json({ error: "action must be 'run' or 'update'" }, 400);
};
