// Self-checks for the tx trust boundary (sync-server.validateTx — pure, no DB).
// Run: cd web && bun run test src/lib/sync/sync-server.test.ts
import { describe, expect, test } from "bun:test";
import { outreachProspects } from "~/db/schema";
import { reviveDateFields, validateTx } from "./sync-server";

const ok = {
	id: "tx-1",
	kind: "prospect",
	rowId: "0f0e0d0c-0b0a-4948-8476-21143210fedc",
	op: "update",
	changes: { stage: { from: "proposed", to: "sent" } },
};

describe("validateTx", () => {
	test("accepts a well-formed whitelisted update", () => {
		expect(validateTx(ok)).toBeNull();
		expect(
			validateTx({
				...ok,
				kind: "project",
				changes: { status: { from: "active", to: "paused" }, notes: { from: null, to: "x" } },
			}),
		).toBeNull();
	});

	test("rejects malformed shapes", () => {
		expect(validateTx(null)).toMatch(/object/);
		expect(validateTx({ ...ok, id: "" })).toMatch(/tx.id/);
		expect(validateTx({ ...ok, rowId: "not-a-uuid" })).toMatch(/uuid/);
		expect(validateTx({ ...ok, op: "upsert" })).toMatch(/op/);
		expect(validateTx({ ...ok, changes: {} })).toMatch(/requires changes/);
		expect(validateTx({ ...ok, changes: { stage: { from: 1 } } })).toMatch(/"to"/);
	});

	test("rejects unknown kinds and non-whitelisted fields", () => {
		expect(validateTx({ ...ok, kind: "nonsense" })).toMatch(/unknown kind/);
		expect(validateTx({ ...ok, kind: "email-thread" })).toMatch(/read-only/); // Gmail workflow kind
		expect(validateTx({ ...ok, kind: "email-draft" })).toMatch(/read-only/);
		// sequence templates are read-only over the tx API: every op rejected
		expect(validateTx({ ...ok, kind: "sequence-template" })).toMatch(/read-only/);
		expect(validateTx({ ...ok, kind: "sequence-template", op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc" } })).toMatch(/read-only/);
		expect(validateTx({ ...ok, kind: "sequence-template", op: "delete" })).toMatch(/read-only/);
		expect(validateTx({ ...ok, changes: { company: { from: 1, to: 2 } } })).toMatch(/not writable/);
		expect(
			validateTx({ ...ok, kind: "project", changes: { companyId: { from: "a", to: "b" } } }),
		).toMatch(/not writable/);
	});

	test("validates whitelisted values (stage/status vocabularies)", () => {
		expect(validateTx({ ...ok, changes: { stage: { from: "x", to: "nonsense" } } })).toMatch(/unknown stage/);
		expect(
			validateTx({ ...ok, kind: "project", changes: { status: { from: "active", to: "exploded" } } }),
		).toMatch(/unknown status/);
	});

	test("prospect table-edit fields: notes/sourceNote strings, nextActionAt date-or-null", () => {
		expect(
			validateTx({ ...ok, changes: { notes: { from: null, to: "invited 11/14" }, sourceNote: { from: null, to: "mep-madefit" } } }),
		).toBeNull();
		expect(validateTx({ ...ok, changes: { notes: { from: null, to: 42 } } })).toMatch(/notes must be a string/);
		expect(validateTx({ ...ok, changes: { sourceNote: { from: null, to: {} } } })).toMatch(/sourceNote must be a string/);
		expect(validateTx({ ...ok, changes: { nextActionAt: { from: null, to: new Date() } } })).toBeNull();
		expect(validateTx({ ...ok, changes: { nextActionAt: { from: null, to: null } } })).toBeNull();
		expect(validateTx({ ...ok, changes: { nextActionAt: { from: null, to: 7 } } })).toMatch(/nextActionAt must be a date/);
	});

	test("issue txs: whitelisted fields, status vocab, priority range", () => {
		expect(
			validateTx({ ...ok, kind: "issue", changes: { status: { from: "backlog", to: "in_progress" } } }),
		).toBeNull();
		expect(
			validateTx({ ...ok, kind: "issue", changes: { priority: { from: 0, to: 3 }, assignee: { from: null, to: "collin" } } }),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "issue", changes: { number: { from: 1, to: 2 } } })).toMatch(/not writable/);
		expect(validateTx({ ...ok, kind: "issue", changes: { status: { from: "backlog", to: "exploded" } } })).toMatch(/unknown status/);
		expect(validateTx({ ...ok, kind: "issue", changes: { priority: { from: 0, to: 9 } } })).toMatch(/priority must be 0-4/);
		expect(validateTx({ ...ok, kind: "issue", changes: { priority: { from: 0, to: 2.5 } } })).toMatch(/priority must be 0-4/);
	});

	test("proof txs cannot forge client responses, permission, or publication", () => {
		const proof = { ...ok, kind: "proof", changes: { baseline: { from: "", to: "20 minutes per form" } } };
		expect(validateTx(proof)).toBeNull();
		for (const field of ["testimonial", "feedback", "reviewerId", "approvedAt", "approvedDraft", "publicationScope", "publishedAt", "projectId"]) {
			expect(validateTx({ ...proof, changes: { [field]: { from: null, to: "forged" } } })).toMatch(/not writable/);
		}
		expect(validateTx({ ...proof, op: "create", row: { id: ok.rowId, approvedAt: "forged" } })).toMatch(/workflows/);
		expect(validateTx({ ...proof, op: "delete" })).toMatch(/workflows/);
		expect(validateTx({ ...proof, changes: { followUpOn: { from: null, to: "2026-02-30" } } })).toMatch(/date/);
		expect(validateTx({ ...proof, changes: { evidence: { from: "", to: {} } } })).toMatch(/text/);
	});

	test("create requires a row id; delete needs nothing more", () => {
		expect(validateTx({ ...ok, op: "create" })).toMatch(/row.id/);
		expect(validateTx({ ...ok, op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc" } })).toBeNull();
		expect(validateTx({ ...ok, op: "delete", changes: undefined })).toBeNull();
	});

	test("sequence fields validate on prospect", () => {
		expect(
			validateTx({
				...ok,
				changes: {
					sequenceTemplateId: { from: null, to: "0f0e0d0c-0b0a-4948-8476-21143210fedc" },
					sequenceStep: { from: null, to: 3 },
					nextActionNote: { from: null, to: "Email 2" },
				},
			}),
		).toBeNull();
		expect(validateTx({ ...ok, changes: { sequenceStep: { from: 1, to: 0 } } })).toMatch(/positive integer/);
		expect(validateTx({ ...ok, changes: { sequenceStep: { from: 1, to: 1.5 } } })).toMatch(/positive integer/);
		expect(validateTx({ ...ok, changes: { sequenceTemplateId: { from: null, to: "nope" } } })).toMatch(/uuid/);
	});

	test("reviveDateFields converts ISO strings on date columns only", () => {
		const out = reviveDateFields(outreachProspects, {
			nextActionAt: "2026-12-05T09:00:00.000Z",
			notes: "plain text",
			stage: null,
		});
		expect(out.nextActionAt).toBeInstanceOf(Date);
		expect((out.nextActionAt as Date).toISOString()).toBe("2026-12-05T09:00:00.000Z");
		expect(out.notes).toBe("plain text");
		expect(out.stage).toBeNull();
	});
});
