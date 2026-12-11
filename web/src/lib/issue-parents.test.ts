// Depth-1 sub-issue rule (ISS-187). validateParentLink is db-bound, so the
// db-independent parts are unit-tested and the db reads are asserted
// structurally (same pattern as mcp-contract.test.ts).
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateParentLink } from "./issue-parents";

const source = readFileSync(join(import.meta.dir, "issue-parents.ts"), "utf8");

test("self-parenting is rejected before any db call", async () => {
	const id = "6c0a1bb4-2cd6-4f34-8e9a-4b5e4b6f1a77";
	expect(await validateParentLink(id, id)).toMatch(/cannot be its own parent/);
});

test("depth-1 rule: parent must be looked up and must not already be a sub-issue", () => {
	// the parent lookup precedes the nesting check, and the nesting check reads
	// parentIssueId — together they make cycles structurally impossible
	const lookup = source.indexOf("from(issues)");
	const nesting = source.indexOf('return "parent is already a sub-issue');
	const notFound = source.indexOf("parent issue not found");
	expect(lookup).toBeGreaterThan(-1);
	expect(nesting).toBeGreaterThan(lookup);
	expect(notFound).toBeGreaterThan(lookup);
	expect(source).toContain("parent.parentIssueId");
	// child-side half (review 6306879589): an issue that already has children
	// can't become a sub-issue — that would nest its children at depth 2
	const childCheck = source.indexOf("issue has sub-issues");
	expect(childCheck).toBeGreaterThan(nesting);
	expect(source).toContain("eq(issues.parentIssueId, childId)");
	// FOR UPDATE on the parent row: a concurrent link can't flip a passed
	// check into depth-2 before the transaction commits
	expect(source).toContain('.for("update")');
	expect(source).toContain("exec: DbExec = db");
});

test("valid link shape returns null only after all checks pass", () => {
	// the function's only null return comes after both the parent fetch and
	// the child-side fetch — no early null that would skip a depth-1 guard
	expect(source.match(/return null/g)?.length).toBe(1);
});
