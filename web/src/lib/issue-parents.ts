import { eq } from "drizzle-orm";
import { db } from "~/db";
import { issues } from "~/db/schema";

/**
 * One-level sub-issues (ISS-187): `parentId` must exist, must not be the child
 * itself, and must not already be a sub-issue — depth 1 makes cycles
 * structurally impossible, so no cycle walk is needed. Returns an error
 * message, or null when the link is valid.
 */
export async function validateParentLink(childId: string, parentId: string): Promise<string | null> {
	if (parentId === childId) return "an issue cannot be its own parent";
	const [parent] = await db
		.select({ id: issues.id, parentIssueId: issues.parentIssueId })
		.from(issues)
		.where(eq(issues.id, parentId))
		.limit(1);
	if (!parent) return "parent issue not found";
	if (parent.parentIssueId) return "parent is already a sub-issue — sub-issues can't nest";
	return null;
}
