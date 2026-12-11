import { eq } from "drizzle-orm";
import { db } from "~/db";
import { issues } from "~/db/schema";

type DbExec = Pick<typeof db, "select">;

/**
 * One-level sub-issues (ISS-187), both halves of the rule:
 *  - parent side: exists, isn't the child itself, isn't already a sub-issue;
 *  - child side: doesn't already have its own children (attaching a parent
 *    under another issue would nest those children at depth 2).
 * Depth 1 makes cycles structurally impossible, so no cycle walk is needed.
 * `exec` lets applyTxs run the checks on its transaction's connection — the
 * parent row is FOR UPDATE-locked so a concurrent link can't flip a passed
 * check into depth-2 before the write commits. Returns an error message, or
 * null when the link is valid.
 */
export async function validateParentLink(childId: string, parentId: string, exec: DbExec = db): Promise<string | null> {
	if (parentId === childId) return "an issue cannot be its own parent";
	const [parent] = await exec
		.select({ id: issues.id, parentIssueId: issues.parentIssueId })
		.from(issues)
		.where(eq(issues.id, parentId))
		.limit(1)
		.for("update");
	if (!parent) return "parent issue not found";
	if (parent.parentIssueId) return "parent is already a sub-issue — sub-issues can't nest";
	const [childRow] = await exec
		.select({ id: issues.id })
		.from(issues)
		.where(eq(issues.parentIssueId, childId))
		.limit(1);
	if (childRow) return "issue has sub-issues — detach or move them first";
	return null;
}
