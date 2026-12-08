// Idempotent seed of the default multi-touch sequence template — the app also
// lazy-seeds it on first admin load (ensureDefaultSequenceTemplate), so this
// script is only for explicit runs (CI, ops). Reuses the shared constant.
//   DATABASE_URL=<db> bun scripts/seed-sequence-template.ts
import { db } from "~/db";
import { sequenceTemplates } from "~/db/schema";
import { DEFAULT_TEMPLATE_DESCRIPTION, DEFAULT_TEMPLATE_NAME, DEFAULT_TEMPLATE_STEPS } from "~/lib/sequence";

const [row] = await db
	.insert(sequenceTemplates)
	.values({ name: DEFAULT_TEMPLATE_NAME, description: DEFAULT_TEMPLATE_DESCRIPTION, steps: DEFAULT_TEMPLATE_STEPS })
	.onConflictDoUpdate({
		target: sequenceTemplates.name,
		set: { description: DEFAULT_TEMPLATE_DESCRIPTION, steps: DEFAULT_TEMPLATE_STEPS },
	})
	.returning({ id: sequenceTemplates.id });
console.log(`seeded "${DEFAULT_TEMPLATE_NAME}" (${row.id}), ${DEFAULT_TEMPLATE_STEPS.length} steps`);
process.exit(0);
