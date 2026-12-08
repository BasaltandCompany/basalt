import { test } from "bun:test";
import assert from "node:assert/strict";
import { advanceTouch, applyTouch, dayMarkers, touchLabel } from "./sequence";
import type { SequenceTouch } from "~/db/schema";

const steps: SequenceTouch[] = [
	{ channel: "call", dayOffset: 0, subject: "Call 1" },
	{ channel: "linkedin-connect", dayOffset: 1, subject: "LI connect" },
	{ channel: "email", dayOffset: 3, subject: "Email 2" },
	{ channel: "email", dayOffset: 30, subject: "Monthly check-in" },
];

test("apply stamps step 1 with its own offset (D0 lands today)", () => {
	const a = applyTouch(steps);
	assert.equal(a!.step, 1);
	assert.equal(a!.days, 0);
	assert.equal(a!.touch.channel, "call");
});

test("advance walks the cadence with relative day offsets", () => {
	assert.deepEqual(advanceTouch(steps, 1), { step: 2, days: 1, touch: steps[1] });
	assert.deepEqual(advanceTouch(steps, 2), { step: 3, days: 3, touch: steps[2] });
});

test("last step repeats monthly — never silently ends", () => {
	const a = advanceTouch(steps, 4);
	assert.equal(a!.step, 4);
	assert.equal(a!.days, 30);
	assert.equal(advanceTouch(steps, 99)!.step, 4);
});

test("no sequence or bogus step → null", () => {
	assert.equal(applyTouch([]), null);
	assert.equal(advanceTouch([], 1), null);
	assert.equal(advanceTouch(steps, 0), null);
});

test("labels: cumulative D markers, final step reads monthly", () => {
	assert.deepEqual(dayMarkers(steps), [0, 1, 4, 34]);
	assert.equal(touchLabel(steps, 1), "D0 · call: Call 1");
	assert.equal(touchLabel(steps, 3), "D4 · email: Email 2");
	assert.equal(touchLabel(steps, 4), "monthly · email: Monthly check-in");
	assert.equal(touchLabel(steps, 7), "");
});
