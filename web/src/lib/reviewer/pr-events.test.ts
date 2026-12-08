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

describe("mirrorEligibleFor (type-gated — slug squatting closed)", () => {
	test("Bot type matches bot logins only; User type matches the human allowlist only", () => {
		const botLogins = "basalt-company, basalt-company-pr-reviewer";
		const humans = "aspectrr";
		expect(mirrorEligibleFor({ login: "basalt-company[bot]", type: "Bot" }, botLogins, humans)).toBe(true);
		expect(mirrorEligibleFor({ login: "aspectrr", type: "User" }, botLogins, humans)).toBe(true);
		// Squatter registers the soon-to-be-freed legacy slug as a regular User:
		expect(mirrorEligibleFor({ login: "basalt-company-pr-reviewer", type: "User" }, botLogins, humans)).toBe(false);
		// dependabot is a Bot but not OUR bot:
		expect(mirrorEligibleFor({ login: "dependabot[bot]", type: "Bot" }, botLogins, humans)).toBe(false);
		// our bot logins are dead weight for humans:
		expect(mirrorEligibleFor({ login: "basalt-company", type: "User" }, botLogins, humans)).toBe(false);
		expect(mirrorEligibleFor(undefined, botLogins, humans)).toBe(false);
		// missing type treated as human (conservative default):
		expect(mirrorEligibleFor({ login: "aspectrr" }, botLogins, humans)).toBe(true);
		expect(mirrorEligibleFor({ login: "basalt-company[bot]" }, botLogins, humans)).toBe(false);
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
