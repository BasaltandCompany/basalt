import type { APIEvent } from "filesystem-routing/api";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import { deliverables, issues } from "~/db/schema";
import { isAdminApiKey, json } from "~/lib/admin-api";
import { UUID_RE } from "~/lib/uuid";

// The Pi extension pings this when an agent starts a run against a branch-matched
// deliverable or issue. Only moves pre-work states forward — in_progress and
// beyond are never regressed (PR open/merge automation owns those transitions).
export const POST = async (event: APIEvent) => {
	if (!(await isAdminApiKey(event.request))) return json({ error: "Unauthorized" }, 401);
	let body: unknown;
	try { body = await event.request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
	const { kind, id } = (body ?? {}) as { kind?: unknown; id?: unknown };
	if ((kind !== "issue" && kind !== "deliverable") || typeof id !== "string" || !UUID_RE.test(id)) return json({ error: "Invalid target" }, 400);
	// 404 when the row is gone (misconfigured branch key), moved: 0 when it exists
	// but is already past the pre-work states — the extension can tell them apart.
	const exists = kind === "issue"
		? await db.select({ id: issues.id }).from(issues).where(eq(issues.id, id)).limit(1)
		: await db.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, id)).limit(1);
	if (!exists.length) return json({ error: "Target not found" }, 404);
	const moved = kind === "issue"
		? await db.update(issues).set({ status: "in_progress" })
			.where(and(eq(issues.id, id), inArray(issues.status, ["backlog", "todo"])))
			.returning({ id: issues.id })
		: await db.update(deliverables).set({ status: "in_progress" })
			.where(and(eq(deliverables.id, id), eq(deliverables.status, "planned")))
			.returning({ id: deliverables.id });
	return json({ ok: true, moved: moved.length });
};
