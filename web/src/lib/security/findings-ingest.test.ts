// Findings ingest: status transitions (pure) + payload contract. The DB
// apply itself needs Postgres; the transitions are where the week-over-week
// decisions live.
import { describe, expect, test } from "bun:test";
import { nextFindingStatus } from "./findings-ingest";

describe("nextFindingStatus", () => {
	test("a fingerprint never seen before lands as new", () => {
		expect(nextFindingStatus(null)).toBe("new");
	});
	test("live findings stay live", () => {
		expect(nextFindingStatus("new")).toBe("new");
		expect(nextFindingStatus("open")).toBe("open");
	});
	test("fixed flips back to open — reappearance means the fix regressed", () => {
		expect(nextFindingStatus("fixed")).toBe("open");
	});
	test("human decisions are sticky across scans", () => {
		expect(nextFindingStatus("accepted")).toBe("accepted");
		expect(nextFindingStatus("false_positive")).toBe("false_positive");
	});
});
