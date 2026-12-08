// Quote → deliverables import, shared by all three acceptance paths: portal
// signing, admin "mark accepted", and admin attach-to-project. Idempotent by
// lowercase title within the project (safe to re-run on re-acceptance).
// Only `required` line items become deliverables — optionals stay declined
// until the client asks for them.
import { and, eq } from "drizzle-orm";
import { db } from "~/db";
import { deliverables, quoteItems } from "~/db/schema";

type DbLike = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function importQuoteDeliverables(
	tx: DbLike,
	quoteId: string,
	projectId: string,
): Promise<number> {
	const items = await tx
		.select()
		.from(quoteItems)
		.where(and(eq(quoteItems.quoteId, quoteId), eq(quoteItems.group, "required")));
	if (items.length === 0) return 0;
	const existing = await tx
		.select({ title: deliverables.title })
		.from(deliverables)
		.where(eq(deliverables.projectId, projectId));
	const taken = new Set(existing.map((d) => d.title.toLowerCase()));
	const fresh = items.filter((i) => !taken.has(i.name.toLowerCase()));
	if (fresh.length === 0) return 0;
	await tx.insert(deliverables).values(
		fresh.map((i) => ({ projectId, title: i.name, description: i.detail ?? "", sortOrder: i.sortOrder })),
	);
	return fresh.length;
}

/** Tail for acceptance success messages — import result or attach-to-import hint. */
export function acceptanceImportNote(imported: number, hasProject: boolean): string {
	if (!hasProject) return " Attach a project to import its deliverables.";
	return imported > 0 ? ` Imported ${imported} deliverable${imported === 1 ? "" : "s"}.` : "";
}
