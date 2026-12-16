"use server";

// Public prompt-page read — "use server" so the client bundle gets an RPC stub
// instead of the db chain (docs-share pattern). Counting does NOT live here:
// opens are beaconed by the client (POST /api/p/<slug>/open) so client-side
// navigations count too, and crawlers/prefetchers stay out because they never
// run the beaconing JS.
import { getRequestEvent } from "@solidjs/web";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { prompts } from "~/db/schema";

/** Only what the public page renders. The full row (internal uuid id, open/
 *  copy counters) must never cross the unauthenticated "use server" RPC —
 *  every authenticated caller reads through admin-queries / /api/prompts. */
export type PublicPrompt = { title: string; body: string; slug: string };

/** Public fields for /p/<slug>, or null (unknown slug — neutral not-found). */
export async function getPromptBySlug(slug: string): Promise<PublicPrompt | null> {
	const [row] = await db
		.select({ title: prompts.title, body: prompts.body, slug: prompts.slug })
		.from(prompts)
		.where(eq(prompts.slug, slug))
		.limit(1);
	if (!row) return null;
	// no-store: edits should be visible on the next load, not served stale
	getRequestEvent()?.response.headers.set("cache-control", "no-store");
	return row;
}
