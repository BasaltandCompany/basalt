// Live client feed — GET /api/portal/changes?since=<id> → { events: [{id, table, op}], last }.
// Portal-scoped twin of /api/changes: guarded by the portal session (not the
// admin session) and filtered to client-visible tables. Events carry no row
// data — the client only uses them as a revalidate signal, and every re-run
// query re-checks membership, so a global signal leaks nothing.
import type { APIEvent } from "filesystem-routing/api";
import { and, asc, gt, inArray } from "drizzle-orm";
import { db } from "~/db";
import { changeEvents } from "~/db/schema";
import { getClient } from "~/lib/client-session";

const CAP = 500; // one poll is a revalidate signal, not a feed — cap the payload

const CLIENT_VISIBLE_TABLES = [
	"projects",
	"deliverables",
	"deliverable_updates",
	"project_updates",
	"quotes",
	"quote_line_items",
	"invoices",
	"documents",
];

export const GET = async (event: APIEvent) => {
	if ((await getClient()) === null) {
		return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
	}
	const since = Number(new URL(event.request.url).searchParams.get("since"));
	const events = Number.isFinite(since)
		? await db
				.select({ id: changeEvents.id, table: changeEvents.table, op: changeEvents.op })
				.from(changeEvents)
				.where(and(gt(changeEvents.id, since), inArray(changeEvents.table, CLIENT_VISIBLE_TABLES)))
				.orderBy(asc(changeEvents.id))
				.limit(CAP)
		: [];
	const last = events.length > 0 ? events[events.length - 1].id : Number.isFinite(since) ? since : 0;
	return new Response(JSON.stringify({ events, last }), { headers: { "Content-Type": "application/json" } });
};
