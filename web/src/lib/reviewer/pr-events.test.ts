// pull_request routing decisions — pure, no DB, no network.
import { describe, expect, test } from "bun:test";
import { headChangedOnEdit, prLanesRun } from "./pr-events";

describe("prLanesRun (PR #266 force-push lesson)", () => {
	test("regular triggers unchanged", () => {
		expect(prLanesRun("opened", false)).toBe(true);
		expect(prLanesRun("reopened", false)).toBe(true);
		expect(prLanesRun("synchronize", false)).toBe(true);
	});
	test("edited without a head change does NOT re-run lanes (title/body edits)", () => {
		expect(prLanesRun("edited", false)).toBe(false);
	});
	test("edited WITH a head change runs lanes — force-pushes often skip synchronize", () => {
		expect(prLanesRun("edited", true)).toBe(true);
	});
	test("closed/labeled/etc never run lanes", () => {
		expect(prLanesRun("closed", false)).toBe(false);
		expect(prLanesRun("closed", true)).toBe(false);
		expect(prLanesRun("labeled", false)).toBe(false);
		expect(prLanesRun("ready_for_review", false)).toBe(false);
	});
});

describe("headChangedOnEdit", () => {
	test("detects changes.head_sha (force-push edited payload)", () => {
		expect(headChangedOnEdit({ changes: { head_sha: { from: "abc" } } })).toBe(true);
	});
	test("title-only edit is not a head change", () => {
		expect(headChangedOnEdit({ changes: { title: { from: "a", to: "b" } } })).toBe(false);
	});
	test("missing changes / junk payloads are safe no-ops", () => {
		expect(headChangedOnEdit({})).toBe(false);
		expect(headChangedOnEdit(null)).toBe(false);
		expect(headChangedOnEdit(undefined)).toBe(false);
		expect(headChangedOnEdit("junk")).toBe(false);
	});
});
