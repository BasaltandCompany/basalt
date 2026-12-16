// Prompts admin API — session-guarded.
// GET  /api/prompts           → { prompts: [...] }  (seeds the sync pool; edits/deletes ride /api/tx)
// POST /api/prompts {title, body} → create (slug always generated, never chosen)
import type { APIEvent } from "filesystem-routing/api";
import { desc } from "drizzle-orm";
import { db } from "~/db";
import { prompts } from "~/db/schema";
import { randomKey } from "~/lib/short-links";
import { isAdminSession } from "~/lib/admin-session";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const GET = async () => {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rows = await db.select().from(prompts).orderBy(desc(prompts.createdAt));
	return json({ prompts: rows });
};

export const POST = async (event: APIEvent) => {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const body = (await event.request.json().catch(() => ({}))) as { title?: string; body?: string };
	const title = (body.title ?? "").trim();
	const text = (body.body ?? "").trim();
	if (!title) return json({ error: "Title is required" }, 400);
	if (!text) return json({ error: "Prompt text is required" }, 400);
	// size caps: this text is fully served on the public page AND rides the sync
	// pool — an unbounded prompt would bloat both (32 KB is generous for a prompt)
	if (title.length > 200) return json({ error: "Title too long — 200 chars max" }, 400);
	if (text.length > 32_768) return json({ error: "Prompt text too long — 32 KB max" }, 400);
	// randomKey collision is ~impossible at 54^7 and this table's scale, but the
	// unique index still rejects it — retry with a fresh key rather than 500.
	for (let attempt = 0; attempt < 5; attempt++) {
		try {
			const [row] = await db
				.insert(prompts)
				// 12 chars, not the 7-char short-link length: the /p/ URL is a
				// capability link exposing admin-authored text — 54^12 ≈ 2e20 space
				// makes enumerating/guessing share links effectively impossible
				.values({ title, body: text, slug: randomKey(12) })
				.returning({ id: prompts.id, slug: prompts.slug });
			return json({ prompt: row }, 201);
		} catch (e) {
			// only a slug collision warrants a retry — anything else fails fast
			if ((e as { code?: string }).code !== "23505") {
				console.error("[prompts] create failed:", e);
				return json({ error: "Create failed" }, 500);
			}
		}
	}
	return json({ error: "Create failed" }, 500);
};
