// One-off: delete retired-ICP funnels + their runs (Magento/importers, freight,
// old Made-in-Indiana MEP funnel) and seed the fresh Plastics ICP funnel with
// its monthly MEP schedule. outreach_prospects and outreach history are NEVER
// touched — unsure prospects belong at stage=shutdown, not in a delete.
//   DATABASE_URL=<db> bun scripts/funnel-cleanup.ts
// Safe to re-run: deletes are by name, the seeder is idempotent.
import { count, eq, inArray } from "drizzle-orm";
import { db } from "~/db";
import { funnelItems, funnelRuns, funnelSchedules, funnels, outreachProspects } from "~/db/schema";
import { ensureIcpFunnel } from "~/lib/funnels";

const RETIRED = ["Importers ICP", "Importers Similarity ICP", "Freight ICP", "Made in Indiana ICP"];

const before = await db.select({ c: count() }).from(outreachProspects);
const doomed = await db.select({ id: funnels.id, name: funnels.name }).from(funnels).where(inArray(funnels.name, RETIRED));
if (!doomed.length) console.log("No retired funnels found — nothing to delete.");
for (const f of doomed) {
	const runRows = await db.select({ id: funnelRuns.id }).from(funnelRuns).where(eq(funnelRuns.funnelId, f.id));
	const itemRows = runRows.length
		? await db.select({ c: count() }).from(funnelItems).where(inArray(funnelItems.runId, runRows.map((r) => r.id)))
		: [{ c: 0 }];
	// runs cascade items + stage results; the schedule cascades with the funnel
	await db.delete(funnelRuns).where(eq(funnelRuns.funnelId, f.id));
	await db.delete(funnels).where(eq(funnels.id, f.id));
	console.log(`Deleted "${f.name}": ${runRows.length} run(s), ${Number(itemRows[0]!.c)} item(s), schedule included.`);
}

await ensureIcpFunnel();
const [plastics] = await db.select().from(funnels).where(eq(funnels.name, "Plastics ICP")).limit(1);
const [sched] = plastics
	? await db.select().from(funnelSchedules).where(eq(funnelSchedules.funnelId, plastics.id)).limit(1)
	: [];
console.log(`Seeded "Plastics ICP" (${plastics?.id ?? "MISSING"}), schedule: ${sched ? `${sched.discoverySource} every ${sched.discoveryIntervalDays}d` : "MISSING"}.`);

const after = await db.select({ c: count() }).from(outreachProspects);
if (Number(before[0]!.c) !== Number(after[0]!.c)) throw new Error("outreach_prospects changed — this script must never touch prospects");
console.log(`outreach_prospects untouched: ${Number(after[0]!.c)} rows.`);
