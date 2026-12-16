// One-time backfill: pre-insert short-id mappings for every existing row so
// deploy day isn't a write storm (rows created later map lazily on first link
// render). Idempotent — safe to re-run; existing mappings are skipped.
//   DATABASE_URL=<db> bun scripts/backfill-short-ids.ts
import { and, eq, getTableColumns, getTableName } from "drizzle-orm";
import { db } from "~/db";
import { shortIds } from "~/db/schema";
import { COMPONENTS } from "~/registry/registry";
import { SHORT_ID_LEN, looksLikeUuid, toShortId } from "~/lib/short-id";
import { randomKey } from "~/lib/short-links";

const CHUNK = 500;
let total = 0;

for (const def of Object.values(COMPONENTS)) {
	if (!def.table) continue;
	const name = getTableName(def.table);
	const cols = getTableColumns(def.table);
	// slug-keyed tables (short_links) have no uuid pk — they're already short
	if (!cols.id) {
		console.log(`skip ${def.kind} (${name}: no uuid pk — already short-keyed)`);
		continue;
	}
	const rows = await db.select({ id: cols.id as never }).from(def.table);
	const ids = rows.map((r) => r.id).filter((id): id is string => typeof id === "string" && looksLikeUuid(id));
	let mapped = 0;
	for (let i = 0; i < ids.length; i += CHUNK) {
		const chunk = ids.slice(i, i + CHUNK);
		const inserted = await db
			.insert(shortIds)
			.values(chunk.map((id) => ({ shortId: randomKey(SHORT_ID_LEN), kind: def.kind, entityId: id })))
			.onConflictDoNothing()
			.returning({ entityId: shortIds.entityId });
		mapped += inserted.length;
		// rows not in `inserted` either already have a mapping (idempotent rerun)
		// or raced an in-batch key collision — resolve via the retrying lazy path
		const done = new Set(inserted.map((r) => r.entityId));
		for (const id of chunk) {
			if (done.has(id)) continue;
			const have = await db
				.select({ s: shortIds.shortId })
				.from(shortIds)
				.where(and(eq(shortIds.kind, def.kind), eq(shortIds.entityId, id)))
				.limit(1);
			if (!have.length) await toShortId(def.kind, id);
		}
	}
	total += ids.length;
	console.log(`${def.kind}: ${ids.length} rows mapped`);
}
console.log(`backfill complete — ${total} rows addressable`);
process.exit(0);
