"use server";

// Public prompt-page read — "use server" so the client bundle gets an RPC stub
// instead of the db chain (docs-share pattern). Counting does NOT live here:
// opens are beaconed by the client (POST /api/p/<slug>/open) so client-side
// navigations count too, and crawlers/prefetchers stay out because they never
// run the beaconing JS.
import { getRequestEvent } from "@solidjs/web";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { prompts, type Prompt } from "~/db/schema";

/** Row for /p/<slug>, or null (unknown slug — neutral not-found). */
export async function getPromptBySlug(slug: string): Promise<Prompt | null> {
	const [row] = await db.select().from(prompts).where(eq(prompts.slug, slug)).limit(1);
	if (!row) return null;
	// no-store: edits should be visible on the next load, not served stale
	getRequestEvent()?.response.headers.set("cache-control", "no-store");
	return row;
}
