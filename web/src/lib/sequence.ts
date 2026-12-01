// Multi-touch sequence scheduling — pure decisions, no db/Solid imports so
// bun test can exercise it. A row on a template carries sequenceStep (1-based);
// completing a touch advances to the next step and re-stamps nextActionAt.
// The last step repeats (the monthly cadence) — a sequence never silently ends.
import type { SequenceTouch } from "~/db/schema";

export type TouchRef = { step: number; days: number; touch: SequenceTouch };

/** Starting a template: step 1, stamp now + steps[0].dayOffset. */
export function applyTouch(steps: SequenceTouch[]): TouchRef | null {
	if (!steps.length) return null;
	return { step: 1, days: steps[0]!.dayOffset, touch: steps[0]! };
}

/** Completing the touch at 1-based `step`: the next step (last repeats), the
 *  day offset to stamp nextActionAt with, and the touch it lands on.
 *  Returns null when there is no sequence to advance. */
export function advanceTouch(steps: SequenceTouch[], step: number): TouchRef | null {
	if (!steps.length || step < 1) return null;
	const nextIdx = Math.min(step, steps.length - 1); // 0-based: at step k → idx k
	return { step: nextIdx + 1, days: steps[nextIdx]!.dayOffset, touch: steps[nextIdx]! };
}

/** Cumulative day marker per step (D0, D1, D4 …) for display. */
export function dayMarkers(steps: SequenceTouch[]): number[] {
	let cum = 0;
	return steps.map((s) => (cum += s.dayOffset));
}

/** Card/table label for the touch at 1-based `step`: "D4 · email: Email 2".
 *  The final step reads "monthly" — it repeats forever. */
export function touchLabel(steps: SequenceTouch[], step: number): string {
	const t = steps[step - 1];
	if (!t) return "";
	const when = step === steps.length ? "monthly" : `D${dayMarkers(steps)[step - 1]}`;
	return `${when} · ${t.channel}${t.subject ? `: ${t.subject}` : ""}`;
}
