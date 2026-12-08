// Tests for the pure half of the GitHub PR webhook: DEL-<n> extraction and
// the deliverable status transition table. The DB half (applyPullRequest) is
// exercised by the manual end-to-end webhook replay.
import { describe, expect, test } from "bun:test";
import {
	makeGithubAuthState,
	nextDeliverableStatus,
	nextIssueStatus,
	parseDeliverableNumbers,
	parseIssueNumbers,
	verifyGithubAuthState,
} from "./github-prs";

const pr = (headRef: string, title: string, body: string | null = null) => ({
	head: { ref: headRef },
	title,
	body,
});

describe("parseDeliverableNumbers", () => {
	test("branch name is the primary source", () => {
		expect(parseDeliverableNumbers(pr("collin/del-12-fix-thing", "some title"))).toEqual([12]);
	});

	test("title match when branch is empty", () => {
		expect(parseDeliverableNumbers(pr("main", "Ship DEL-7 onboarding"))).toEqual([7]);
	});

	test("body match", () => {
		expect(parseDeliverableNumbers(pr("feature/x", "no keys here", "Closes DEL-3"))).toEqual([3]);
	});

	test("dedupes across sources, branch order first", () => {
		expect(parseDeliverableNumbers(pr("del-5-x", "DEL-9 also", "and DEL-5 again"))).toEqual([5, 9]);
	});

	test("multiple deliverables in one PR", () => {
		expect(parseDeliverableNumbers(pr("del-1-del-2", "DEL-3 + DEL-4"))).toEqual([1, 2, 3, 4]);
	});

	test("case-insensitive key", () => {
		expect(parseDeliverableNumbers(pr("Del-42-branch", "del-42"))).toEqual([42]);
	});

	test("no false match: MODEL-12 or DELLOYD-3 stay out", () => {
		expect(parseDeliverableNumbers(pr("model-12-branch", "DELLOYD-3 anyone?"))).toEqual([]);
	});

	test("no refs → empty", () => {
		expect(parseDeliverableNumbers(pr("main", "chore: deps", null))).toEqual([]);
	});
});

describe("nextDeliverableStatus", () => {
	test("PR opened/reopened/ready: only in_progress advances to review — /started owns planned → in_progress", () => {
		expect(nextDeliverableStatus("in_progress", "opened", false)).toBe("review");
		expect(nextDeliverableStatus("in_progress", "reopened", false)).toBe("review");
		expect(nextDeliverableStatus("in_progress", "ready_for_review", false)).toBe("review");
		expect(nextDeliverableStatus("planned", "opened", false)).toBeNull(); // PR before agent started: ladder never skips a state
	});

	test("opened: review/completed/blocked untouched", () => {
		expect(nextDeliverableStatus("review", "opened", false)).toBeNull();
		expect(nextDeliverableStatus("completed", "opened", false)).toBeNull();
		expect(nextDeliverableStatus("blocked", "opened", false)).toBeNull();
	});

	test("merged: planned/in_progress → review too, never completed", () => {
		expect(nextDeliverableStatus("planned", "closed", true)).toBe("review");
		expect(nextDeliverableStatus("in_progress", "closed", true)).toBe("review");
	});

	test("merged: review stays (manual check-off), completed/blocked never regressed", () => {
		expect(nextDeliverableStatus("review", "closed", true)).toBeNull();
		expect(nextDeliverableStatus("completed", "closed", true)).toBeNull();
		expect(nextDeliverableStatus("blocked", "closed", true)).toBeNull();
	});

	test("draft PRs move nothing on open/reopen/ready — but a merged draft still parks at review", () => {
		expect(nextDeliverableStatus("planned", "opened", false, true)).toBeNull();
		expect(nextDeliverableStatus("in_progress", "ready_for_review", false, true)).toBeNull();
		expect(nextDeliverableStatus("planned", "closed", false, true)).toBeNull();
		expect(nextDeliverableStatus("planned", "closed", true, true)).toBe("review"); // merged draft: no ready_for_review ever fires
		expect(nextDeliverableStatus("review", "closed", true, true)).toBeNull();
	});

	test("closed without merge: no-op", () => {
		expect(nextDeliverableStatus("planned", "closed", false)).toBeNull();
		expect(nextDeliverableStatus("in_progress", "closed", false)).toBeNull();
	});

	test("unrelated actions are no-ops", () => {
		expect(nextDeliverableStatus("planned", "synchronize", false)).toBeNull();
		expect(nextDeliverableStatus("planned", "edited", false)).toBeNull();
	});
});

