// POST /api/p/:slug/copy — one Copy-button hit on a /p/<slug> page (public,
// no auth — the page is public). Unknown slug → 404, no existence signal beyond that.
// Rate-limited per IP (shared limiter; the Map is size-capped so sprayed
// x-forwarded-for values can't exhaust memory).
// ponytail: counter remains spoofable within the limit — vanity metric;
// upgrade path is session-scoped dedupe.
import type { APIEvent } from "filesystem-routing/api";
import { eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { prompts } from "~/db/schema";
import { clientIp, rateLimited } from "~/lib/public-rate-limit";

export const POST = async (event: APIEvent) => {
	if (rateLimited(clientIp(event.request))) return new Response(null, { status: 429 });
	const [row] = await db
		.update(prompts)
		.set({ copies: sql`${prompts.copies} + 1` })
		.where(eq(prompts.slug, event.params!.slug))
		.returning({ id: prompts.id });
	return new Response(null, { status: row ? 204 : 404 });
};
