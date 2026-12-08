// Sequence templates API — session (UI) or mc_ key guarded.
//   GET  /api/sequence-templates          → all templates
//   POST /api/sequence-templates          → update one ({id, steps?, name?, description?})
// Steps carry the real copy (body: email text, call script, LI message) — the
// Today queue renders it on due cards, so keeping these current IS keeping the
// sequences up to date.
import type { APIEvent } from "filesystem-routing/api";
import { asc, eq } from "drizzle-orm";
import { db } from "~/db";
import { sequenceTemplates, TOUCH_CHANNELS, type SequenceTouch } from "~/db/schema";
import { funnelAuthed } from "~/lib/funnel-auth";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Shape-guard one step: channel from the vocabulary, non-negative offsets,
 *  strings capped. Returns an error string or null. */
function validateStep(s: unknown): string | null {
	if (typeof s !== "object" || s === null) return "each step must be an object";
	const step = s as Record<string, unknown>;
	if (typeof step.channel !== "string" || !(TOUCH_CHANNELS as readonly string[]).includes(step.channel)) {
		return `step channel must be one of: ${TOUCH_CHANNELS.join(", ")}`;
	}
	const off = step.dayOffset;
	if (typeof off !== "number" || !Number.isFinite(off) || off < 0 || off > 365) return "dayOffset must be 0-365";
	for (const k of ["subject", "note", "body"] as const) {
		if (step[k] !== undefined && step[k] !== null && typeof step[k] !== "string") return `${k} must be a string`;
	}
	return null;
}

export const GET = async (event: APIEvent) => {
	if (!(await funnelAuthed(event.request))) return json({ error: "Unauthorized" }, 401);
	const templates = await db.select().from(sequenceTemplates).orderBy(asc(sequenceTemplates.name));
	return json({ templates });
};

export const POST = async (event: APIEvent) => {
	if (!(await funnelAuthed(event.request))) return json({ error: "Unauthorized" }, 401);
	const body = (await event.request.json().catch(() => null)) as {
		id?: string;
		name?: string;
		description?: string;
		steps?: unknown;
	} | null;
	if (!body?.id) return json({ error: "id is required" }, 400);
	const [existing] = await db.select().from(sequenceTemplates).where(eq(sequenceTemplates.id, body.id)).limit(1);
	if (!existing) return json({ error: "template not found" }, 404);

	const patch: Record<string, unknown> = {};
	if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim();
	if (typeof body.description === "string") patch.description = body.description || null;
	if (body.steps !== undefined) {
		if (!Array.isArray(body.steps) || body.steps.length === 0) return json({ error: "steps must be a non-empty array" }, 400);
		for (const [i, s] of body.steps.entries()) {
			const err = validateStep(s);
			if (err) return json({ error: `step ${i + 1}: ${err}` }, 400);
		}
		patch.steps = body.steps.map((s) => {
			const t = s as Record<string, unknown>;
			const out: SequenceTouch = {
				channel: t.channel as SequenceTouch["channel"],
				dayOffset: t.dayOffset as number,
			};
			if (typeof t.subject === "string" && t.subject) out.subject = t.subject.slice(0, 200);
			if (typeof t.note === "string" && t.note) out.note = t.note.slice(0, 2000);
			if (typeof t.body === "string" && t.body) out.body = t.body.slice(0, 20000);
			return out;
		});
	}
	if (Object.keys(patch).length === 0) return json({ error: "nothing to update" }, 400);
	const [updated] = await db.update(sequenceTemplates).set(patch).where(eq(sequenceTemplates.id, body.id)).returning();
	return json({ template: updated });
};
