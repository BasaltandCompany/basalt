// pull_request routing decisions — pure, no DB, no network.
import { describe, expect, test } from "bun:test";
import { claimEvent, headChangedOnEdit, mirrorEligibleFor, prLanesRun } from "./pr-events";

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

describe("mirrorEligibleFor (exact allowlist — third-party bots excluded)", () => {
	test("configured logins eligible; generic bots and strangers rejected", () => {
		const logins = "basalt-company, basalt-company-pr-reviewer, aspectrr";
		expect(mirrorEligibleFor("basalt-company[bot]", logins)).toBe(true);
		expect(mirrorEligibleFor("aspectrr", logins)).toBe(true);
		expect(mirrorEligibleFor("ASPECTRR", logins)).toBe(true); // case-insensitive
		expect(mirrorEligibleFor("dependabot[bot]", logins)).toBe(false);
		expect(mirrorEligibleFor("some-client-dev", logins)).toBe(false);
		expect(mirrorEligibleFor(undefined, logins)).toBe(false);
		expect(mirrorEligibleFor("collin", "")).toBe(false); // empty list = nobody
	});
});


describe("claimEvent (double-delivery idempotency)", () => {
	test("claims a fresh event, rejects an immediate repeat, re-claims after TTL", () => {
		const store = new Map<string, number>();
		expect(claimEvent(store, "pr:1:opened", 1_000)).toBe(true);
		expect(claimEvent(store, "pr:1:opened", 2_000)).toBe(false); // within TTL
		expect(claimEvent(store, "pr:1:opened", 61_000)).toBe(true); // TTL expired
	});

	test("tracks different keys independently and sweeps expired entries", () => {
		const store = new Map<string, number>();
		for (let i = 0; i < 600; i++) claimEvent(store, `key-${i}`, 0);
		expect(store.size).toBe(600); // sweep only at claim time; nothing expired yet
		expect(claimEvent(store, "fresh", 61_000)).toBe(true); // sweep: 600 entries expired, dropped
		expect(store.size).toBe(1);
	});
});
