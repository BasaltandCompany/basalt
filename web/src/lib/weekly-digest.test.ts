import { describe, expect, test } from "bun:test";
import { composeDigest, digestDue, weekLabel, type DigestItem } from "./weekly-digest";

const NOW = new Date("2026-12-07T14:05:00Z"); // a Monday, 9:05am Central
const SINCE = new Date(NOW.getTime() - 7 * 86_400_000);
const item = (over: Partial<DigestItem> = {}): DigestItem => ({
	key: "DEL-12",
	title: "Smart Docs double-send fix",
	project: "Smart Docs",
	status: "completed",
	createdAt: SINCE,
	...over,
});

describe("digestDue", () => {
	test("fires Monday from 14:00 UTC onward", () => {
		expect(digestDue(new Date("2026-12-07T13:59:00Z"))).toBe(false);
		expect(digestDue(new Date("2026-12-07T14:00:00Z"))).toBe(true);
		expect(digestDue(new Date("2026-12-07T22:00:00Z"))).toBe(true);
	});
	test("quiet outside Mondays", () => {
		expect(digestDue(new Date("2026-12-08T15:00:00Z"))).toBe(false);
		expect(digestDue(new Date("2026-12-06T15:00:00Z"))).toBe(false);
	});
});

describe("weekLabel", () => {
	test("UTC-stable window label", () => {
		expect(weekLabel(SINCE, NOW)).toBe("Nov 30–Dec 7");
	});
});

describe("composeDigest", () => {
	test("empty week → no email", () => {
		expect(composeDigest("BCW", [], SINCE, NOW)).toBeNull();
	});
	test("shipped section with count line", () => {
		const body = composeDigest("BCW", [item()], SINCE, NOW)!;
		expect(body).toContain("Shipped (1)");
		expect(body).toContain("- DEL-12 Smart Docs double-send fix (Smart Docs)");
		expect(body).toContain("1 deliverable completed · 0 in flight");
		expect(body).not.toContain("Moved forward");
		expect(body).not.toContain("Newly scoped");
	});
	test("in-window creations land under Newly scoped, older rows under Moved forward", () => {
		const body = composeDigest(
			"BCW",
			[
				item({ status: "in_progress", createdAt: new Date(SINCE.getTime() - 86_400_000) }),
				item({ key: "DEL-13", title: "New form", status: "planned", createdAt: new Date(NOW.getTime() - 86_400_000) }),
			],
			SINCE,
			NOW,
		)!;
		expect(body).toContain("- DEL-12 Smart Docs double-send fix (Smart Docs) — in progress");
		expect(body).toContain("Newly scoped (1)");
		expect(body).toContain("0 deliverables completed · 2 in flight");
	});
	test("in_flight pluralizes and portal link rides along", () => {
		const body = composeDigest("BCW", [item({ status: "blocked", createdAt: SINCE })], SINCE, NOW)!;
		expect(body).toContain("1 in flight");
		expect(body).toContain("https://basalt.ac/portal");
	});
});
