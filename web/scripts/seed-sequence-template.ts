// Idempotent seed of the default multi-touch sequence template ("Plastics
// multi-touch"). Offsets are days AFTER the previous touch completes; the last
// step repeats monthly — advancing past it re-stamps +30d forever.
//   DATABASE_URL=<db> bun scripts/seed-sequence-template.ts
import { db } from "~/db";
import { sequenceTemplates, type SequenceTouch } from "~/db/schema";

// D0 call+voicemail+Email1 → D1 LI connect → D4 Email2 → D7 on-thread →
// D11 Email3 → D14 LI comment → D18 on-thread → D21 call 2 (optional Loom) →
// D28 quiet → D34 Email4 → D45 Email5 → monthly.
const STEPS: SequenceTouch[] = [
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

const DESCRIPTION =
	"Plastics ICP cadence: D0 call+voicemail+Email1, D1 LI connect, D4 Email2, D7 on-thread, D11 Email3, D14 LI comment, D18 on-thread, D21 call 2 (optional Loom), D28 quiet, D34 Email4, D45 Email5, then monthly.";

const [row] = await db
	.insert(sequenceTemplates)
	.values({ name: "Plastics multi-touch", description: DESCRIPTION, steps: STEPS })
	.onConflictDoUpdate({
		target: sequenceTemplates.name,
		set: { description: DESCRIPTION, steps: STEPS },
	})
	.returning({ id: sequenceTemplates.id });
console.log(`seeded "Plastics multi-touch" (${row.id}), ${STEPS.length} steps`);
process.exit(0);
