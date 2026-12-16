// POST /api/p/:slug/open — one page-open beacon from the /p/<slug> client.
// Fired from onMount so BOTH direct/SSR loads and client-side navigations
// count, and bots stay out free: prefetchers and crawlers don't execute JS,
// so no user-agent sniffing is needed here.
// Rate-limited per IP like /copy (unauth write, size-capped limiter).
import type { APIEvent } from "filesystem-routing/api";
import { eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { prompts } from "~/db/schema";
import { clientIp, rateLimited } from "~/lib/public-rate-limit";

export const POST = async (event: APIEvent) => {
	if (rateLimited(clientIp(event.request))) return new Response(null, { status: 429 });
	const [row] = await db
		.update(prompts)
		.set({ opens: sql`${prompts.opens} + 1` })
		.where(eq(prompts.slug, event.params!.slug))
		.returning({ id: prompts.id });
	return new Response(null, { status: row ? 204 : 404 });
};
