// POST /api/p/:slug/copy — one Copy-button hit on a /p/<slug> page (public,
// no auth — the page is public). Unknown slug → 404, no existence signal beyond that.
// ponytail: counter is spoofable by anyone holding the URL — vanity metric;
// upgrade path is session-scoped dedupe.
import type { APIEvent } from "filesystem-routing/api";
import { eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { prompts } from "~/db/schema";

export const POST = async (event: APIEvent) => {
	const [row] = await db
		.update(prompts)
		.set({ copies: sql`${prompts.copies} + 1` })
		.where(eq(prompts.slug, event.params!.slug))
		.returning({ id: prompts.id });
	return new Response(null, { status: row ? 204 : 404 });
};
