"use server";

// Public prompt-page reads, bot-filtered open counting — "use server" so the
// client bundle gets an RPC stub instead of the db chain (docs-share pattern).
import { getRequestEvent } from "@solidjs/web";
import { eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { prompts, type Prompt } from "~/db/schema";
import { isBotUA } from "~/lib/bot-ua";

/** Row for /p/<slug>, or null (unknown slug — neutral not-found). Counts one
 *  open per human page load; bots/prefetchers get the content but never count. */
export async function getPromptBySlug(slug: string): Promise<Prompt | null> {
	const [row] = await db.select().from(prompts).where(eq(prompts.slug, slug)).limit(1);
	if (!row) return null;
	// no-store: this page counts opens — a cached render would never reach the server
	const ev = getRequestEvent();
	ev?.response.headers.set("cache-control", "no-store");
	if (ev?.request.method === "GET" && !isBotUA(ev.request.headers.get("user-agent") ?? null)) {
		// GET-only: HEADs from link prefetchers/monitors must not count
		await db
			.update(prompts)
			.set({ opens: sql`${prompts.opens} + 1` })
			.where(eq(prompts.id, row.id))
			.catch((e) => console.error("[prompt] open count failed:", e));
	}
	return row;
}
