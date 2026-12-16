// Public Basalt Dispatch issues — published newsletters, served straight from
// the dashboard DB so marketing never redeploys per issue (tiny headless CMS).
import { and, desc, eq } from "drizzle-orm";
import { db } from "~/db";
import { docs } from "~/db/schema";
import { resolveId, shortIdsFor } from "~/lib/short-id";

export type DispatchIssue = {
	id: string;
	title: string;
	publishedAt: Date | null;
	issueNumber: number;
	shortId: string;
};

export async function listPublishedDispatch(): Promise<DispatchIssue[]> {
	const rows = await db
		.select({ id: docs.id, title: docs.title, publishedAt: docs.publishedAt, issueNumber: docs.issueNumber })
		.from(docs)
		.where(and(eq(docs.kind, "newsletter"), eq(docs.status, "published")))
		.orderBy(desc(docs.publishedAt))
		.limit(100);
	// number is minted at first publish and stored — unlisting an issue never
	// renumbers the rest
	const sidMap = await shortIdsFor("doc", rows.map((r) => r.id));
	return rows.map((r) => ({ ...r, issueNumber: r.issueNumber ?? 0, shortId: sidMap.get(r.id) ?? r.id }));
}

export async function getPublishedDispatch(
	id: string,
): Promise<(DispatchIssue & { markdown: string; webMarkdown: string | null; webAppendix: string }) | null> {
	const rid = await resolveId("doc", id);
	if (!rid) return null;
	const [row] = await db
		.select({
			id: docs.id,
			title: docs.title,
			publishedAt: docs.publishedAt,
			issueNumber: docs.issueNumber,
			markdown: docs.markdown,
			webMarkdown: docs.webMarkdown,
			webAppendix: docs.webAppendix,
		})
		.from(docs)
		.where(and(eq(docs.id, rid), eq(docs.kind, "newsletter"), eq(docs.status, "published")));
	if (!row) return null;
	const sidMap = await shortIdsFor("doc", [rid]);
	return { ...row, issueNumber: row.issueNumber ?? 0, shortId: sidMap.get(rid) ?? rid };
}
