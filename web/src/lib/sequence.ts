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

/** The seeded default cadence: D0 call+voicemail+Email1 → D1 LI connect →
 *  D4 Email2 → D7 on-thread → D11 Email3 → D14 LI comment → D18 on-thread →
 *  D21 second call (optional Loom) → D28 quiet → D34 Email4 → D45 Email5 →
 *  monthly (last step repeats). Lives here so app code, the seed script and
 *  tests share one source. */
export const DEFAULT_TEMPLATE_NAME = "Plastics multi-touch";

export const DEFAULT_TEMPLATE_DESCRIPTION =
	"Plastics ICP cadence: D0 call+voicemail+Email1, D1 LI connect, D4 Email2, D7 on-thread, D11 Email3, D14 LI comment, D18 on-thread, D21 call 2 (optional Loom), D28 quiet, D34 Email4, D45 Email5, then monthly.";

export const DEFAULT_TEMPLATE_STEPS: SequenceTouch[] = [
	{ channel: "call", dayOffset: 0, subject: "Call 1", note: "Call 1 — try live first" },
	{ channel: "voicemail", dayOffset: 0, subject: "Voicemail", note: "Voicemail (same day, after the call)" },
	{ channel: "email", dayOffset: 0, subject: "Email 1", note: "Email 1 — value-led intro" },
	{ channel: "linkedin-connect", dayOffset: 1, subject: "LI connect", note: "Default invite, no note text" },
	{ channel: "email", dayOffset: 3, subject: "Email 2", note: "Email 2" },
	{ channel: "on-thread", dayOffset: 3, subject: "On-thread reply", note: "Reply on their thread" },
	{ channel: "email", dayOffset: 4, subject: "Email 3", note: "Email 3" },
	{ channel: "linkedin-comment", dayOffset: 3, subject: "LI comment", note: "Comment on a recent post" },
	{ channel: "on-thread", dayOffset: 4, subject: "On-thread reply 2", note: "Second on-thread reply" },
	{ channel: "call", dayOffset: 3, subject: "Call 2 (+Loom)", note: "Second call — record a Loom only if it's a second-call conversation" },
	{ channel: "quiet", dayOffset: 7, subject: "Quiet week", note: "Deliberate silence — no touch this week" },
	{ channel: "email", dayOffset: 6, subject: "Email 4", note: "Email 4" },
	{ channel: "email", dayOffset: 11, subject: "Email 5", note: "Email 5" },
	{ channel: "email", dayOffset: 30, subject: "Monthly check-in", note: "Monthly check-in (repeats)" },
];
