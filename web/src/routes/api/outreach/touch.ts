// POST /api/outreach/touch { prospectId, step, channel, subject?, note? }
// Append-only touch history — the board's Done button calls this as a sequence
// touch completes. This table IS the "every touch tracked in one place" record.
import type { APIEvent } from "filesystem-routing/api";
import { db } from "~/db";
import { prospectTouches } from "~/db/schema";
import { funnelAuthed } from "~/lib/funnel-auth";
import { UUID_RE } from "~/lib/uuid";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const POST = async (event: APIEvent) => {
	if (!(await funnelAuthed(event.request))) return json({ error: "Unauthorized" }, 401);
	const body = (await event.request.json().catch(() => null)) as {
		prospectId?: string;
		step?: number;
		channel?: string;
		subject?: string | null;
		note?: string | null;
	} | null;
	if (!body?.prospectId || !UUID_RE.test(body.prospectId) || typeof body.step !== "number" || !body.channel) {
		return json({ error: "prospectId (uuid), step (number) and channel are required" }, 400);
	}
	await db.insert(prospectTouches).values({
		prospectId: body.prospectId,
		step: Math.max(1, Math.round(body.step)),
		channel: body.channel.slice(0, 40),
		subject: body.subject?.slice(0, 200) || null,
		note: body.note?.slice(0, 2000) || null,
	});
	return json({ ok: true });
};
