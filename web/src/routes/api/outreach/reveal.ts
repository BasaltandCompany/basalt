// POST /api/outreach/reveal { prospectId, kind: "email" | "phone" }
// Manual Prospeo reveal on a person card — email 1 credit, mobile 10 (email
// rides free). Session (UI) or mc_ key (scripts/agents) guarded. Writes the
// revealed value + revealedAt on the row and returns it; a no-match costs 0
// credits and says so instead of failing.
import type { APIEvent } from "filesystem-routing/api";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { outreachProspects } from "~/db/schema";
import { prospeoRevealPerson } from "~/lib/enrich-prospeo";
import { funnelAuthed } from "~/lib/funnel-auth";
import { UUID_RE } from "~/lib/uuid";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const POST = async (event: APIEvent) => {
	if (!(await funnelAuthed(event.request))) return json({ error: "Unauthorized" }, 401);
	const body = (await event.request.json().catch(() => null)) as { prospectId?: string; kind?: string } | null;
	if (!body || !body.prospectId || !UUID_RE.test(body.prospectId) || (body.kind !== "email" && body.kind !== "phone")) {
		return json({ error: "prospectId (uuid) and kind ('email' | 'phone') are required" }, 400);
	}
	const [row] = await db.select().from(outreachProspects).where(eq(outreachProspects.id, body.prospectId)).limit(1);
	if (!row) return json({ error: "prospect not found" }, 404);

	// already revealed → return the stored value, spend nothing
	const now = new Date();
	if (body.kind === "email" && row.emailRevealedAt && row.email) return json({ email: row.email, note: "already revealed" });
	if (body.kind === "phone" && row.phoneRevealedAt && row.phone) return json({ phone: row.phone, note: "already revealed" });

	let rev;
	try {
		rev = await prospeoRevealPerson(
			{ personId: row.prospeoPersonId, linkedinUrl: row.linkedinUrl, name: row.contactName, company: row.company },
			{ mobile: body.kind === "phone" },
		);
	} catch (e) {
		return json({ error: e instanceof Error ? e.message : "reveal failed" }, 502);
	}

	// the requested field lands with its timestamp; a free email from a mobile
	// reveal fills an empty email too — never overwrite a hand-entered one
	const patch =
		body.kind === "email"
			? { ...(rev.email ? { email: rev.email } : {}), emailRevealedAt: now }
			: {
					...(rev.mobile ? { phone: rev.mobile } : {}),
					phoneRevealedAt: now,
					...(rev.email && !row.email ? { email: rev.email, emailRevealedAt: now } : {}),
				};
	await db.update(outreachProspects).set(patch).where(eq(outreachProspects.id, row.id));
	const note = (body.kind === "email" ? rev.email : rev.mobile) ? null : "not found — 0 credits spent";
	return json({ ...patch, note });
};
