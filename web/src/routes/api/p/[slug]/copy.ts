// POST /api/p/:slug/copy — one Copy-button hit on a /p/<slug> page (public,
// no auth — the page is public). Unknown slug → 404, no existence signal beyond that.
// Rate-limited per IP like /api/contact — an unauth write still shouldn't be
// drivable at full request rate (in-memory window; single-node process).
// ponytail: counter remains spoofable within the limit — vanity metric;
// upgrade path is session-scoped dedupe.
import type { APIEvent } from "filesystem-routing/api";
import { eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { prompts } from "~/db/schema";

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 30;
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
	const now = Date.now();
	const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
	if (recent.length >= MAX_PER_WINDOW) return true;
	recent.push(now);
	hits.set(ip, recent);
	return false;
}

export const POST = async (event: APIEvent) => {
	const ip = event.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
	if (rateLimited(ip)) return new Response(null, { status: 429 });
	const [row] = await db
		.update(prompts)
		.set({ copies: sql`${prompts.copies} + 1` })
		.where(eq(prompts.slug, event.params!.slug))
		.returning({ id: prompts.id });
	return new Response(null, { status: row ? 204 : 404 });
};
