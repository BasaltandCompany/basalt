// Weighted project progress for the client tracker. Pure module — no db,
// no solid — so bun test exercises it directly.
import type { DeliverableStatus } from "~/db/schema";

export const DELIVERABLE_WEIGHTS: Record<DeliverableStatus, number> = {
	planned: 0,
	in_progress: 0.5,
	review: 0.75,
	completed: 1,
	blocked: 0,
};

export type ProjectProgress = {
	/** 0–100, rounded. 0 when there are no deliverables (UI hides the tracker). */
	percent: number;
	completed: number;
	total: number;
	blocked: number;
};

export function projectProgress(rows: { status: DeliverableStatus }[]): ProjectProgress {
	const total = rows.length;
	if (total === 0) return { percent: 0, completed: 0, total: 0, blocked: 0 };
	const sum = rows.reduce((s, r) => s + (DELIVERABLE_WEIGHTS[r.status] ?? 0), 0);
	return {
		percent: Math.round((100 * sum) / total),
		completed: rows.filter((r) => r.status === "completed").length,
		total,
		blocked: rows.filter((r) => r.status === "blocked").length,
	};
}
