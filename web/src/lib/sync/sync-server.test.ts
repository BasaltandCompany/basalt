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

	test("funnel-run: accepts whitelisted fields, rejects bad status + non-whitelisted field", () => {
		expect(
			validateTx({
				...ok,
				kind: "funnel-run",
				changes: { status: { from: "open", to: "closed" }, closedAt: { from: null, to: new Date().toISOString() }, note: { from: null, to: "Sep pull" } },
			}),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "funnel-run", changes: { status: { from: "open", to: "shut" } } })).toMatch(/unknown status/);
		expect(validateTx({ ...ok, kind: "funnel-run", changes: { funnelId: { from: "x", to: "y" } } })).toMatch(/not writable/);
	});

	test("campaign/campaign-company: templates shape + row fields", () => {
		expect(
			validateTx({
				...ok,
				kind: "campaign",
				changes: { name: { from: "a", to: "b" }, templates: { from: [], to: [{ step: 1, subject: "s", body: "b" }] } },
			}),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "campaign", changes: { templates: { from: [], to: "nope" } } })).toMatch(/array/);
		expect(
			validateTx({ ...ok, kind: "campaign", changes: { templates: { from: [], to: [{ step: 0, subject: "s", body: "b" }] } } }),
		).toMatch(/positive whole/);
		expect(
			validateTx({ ...ok, kind: "campaign-company", changes: { sequenceStep: { from: 1, to: 2 }, nextSendAt: { from: null, to: "2026-12-09T10:00:00Z" } } }),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "campaign-company", changes: { sequenceStep: { from: 1, to: 0 } } })).toMatch(/positive whole/);
	});
	test("video: url required, prospectId uuid-or-null", () => {
		expect(validateTx({ ...ok, kind: "video", changes: { url: { from: "old", to: "https://x.mp4" }, description: { from: null, to: "plant tour" } } })).toBeNull();
		expect(validateTx({ ...ok, kind: "video", changes: { url: { from: "old", to: "  " } } })).toMatch(/url is required/);
		expect(validateTx({ ...ok, kind: "video", changes: { prospectId: { from: null, to: "nope" } } })).toMatch(/uuid/);
	});

	test("company/tool: name required, money + date checks", () => {
		expect(validateTx({ ...ok, kind: "company", changes: { name: { from: "a", to: "B Corp" }, aliases: { from: null, to: "[\"CDL\"]" } } })).toBeNull();
		expect(validateTx({ ...ok, kind: "company", changes: { name: { from: "a", to: " " } } })).toMatch(/name is required/);
		expect(
			validateTx({ ...ok, kind: "tool", changes: { monthlyCost: { from: 49, to: 0 }, cutoverDate: { from: null, to: "2026-12-01" }, clientVisible: { from: true, to: false } } }),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "tool", changes: { monthlyCost: { from: 49, to: -5 } } })).toMatch(/non-negative/);
		expect(validateTx({ ...ok, kind: "tool", changes: { cutoverDate: { from: null, to: "not-a-date" } } })).toMatch(/date string/);
	});

	test("person/person-email: email shape + member uuid", () => {
		expect(validateTx({ ...ok, kind: "person", changes: { name: { from: "a", to: "Eric" }, email: { from: "a@x.com", to: "b@x.com" }, isActive: { from: true, to: false } } })).toBeNull();
		expect(validateTx({ ...ok, kind: "person", changes: { email: { from: "a@x.com", to: "not-an-email" } } })).toMatch(/valid address/);
		expect(validateTx({ ...ok, kind: "person", changes: { name: { from: "a", to: "" } } })).toMatch(/name is required/);
		expect(
			validateTx({ ...ok, kind: "person-email", changes: { memberId: { from: "00000000-0000-0000-0000-000000000000", to: "00000000-0000-0000-0000-000000000001" }, email: { from: "x@y.com", to: "z@y.com" } } }),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "person-email", changes: { email: { from: "x@y.com", to: "bad" } } })).toMatch(/valid address/);
	});

	test("rejects malformed shapes", () => {
		expect(validateTx(null)).toMatch(/object/);
		expect(validateTx({ ...ok, id: "" })).toMatch(/tx.id/);
		expect(validateTx({ ...ok, rowId: "not-a-uuid" })).toMatch(/uuid/);
		expect(validateTx({ ...ok, op: "upsert" })).toMatch(/op/);
		expect(validateTx({ ...ok, changes: {} })).toMatch(/requires changes/);
		expect(validateTx({ ...ok, changes: { stage: { from: 1 } } })).toMatch(/"to"/);
	});

	test("quote/quote-item: money math fields, group vocab, uuid link", () => {
		expect(
			validateTx({ ...ok, kind: "quote", changes: { title: { from: "a", to: "BCW Quote" }, validDays: { from: 30, to: 45 }, quotedCapHours: { from: null, to: 120 }, startDate: { from: null, to: "2026-12-01" }, endDate: { from: null, to: null } } }),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "quote", changes: { validDays: { from: 30, to: 0 } } })).toMatch(/positive whole/);
		expect(validateTx({ ...ok, kind: "quote", changes: { quotedCapHours: { from: 10, to: -1 } } })).toMatch(/positive number or null/);
		expect(
			validateTx({ ...ok, kind: "quote-item", changes: { name: { from: "a", to: "Pipeline build" }, hours: { from: 0, to: 12 }, unitRate: { from: 0, to: 120 }, group: { from: "required", to: "optional" }, sortOrder: { from: 1, to: 2 } } }),
		).toBeNull();
		expect(validateTx({ ...ok, kind: "quote-item", changes: { hours: { from: 0, to: -2 } } })).toMatch(/non-negative/);
		expect(validateTx({ ...ok, kind: "quote-item", changes: { group: { from: "required", to: "bonus" } } })).toMatch(/unknown group/);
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
		const PARENT = "6c0a1bb4-2cd6-4f34-8e9a-4b5e4b6f1a77";
		expect(validateTx({ ...ok, kind: "issue", changes: { parentIssueId: { from: null, to: PARENT } } })).toBeNull();
		expect(validateTx({ ...ok, kind: "issue", changes: { parentIssueId: { from: PARENT, to: null } } })).toBeNull(); // detach
		expect(validateTx({ ...ok, kind: "issue", changes: { parentIssueId: { from: null, to: "not-a-uuid" } } })).toMatch(/parentIssueId must be a uuid/);
		expect(validateTx({ ...ok, kind: "issue", changes: { parentIssueId: { from: null, to: ok.rowId } } })).toMatch(/cannot be its own parent/);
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

	test("create requires a row id; create fields are whitelisted; secrets never creatable", () => {
		expect(validateTx({ ...ok, op: "create" })).toMatch(/row/);
		const uuid = "0f0e0d0c-0b0a-4948-8476-21143210fedc";
		expect(validateTx({ ...ok, op: "create", row: { id: uuid } })).toBeNull();
		// identity must line up: row.id required, uuid, and equal to rowId
		expect(validateTx({ ...ok, op: "create", row: { id: "not-a-uuid" } })).toMatch(/uuid row.id/);
		expect(validateTx({ ...ok, op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedd" } })).toMatch(/must equal rowId/);
		expect(validateTx({ ...ok, op: "delete", changes: undefined })).toBeNull();
		// credential material can never ride a create — whitelist enforcement
		expect(validateTx({ ...ok, op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc", keyHash: "forged", keyPrefix: "mc_x" } })).toMatch(/not creatable/);
		expect(validateTx({ ...ok, op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc", passwordHash: "x" } })).toMatch(/not creatable/);
		// legit create fields pass (owner-link FKs included)
		expect(
			validateTx({ ...ok, kind: "campaign-company", op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc", campaignId: "0f0e0d0c-0b0a-4948-8476-21143210fedd", companyName: "Acme", sequenceStep: 1 } }),
		).toBeNull();
		// revocation is irreversible
		expect(validateTx({ ...ok, kind: "api-key", changes: { revokedAt: { from: "2026-12-01", to: null } } })).toMatch(/irreversible/);
		// create-time FKs must be uuids — a bad string 500s the batch via DB FK
		expect(
			validateTx({ ...ok, kind: "campaign-company", op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc", campaignId: "not-a-uuid", companyName: "Acme" } }),
		).toMatch(/campaignId must be a uuid/);
		expect(
			validateTx({ ...ok, kind: "tool", op: "create", row: { id: "0f0e0d0c-0b0a-4948-8476-21143210fedc", companyId: "nope", name: "Zoom", monthlyCost: 10 } }),
		).toMatch(/companyId must be a uuid/);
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
