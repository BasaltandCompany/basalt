import { db } from "~/db";
import { issueEvents } from "~/db/schema";

export type IssueEventInput = {
	issueId: string;
	// null = the signed-in admin (solo shop, implied from context)
	actor?: string | null;
	type: "created" | "status" | "priority" | "assignee" | "linked_pr";
	fromValue?: string | null;
	toValue?: string | null;
};

/** Best-effort activity log — a failed event insert must never fail the write
 *  it describes, so callers can fire-and-forget without try/catch. */
export async function logIssueEvents(events: IssueEventInput[]): Promise<void> {
	if (!events.length) return;
	try {
		await db.insert(issueEvents).values(events);
	} catch (e) {
		console.warn("[issue-events] insert failed", e);
	}
}
