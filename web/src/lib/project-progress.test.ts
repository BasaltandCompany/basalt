import { describe, expect, test } from "bun:test";
import { projectProgress } from "./project-progress";
import type { DeliverableStatus } from "~/db/schema";

const d = (status: DeliverableStatus) => ({ status });

describe("projectProgress", () => {
	test("empty list → percent 0, total 0 (UI hides tracker)", () => {
		expect(projectProgress([])).toEqual({ percent: 0, completed: 0, total: 0, blocked: 0 });
	});

	test("weights: 2 completed + 1 in_progress + 1 planned of 4 → 63%", () => {
		const p = projectProgress([d("completed"), d("completed"), d("in_progress"), d("planned")]);
		expect(p.percent).toBe(63); // (1 + 1 + 0.5 + 0) / 4 = 62.5 → rounds to 63
		expect(p.completed).toBe(2);
		expect(p.total).toBe(4);
	});

	test("review weighs 0.75, blocked weighs 0 but is counted", () => {
		const p = projectProgress([d("review"), d("blocked"), d("blocked")]);
		expect(p.percent).toBe(25); // 0.75 / 3
		expect(p.blocked).toBe(2);
	});

	test("all completed → 100%", () => {
		expect(projectProgress([d("completed"), d("completed")]).percent).toBe(100);
	});

	test("unknown status (defensive) weighs 0 without throwing", () => {
		const p = projectProgress([{ status: "bogus" as DeliverableStatus }]);
		expect(p.percent).toBe(0);
		expect(p.total).toBe(1);
	});
});