describe("github auth state (CSRF guard for /api/github/authorize)", () => {
	const now = 1_700_000_000_000;
	const secret = "whsec";

	test("roundtrip: made state verifies", () => {
		const state = makeGithubAuthState(secret, now);
		expect(verifyGithubAuthState(state, secret, 600, now + 60_000)).toBe(true);
	});

	test("expired beyond the window fails", () => {
		const state = makeGithubAuthState(secret, now);
		expect(verifyGithubAuthState(state, secret, 600, now + 601_000)).toBe(false);
	});

	test("tampered signature or wrong secret fails", () => {
		const state = makeGithubAuthState(secret, now);
		expect(verifyGithubAuthState(`${state.slice(0, -2)}ff`, secret, 600, now)).toBe(false);
		expect(verifyGithubAuthState(state, "other-secret", 600, now)).toBe(false);
	});

	test("garbage shapes fail", () => {
		expect(verifyGithubAuthState("", secret, 600, now)).toBe(false);
		expect(verifyGithubAuthState("no-dot", secret, 600, now)).toBe(false);
		expect(verifyGithubAuthState("abc.def", secret, 600, now)).toBe(false);
	});
});

describe("parseIssueNumbers", () => {
	test("branch name is the primary source", () => {
		expect(parseIssueNumbers(pr("collin/iss-8-fix-sync", "misc"))).toEqual([8]);
	});

	test("title and body match, deduped", () => {
		expect(parseIssueNumbers(pr("main", "Fix ISS-3 race", "Ref ISS-3 and ISS-11"))).toEqual([3, 11]);
	});

	test("no false match: MISS-9 or ISSUE-4 stay out", () => {
		expect(parseIssueNumbers(pr("miss-9-branch", "ISSUE-4 anyone?"))).toEqual([]);
	});

	test("DEL keys don't leak into ISS parsing", () => {
		expect(parseIssueNumbers(pr("del-5-x", "DEL-9"))).toEqual([]);
	});
});

describe("nextIssueStatus", () => {
	test("PR opened/reopened/ready: only in_progress advances to in_review", () => {
		expect(nextIssueStatus("in_progress", "opened", false)).toBe("in_review");
		expect(nextIssueStatus("in_progress", "reopened", false)).toBe("in_review");
		expect(nextIssueStatus("in_progress", "ready_for_review", false)).toBe("in_review");
		expect(nextIssueStatus("backlog", "opened", false)).toBeNull(); // PR before agent started: ladder never skips a state
		expect(nextIssueStatus("todo", "opened", false)).toBeNull();
	});

	test("opened: in_review/done/canceled never regressed", () => {
		expect(nextIssueStatus("in_review", "opened", false)).toBeNull();
		expect(nextIssueStatus("done", "opened", false)).toBeNull();
		expect(nextIssueStatus("canceled", "opened", false)).toBeNull();
	});

	test("merged: backlog/todo/in_progress → in_review too, never done", () => {
		expect(nextIssueStatus("backlog", "closed", true)).toBe("in_review");
		expect(nextIssueStatus("todo", "closed", true)).toBe("in_review");
		expect(nextIssueStatus("in_progress", "closed", true)).toBe("in_review");
	});

	test("draft PRs move nothing on open/reopen/ready — but a merged draft still parks at in_review", () => {
		expect(nextIssueStatus("todo", "opened", false, true)).toBeNull();
		expect(nextIssueStatus("in_progress", "ready_for_review", false, true)).toBeNull();
		expect(nextIssueStatus("todo", "closed", false, true)).toBeNull();
		expect(nextIssueStatus("todo", "closed", true, true)).toBe("in_review"); // merged draft
		expect(nextIssueStatus("in_review", "closed", true, true)).toBeNull();
	});

	test("merged: in_review stays (manual check-off), done/canceled never regressed", () => {
		expect(nextIssueStatus("in_review", "closed", true)).toBeNull();
		expect(nextIssueStatus("done", "closed", true)).toBeNull();
		expect(nextIssueStatus("canceled", "closed", true)).toBeNull();
	});

	test("closed without merge: no-op", () => {
		expect(nextIssueStatus("todo", "closed", false)).toBeNull();
		expect(nextIssueStatus("in_progress", "closed", false)).toBeNull();
	});
});
