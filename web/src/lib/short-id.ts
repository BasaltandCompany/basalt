// Short ids: 12-char nanoid-style public identifiers for URLs, mapping to the
// internal uuid PKs. UUIDs never change anywhere — joins, FKs, entity_links,
// MCP internals all stay uuid; only the URL-facing layer swaps. Resolvers
// accept BOTH formats forever, so existing links and old doc mentions work.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import { shortIds } from "~/db/schema";
import { randomKey } from "~/lib/short-links";

// kind:entityId → shortId. Mappings are immutable, so the memo never goes stale.
const shortIdMemo = new Map<string, string>();

// 54^12 ≈ 2e20 — collision headroom for every table in the app. One knob for
// the 12→14 question; existing rows keep their id when the length changes.
export const SHORT_ID_LEN = 12;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pure uuid classifier — the back-compat boundary every resolver leans on. */
export function looksLikeUuid(raw: string | undefined | null): boolean {
	return UUID_RE.test((raw ?? "").trim());
}

/** The short id for a (kind, uuid), creating the mapping on first use.
 *  Idempotent: concurrent creators converge on the unique (kind, entity) row.
 *  PK collision on the generated key retries with a fresh one (~never). */
export async function toShortId(kind: string, entityId: string): Promise<string> {
	// process-lifetime memo: cards/links hit the same rows every request — one
	// SELECT per row per server boot, never per render. Mappings are immutable.
	const memoKey = `${kind}:${entityId}`;
	const memoed = shortIdMemo.get(memoKey);
	if (memoed) return memoed;
	const existing = await db
		.select({ shortId: shortIds.shortId })
		.from(shortIds)
		.where(and(eq(shortIds.kind, kind), eq(shortIds.entityId, entityId)))
		.limit(1);
	if (existing.length) {
		shortIdMemo.set(memoKey, existing[0]!.shortId);
		return existing[0]!.shortId;
	}
	for (let attempt = 0; attempt < 5; attempt++) {
		const candidate = randomKey(SHORT_ID_LEN);
		const inserted = await db
			.insert(shortIds)
			.values({ shortId: candidate, kind, entityId })
			.onConflictDoNothing()
			.returning({ shortId: shortIds.shortId });
		if (inserted.length) {
			shortIdMemo.set(memoKey, inserted[0]!.shortId);
			return inserted[0]!.shortId;
		}
		// either (kind, entity) raced to an insert or the key collided — re-read
		const winner = await db
			.select({ shortId: shortIds.shortId })
			.from(shortIds)
			.where(and(eq(shortIds.kind, kind), eq(shortIds.entityId, entityId)))
			.limit(1);
		if (winner.length) {
			shortIdMemo.set(memoKey, winner[0]!.shortId);
			return winner[0]!.shortId;
		}
	}
	throw new Error(`short-id: could not map ${kind}:${entityId} after 5 attempts`);
}

/** Route/param resolution: a raw uuid passes through untouched (back-compat),
 *  a short id maps to its uuid. Unknown short id → null (route shows not-found). */
export async function resolveId(kind: string, raw: string | undefined): Promise<string | null> {
	const id = (raw ?? "").trim();
	if (!id) return null;
	if (looksLikeUuid(id)) return id;
	const [row] = await db
		.select({ entityId: shortIds.entityId })
		.from(shortIds)
		.where(and(eq(shortIds.kind, kind), eq(shortIds.shortId, id)))
		.limit(1);
	return row?.entityId ?? null;
}

/** Batched lookup for lists/pages: one query for N rows, lazy-inserting the
 *  misses so a fresh row renders a short link on first paint. */
export async function shortIdsFor(kind: string, entityIds: string[]): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	const wanted = [...new Set(entityIds)].filter((id) => looksLikeUuid(id));
	if (!wanted.length) return map;
	const rows = await db
		.select({ shortId: shortIds.shortId, entityId: shortIds.entityId })
		.from(shortIds)
		.where(and(eq(shortIds.kind, kind), inArray(shortIds.entityId, wanted)));
	for (const r of rows) map.set(r.entityId, r.shortId);
	for (const id of wanted) if (!map.has(id)) map.set(id, await toShortId(kind, id));
	return map;
}
