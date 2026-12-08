import { describe, expect, test } from "bun:test";
import { composeDigest, digestDue, projectUpdateBody, weekLabel, weekWindow, type DigestItem } from "./weekly-digest";

const NOW = new Date("2026-12-07T14:05:00Z"); // a Monday, 9:05am Central
const SINCE = new Date(NOW.getTime() - 7 * 86_400_000);
const item = (over: Partial<DigestItem> = {}): DigestItem => ({
	key: "DEL-12",
	title: "Smart Docs double-send fix",
	project: "Smart Docs",
	projectId: "p-smart-docs",
	status: "completed",
	createdAt: SINCE,
	...over,
});

describe("digestDue", () => {
	test("fires Mondays from 8:00 AM New York — 13:00 UTC in EST", () => {
		expect(digestDue(new Date("2026-12-07T12:59:00Z"))).toBe(false); // Mon 7:59 EST
		expect(digestDue(new Date("2026-12-07T13:00:00Z"))).toBe(true); // Mon 8:00 EST
		expect(digestDue(new Date("2026-12-07T05:00:00Z"))).toBe(false); // Mon midnight ET — h24 quirk guard
	});
	test("DST-correct: 12:00 UTC is 8:00 AM in EDT", () => {
		expect(digestDue(new Date("2026-10-26T11:59:00Z"))).toBe(false);
		expect(digestDue(new Date("2026-10-26T12:00:00Z"))).toBe(true);
	});
	test("catch-up: Tue/Wed mornings also fire (missed Monday), Thu does not", () => {
		expect(digestDue(new Date("2026-12-08T13:00:00Z"))).toBe(true); // Tue 8:00 EST
		expect(digestDue(new Date("2026-12-09T14:30:00Z"))).toBe(true); // Wed 9:30 EST
		expect(digestDue(new Date("2026-12-10T13:00:00Z"))).toBe(false); // Thu 8:00 EST — week skipped
		expect(digestDue(new Date("2026-12-08T12:00:00Z"))).toBe(false); // Tue 7:00 EST
	});
	test("quiet on weekends", () => {
		expect(digestDue(new Date("2026-12-06T15:00:00Z"))).toBe(false);
	});
});

describe("weekLabel", () => {
	test("UTC-stable window label", () => {
		expect(weekLabel(SINCE, NOW)).toBe("Nov 30–Dec 7");
	});
});

describe("weekWindow", () => {
	test("identical across Mon/Tue/Wed catch-up runs — the claim is stable", () => {
		const mon = weekWindow(new Date("2026-12-07T13:00:00Z"));
		const tue = weekWindow(new Date("2026-12-08T14:30:00Z"));
		const wed = weekWindow(new Date("2026-12-09T15:00:00Z"));
		expect(tue.since).toEqual(mon.since);
		expect(wed.since).toEqual(mon.since);
		expect(mon.since.toISOString()).toBe("2026-11-30T00:00:00.000Z");
		expect(mon.end.toISOString()).toBe("2026-12-07T00:00:00.000Z");
		expect(weekLabel(mon.since, mon.end)).toBe("Nov 30–Dec 7");
		expect(weekLabel(tue.since, tue.end)).toBe(weekLabel(mon.since, mon.end));
	});
	test("a new week rolls the window forward", () => {
		const nextWeek = weekWindow(new Date("2026-12-14T13:00:00Z"));
		expect(nextWeek.since.toISOString()).toBe("2026-12-07T00:00:00.000Z");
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

describe("projectUpdateBody", () => {
	test("short strip body: sections, no count line, no portal link", () => {
		const body = projectUpdateBody([
			item(),
			item({ key: "DEL-13", title: "Cutover runbook", status: "in_progress", createdAt: SINCE }),
		]);
		expect(body).toContain("Shipped (1)");
		expect(body).toContain("- DEL-13 Cutover runbook — in progress");
		expect(body).not.toContain("deliverable");
		expect(body).not.toContain("basalt.ac/portal");
	});
});
