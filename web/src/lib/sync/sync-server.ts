// Sync engine — server side. Kind→table map (the read side feeds /api/sync's
// row fetch; the write whitelist guards /api/tx). Kinds are registry kinds —
// adding a component to the registry + one entry here gives it sync presence.
//
// whitelist: null = read-only over the tx API. Mutations for that kind are
// workflows with side effects and stay on their endpoints — email threads
// mirror Gmail (archive/spam push labels), drafts autosave through the
// versioned PUT. This is the trust boundary: /api/tx applies ONLY whitelisted
// fields on whitelisted kinds.
import { eq, inArray } from "drizzle-orm";
import { getTableName, getTableColumns } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "~/db";
import { campaignCompanies, campaigns, clientMemberEmails, clientMembers, companies, docs, emailOutbox, emailThreads, funnelRuns, ISSUE_STATUSES, issues, OUTREACH_STAGES, outreachProspects, projectStatus, projects, projectProofs, prompts, quoteItems, quotes, REVIEWER_FINDING_STATUSES, SECURITY_FINDING_STATUSES, secureShares, apiKeys, agentRuns, timeEntries, securityFindings, reviewerFindings, users, savedSearches, sequenceTemplates, tools, videos } from "~/db/schema";
import { PROOF_FIELDS, proofFieldError } from "~/lib/proof";
import { logIssueEvents } from "~/lib/issue-events";
import { validateParentLink } from "~/lib/issue-parents";

export type WireTx = {
	id: string;
	kind: string;
	rowId: string;
	op: "update" | "create" | "delete";
	changes?: Record<string, { from: unknown; to: unknown }>;
	row?: Record<string, unknown>;
};

// omit = secret columns pruned from the /api/sync read feed — the pool never
// needs credential material (hashes, DEKs), so it never crosses the wire.
export const SYNC_KINDS: Record<string, { table: PgTable; whitelist: readonly string[] | null; omit?: readonly string[] }> = {
	"email-thread": { table: emailThreads, whitelist: null },
	"email-draft": { table: emailOutbox, whitelist: null },
	prospect: { table: outreachProspects, whitelist: ["stage", "nextActionAt", "nextActionNote", "notes", "sourceNote", "sequenceTemplateId", "sequenceStep"] },
	// templates are seeded (scripts/seed-sequence-template.ts) and edited rarely —
	// read-only over the tx API: validateTx rejects every op for null-whitelist
	// kinds, and applyTxs enforces the same rule (engine doesn't trust callers).
	// Editing is a future admin surface.
	"sequence-template": { table: sequenceTemplates, whitelist: null },
	proof: { table: projectProofs, whitelist: PROOF_FIELDS },
	project: {
		table: projects,
		whitelist: ["name", "status", "startDate", "endDate", "notes", "hourlyRate", "fixedPrice", "monthlyCapHours"],
	},
	issue: {
		table: issues,
		whitelist: ["status", "priority", "assignee", "title", "description", "projectId", "parentIssueId"],
	},
	"funnel-run": { table: funnelRuns, whitelist: ["source", "status", "note", "closedAt"] },
	campaign: { table: campaigns, whitelist: ["name", "description", "templates"] },
	"campaign-company": { table: campaignCompanies, whitelist: ["companyName", "contactEmail", "sequenceStep", "nextSendAt", "nextEmailNote", "campaignId"] },
	// title/description/url/prospectId only — watch telemetry (status, counts,
	// timestamps) is beacon-written server-side and rides the read feed, never
	// the tx API
	video: { table: videos, whitelist: ["title", "description", "url", "prospectId"] },
	"person": { table: clientMembers, whitelist: ["name", "email", "isActive"], omit: ["passwordHash"] },
	"person-email": { table: clientMemberEmails, whitelist: ["memberId", "email"] },
	// Wave 2 rule: the Lexical/Loro editor + publish/schedule flows keep their own
	// write paths — txs cover row-level fields only (title/status/genre/comment).
	company: { table: companies, whitelist: ["name", "aliases"] },
	tool: { table: tools, whitelist: ["name", "monthlyCost", "cutoverDate", "notes", "clientVisible", "companyId"] },
	doc: { table: docs, whitelist: ["title", "status", "genre", "firstComment"] },
	// Wave 3 (money): line items + quote metadata as txs — totals recompute
	// optimistically client-side, authoritatively server-side. Status moves
	// (send/accept/sign) stay actions: they snapshot versions and email.
	quote: { table: quotes, whitelist: ["title", "validDays", "quotedCapHours", "startDate", "endDate"] },
	"quote-item": { table: quoteItems, whitelist: ["quoteId", "sortOrder", "group", "name", "detail", "hours", "unitRate"] },
	"secure-share": { table: secureShares, whitelist: ["title", "note", "status", "expiresAt"], omit: ["wrappedDek"] },
	// keyHash/keyPrefix are auth secrets — never writable over the tx API.
	"api-key": { table: apiKeys, whitelist: ["label", "revokedAt", "memberId"], omit: ["keyHash"] },
	"agent-run": { table: agentRuns, whitelist: ["assignee", "status"] },
	"time-entry": { table: timeEntries, whitelist: ["projectId", "deliverableId", "quoteItemId", "entryDate", "hours", "description", "billable"] },
	"security-finding": { table: securityFindings, whitelist: ["status", "resolvedAt"] },
	"pr-finding": { table: reviewerFindings, whitelist: ["status"] },
	"user": { table: users, whitelist: ["name", "kind", "active"] },
	"saved-search": { table: savedSearches, whitelist: ["name", "filters", "enabled", "intervalDays", "maxPages"] },
	// opens/copies are beacon-written server-side — ride the read feed, never the tx API
	prompt: { table: prompts, whitelist: ["title", "body"], omit: ["opens", "copies"] },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGE_SET: Set<string> = new Set(OUTREACH_STAGES);
const PROJECT_STATUS_SET: Set<string> = new Set(projectStatus.enumValues);
const SECURITY_STATUSES: Set<string> = new Set(SECURITY_FINDING_STATUSES);
const REVIEWER_STATUSES: Set<string> = new Set(REVIEWER_FINDING_STATUSES);
const DOC_STATUS_SET: Set<string> = new Set(["draft", "final", "scheduled", "publishing", "published", "failed"]);
const ISSUE_STATUS_SET: Set<string> = new Set(ISSUE_STATUSES);
const FUNNEL_RUN_STATUS_SET: Set<string> = new Set(["open", "closed"]);

/** Pure trust-boundary check for one wire tx — error string or null. No DB. */
export function validateTx(input: unknown): string | null {
	if (typeof input !== "object" || input === null) return "tx must be an object";
	const tx = input as Partial<WireTx>;
	if (typeof tx.id !== "string" || !tx.id) return "tx.id required";
	if (typeof tx.rowId !== "string" || !UUID_RE.test(tx.rowId)) return "tx.rowId must be a uuid";
	const def = SYNC_KINDS[tx.kind ?? ""];
	if (!def) return `unknown kind: ${tx.kind}`;
	if (tx.op !== "update" && tx.op !== "create" && tx.op !== "delete") return `unknown op: ${tx.op}`;
	if (def.whitelist === null) return `kind ${tx.kind} is read-only over the tx API (workflow)`;
	if (tx.kind === "proof" && tx.op !== "update") return "Proof creation and consent are workflows.";
	if (tx.op === "create") {
		// The create row is attacker-supplied input like anything else — field
		// set is whitelisted (id + whitelist), then the same value checks run.
		// Identity must line up too: row.id is required and must equal rowId,
			// or the pool's optimistic row and the inserted row diverge.
			const row = tx.row as Record<string, unknown>;
			if (typeof row !== "object" || row === null || typeof row.id !== "string" || !UUID_RE.test(row.id)) return "create requires a uuid row.id";
			if (row.id !== tx.rowId) return "row.id must equal rowId";
			for (const k of Object.keys(row)) {
			if (k !== "id" && !def.whitelist.includes(k)) return `field ${k} not creatable on ${tx.kind}`;
		}
		const synth = Object.fromEntries(Object.keys(row).filter((k) => k !== "id").map((k) => [k, { from: null, to: row[k] }]));
		tx.changes = synth;
	}
	if (tx.op === "update" || tx.op === "create") {
		const changes = (tx.changes ?? {}) as Record<string, { to: unknown }>;
		if (tx.op === "update" && !Object.keys(changes).length) return "update requires changes";
		for (const [field, change] of Object.entries(changes)) {
			if (!def.whitelist.includes(field)) return `field ${field} not writable on ${tx.kind}`;
			if (typeof change !== "object" || change === null || !("to" in change)) return `change for ${field} missing "to"`;
			if (tx.kind === "proof") {
				const error = proofFieldError(field, change.to);
				if (error) return error;
			}
		}
		if (tx.kind === "prospect") {
			const stage = changes.stage?.to;
			if (stage !== undefined && (typeof stage !== "string" || !STAGE_SET.has(stage))) return `unknown stage: ${String(stage)}`;
			for (const f of ["notes", "sourceNote", "nextActionNote"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && typeof v !== "string") return `${f} must be a string`;
			}
			const next = changes.nextActionAt?.to;
			if (next !== undefined && next !== null && typeof next !== "string" && !(next instanceof Date))
				return `nextActionAt must be a date: ${String(next)}`;
			const tplId = changes.sequenceTemplateId?.to;
			if (tplId !== undefined && tplId !== null && (typeof tplId !== "string" || !UUID_RE.test(tplId)))
				return `sequenceTemplateId must be a uuid: ${String(tplId)}`;
			const step = changes.sequenceStep?.to;
			if (step !== undefined && step !== null && (typeof step !== "number" || !Number.isInteger(step) || step < 1))
				return `sequenceStep must be a positive integer: ${String(step)}`;
		}
		if (tx.kind === "project") {
			const status = changes.status?.to;
			if (status !== undefined && (typeof status !== "string" || !PROJECT_STATUS_SET.has(status))) return `unknown status: ${String(status)}`;
		}
		if (tx.kind === "issue") {
			const status = changes.status?.to;
			if (status !== undefined && (typeof status !== "string" || !ISSUE_STATUS_SET.has(status))) return `unknown status: ${String(status)}`;
			const priority = changes.priority?.to;
			if (priority !== undefined && (typeof priority !== "number" || !Number.isInteger(priority) || priority < 0 || priority > 4))
				return `priority must be 0-4: ${String(priority)}`;
			const parent = changes.parentIssueId?.to;
			if (parent !== undefined && parent !== null && (typeof parent !== "string" || !UUID_RE.test(parent)))
				return `parentIssueId must be a uuid: ${String(parent)}`;
			if (parent === tx.rowId) return "an issue cannot be its own parent";
		}
		if (tx.kind === "funnel-run") {
			const status = changes.status?.to;
			if (status !== undefined && (typeof status !== "string" || !FUNNEL_RUN_STATUS_SET.has(status))) return `unknown status: ${String(status)}`;
			for (const f of ["note", "source"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && typeof v !== "string") return `${f} must be a string`;
			}
		}
		if (tx.kind === "campaign") {
			const tpl = changes.templates?.to;
			if (tpl !== undefined) {
				if (!Array.isArray(tpl)) return "templates must be an array of touches";
				for (const t of tpl as unknown[]) {
					const touch = t as { step?: unknown; subject?: unknown; body?: unknown };
					if (!Number.isInteger(touch.step) || (touch.step as number) < 1) return "touch step must be a positive whole number";
					if (typeof touch.subject !== "string" || !touch.subject.trim() || typeof touch.body !== "string" || !touch.body.trim())
						return "every touch needs subject and body";
				}
			}
		}
		if (tx.kind === "campaign-company") {
			const step = changes.sequenceStep?.to;
			if (step !== undefined && (!Number.isInteger(step) || (step as number) < 1)) return "sequenceStep must be a positive whole number";
			for (const f of ["companyName", "contactEmail", "nextEmailNote"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && typeof v !== "string") return `${f} must be a string`;
			}
			const send = changes.nextSendAt?.to;
			if (send !== undefined && send !== null && typeof send !== "string") return "nextSendAt must be a date string";
		}
		if (tx.kind === "agent-run") {
			const st = changes.status?.to;
			if (st !== undefined && !["proposed", "confirmed", "dismissed"].includes(String(st))) return `unknown agent-run status: ${String(st)}`;
		}
		if (tx.kind === "security-finding") {
			const st = changes.status?.to;
			if (st !== undefined && !SECURITY_STATUSES.has(String(st))) return `unknown finding status: ${String(st)}`;
		}
		if (tx.kind === "pr-finding") {
			const st = changes.status?.to;
			if (st !== undefined && !REVIEWER_STATUSES.has(String(st))) return `unknown finding status: ${String(st)}`;
		}
		if (tx.kind === "user") {
			for (const f of ["name", "kind"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && (typeof v !== "string" || !v.trim())) return `${f} is required`;
			}
			const a = changes.active?.to;
			if (a !== undefined && typeof a !== "boolean") return "active must be a boolean";
		}
		if (tx.kind === "time-entry") {
			const h = changes.hours?.to;
			if (h !== undefined && (typeof h !== "number" || !Number.isFinite(h) || h <= 0)) return "hours must be a positive number";
			const pid = changes.projectId?.to;
			if (pid !== undefined && (typeof pid !== "string" || !UUID_RE.test(pid))) return "projectId must be a uuid";
			for (const f of ["deliverableId", "quoteItemId"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && (typeof v !== "string" || !UUID_RE.test(v))) return `${f} must be a uuid or null`;
			}
			const d = changes.entryDate?.to;
			if (d !== undefined && (typeof d !== "string" || Number.isNaN(Date.parse(d)))) return "entryDate must be a date string";
			const b = changes.billable?.to;
			if (b !== undefined && typeof b !== "boolean") return "billable must be a boolean";
		}
		if (tx.kind === "saved-search") {
			for (const f of ["intervalDays", "maxPages"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && (!Number.isInteger(v) || (v as number) < 1)) return `${f} must be a positive whole number`;
			}
			const en = changes.enabled?.to;
			if (en !== undefined && typeof en !== "boolean") return "enabled must be a boolean";
			const nm = changes.name?.to;
			if (nm !== undefined && (typeof nm !== "string" || !nm.trim())) return "name is required";
		}
		if (tx.kind === "api-key" && changes.revokedAt?.to === null) return "revocation is irreversible — delete the key instead";
		if (tx.kind === "tool") {
			const cid = changes.companyId?.to;
			if (cid !== undefined && (typeof cid !== "string" || !UUID_RE.test(cid))) return "companyId must be a uuid";
		}
		if (tx.kind === "campaign-company") {
			const cid = changes.campaignId?.to;
			if (cid !== undefined && (typeof cid !== "string" || !UUID_RE.test(cid))) return "campaignId must be a uuid";
		}
		if (tx.kind === "video") {
			const url = changes.url?.to;
			if (url !== undefined && (typeof url !== "string" || !url.trim())) return "url is required";
			for (const f of ["title", "description"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && typeof v !== "string") return `${f} must be a string`;
			}
			const pid = changes.prospectId?.to;
			if (pid !== undefined && pid !== null && (typeof pid !== "string" || !UUID_RE.test(pid))) return "prospectId must be a uuid";
		}

		if (tx.kind === "company") {
			const name = changes.name?.to;
			if (name !== undefined && (typeof name !== "string" || !name.trim())) return "name is required";
			const al = changes.aliases?.to;
			if (al !== undefined && al !== null && typeof al !== "string") return "aliases must be a JSON string or null";
		}
		if (tx.kind === "tool") {
			const cost = changes.monthlyCost?.to;
			if (cost !== undefined && (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0)) return "monthlyCost must be a non-negative number";
			const cut = changes.cutoverDate?.to;
			if (cut !== undefined && cut !== null && (typeof cut !== "string" || Number.isNaN(Date.parse(cut)))) return "cutoverDate must be a date string";
			const cv = changes.clientVisible?.to;
			if (cv !== undefined && typeof cv !== "boolean") return "clientVisible must be a boolean";
		}
		if (tx.kind === "doc") {
			const status = changes.status?.to;
			if (status !== undefined && (typeof status !== "string" || !DOC_STATUS_SET.has(status))) return `unknown doc status: ${String(status)}`;
			for (const f of ["title", "genre", "firstComment"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && typeof v !== "string") return `${f} must be a string`;
			}
			const title = changes.title?.to;
			if (title !== undefined && (typeof title !== "string" || !title.trim())) return "title is required";
		}
		if (tx.kind === "quote") {
			const vd = changes.validDays?.to;
			if (vd !== undefined && (!Number.isInteger(vd) || (vd as number) < 1)) return "validDays must be a positive whole number";
			const cap = changes.quotedCapHours?.to;
			if (cap !== undefined && cap !== null && (!Number.isFinite(cap) || (cap as number) <= 0)) return "quotedCapHours must be a positive number or null";
			for (const f of ["startDate", "endDate"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && v !== null && (typeof v !== "string" || Number.isNaN(Date.parse(v)))) return `${f} must be a date string or null`;
			}
			const title = changes.title?.to;
			if (title !== undefined && (typeof title !== "string" || !title.trim())) return "title is required";
		}
		if (tx.kind === "quote-item") {
			const group = changes.group?.to;
			if (group !== undefined && group !== "required" && group !== "optional") return `unknown group: ${String(group)}`;
			const name = changes.name?.to;
			if (name !== undefined && (typeof name !== "string" || !name.trim())) return "name is required";
			for (const f of ["hours", "unitRate"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) return `${f} must be a non-negative number`;
			}
			const so = changes.sortOrder?.to;
			if (so !== undefined && (!Number.isInteger(so) || (so as number) < 0)) return "sortOrder must be a non-negative whole number";
			const qid = changes.quoteId?.to;
			if (qid !== undefined && (typeof qid !== "string" || !UUID_RE.test(qid))) return "quoteId must be a uuid";
		}
		if (tx.kind === "person") {
			const email = changes.email?.to;
			if (email !== undefined && (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return "email must be a valid address";
			for (const f of ["name"] as const) {
				const v = changes[f]?.to;
				if (v !== undefined && (typeof v !== "string" || !v.trim())) return "name is required";
			}
			const ia = changes.isActive?.to;
			if (ia !== undefined && typeof ia !== "boolean") return "isActive must be a boolean";
		}
		if (tx.kind === "person-email") {
			const email = changes.email?.to;
			if (email !== undefined && (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return "email must be a valid address";
			const mid = changes.memberId?.to;
			if (mid !== undefined && (typeof mid !== "string" || !UUID_RE.test(mid))) return "memberId must be a uuid";
		}


	}
	// delete: nothing more to check — delete-if-exists by uuid; create's row.id
	// + field whitelist were checked before the value pass
	return null;
}


/** JSON txs arrive with dates as ISO strings; drizzle timestamp/date columns
 *  (mode "date") need Date instances — before this, ANY tx touching a date
 *  field 500'd with "toISOString is not a function". Revive per column type,
 *  one generic place, so every kind gets it. */
export function reviveDateFields(table: PgTable, row: Record<string, unknown>): Record<string, unknown> {
	const cols = getTableColumns(table) as Record<string, { dataType?: string }>;
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(row)) {
		out[k] = cols[k]?.dataType === "date" && typeof v === "string" ? new Date(v) : v;
	}
	return out;
}

/** Apply validated txs inside ONE database transaction. Idempotent by
 *  construction: update = set values; create = insert-or-ignore (client
 *  supplied uuid — a replayed create can't duplicate); delete = no-op when
 *  gone. change_events triggers fire per row, so every other client sees the
 *  batch through its next poll. */
export async function applyTxs(
	txs: WireTx[],
): Promise<{ results: { id: string; ok: boolean; error?: string; row?: Record<string, unknown> }[] }> {
	const results: { id: string; ok: boolean; error?: string; row?: Record<string, unknown> }[] = [];
	await db.transaction(async (txdb) => {
		for (const tx of txs) {
			// belt-and-suspenders with validateTx: null-whitelist kinds are
			// read-only over the tx API — enforced here too so the invariant
			// holds even for a caller that skipped validation
			if (SYNC_KINDS[tx.kind]?.whitelist === null) {
				results.push({ id: tx.id, ok: false, error: `kind ${tx.kind} is read-only over the tx API (workflow)` });
				continue;
			}
			// biome-ignore lint/suspicious/noExplicitAny: generic registry tables —
			// drizzle's column access on PgTable needs the cast
			const table = SYNC_KINDS[tx.kind].table as any;
			// depth-1 sub-issues (ISS-187): a tx that sets parentIssueId must pass
			// the shared parent rule — parent exists, isn't self, isn't a sub-issue.
			// Shape checks live in validateTx; this is the db-bound half.
			if (tx.kind === "issue") {
				const parent = tx.op === "update" ? tx.changes?.parentIssueId?.to : (tx.row as Record<string, unknown> | undefined)?.parentIssueId;
				if (parent != null) {
					const error = await validateParentLink(tx.rowId, String(parent), txdb as unknown as typeof db);
					if (error) {
						results.push({ id: tx.id, ok: false, error });
						continue;
					}
				}
			}
			if (tx.op === "update") {
				const set: Record<string, unknown> = {};
				for (const [field, change] of Object.entries(tx.changes ?? {})) set[field] = change.to;
				// A changed claim or evidence needs a fresh deliberate publication.
				if (tx.kind === "proof" && Object.keys(set).some((field) => field !== "followUpOn")) set.publishedAt = null;
				await txdb.update(table).set(reviveDateFields(table, set)).where(eq(table.id, tx.rowId));
			} else if (tx.op === "create") {
				// belt-and-suspenders with validateTx: only whitelisted fields (+ id)
				// reach the insert, even for a caller that skipped validation
				const wl = SYNC_KINDS[tx.kind].whitelist ?? [];
				const safeRow = Object.fromEntries(Object.entries(tx.row ?? {}).filter(([k]) => k === "id" || wl.includes(k)));
				safeRow.id = tx.rowId; // insert under the tx's identity, always
				await txdb.insert(table).values(reviveDateFields(table, safeRow)).onConflictDoNothing({ target: table.id });
			} else {
				await txdb.delete(table).where(eq(table.id, tx.rowId));
			}
			const [row] = await txdb.select().from(table).where(eq(table.id, tx.rowId));
			// the echo must respect omit[] like the read feed does — a full-row
				// response would re-expose the secret columns /api/sync prunes
				const omit = SYNC_KINDS[tx.kind].omit;
				if (row && omit?.length) {
					for (const k of omit) delete (row as Record<string, unknown>)[k];
				}
				results.push({ id: tx.id, ok: true, ...(row ? { row: row as Record<string, unknown> } : {}) });
		}
	});
	// Issue activity: field moves land as events after the tx commits — only for
	// txs that actually applied (a rejected/failed change must not feed the feed).
	// Actor is null — /api/tx is the signed-in admin (solo shop).
	const applied = new Map(results.map((r) => [r.id, r.ok]));
	await logIssueEvents(
		txs.flatMap((tx) => {
			if (tx.kind !== "issue" || tx.op !== "update" || applied.get(tx.id) !== true) return [];
			return (["status", "priority", "assignee"] as const).flatMap((field) => {
				const change = tx.changes?.[field];
				if (!change) return [];
				return [{
					issueId: tx.rowId,
					actor: null,
					type: field as "status" | "priority" | "assignee",
					fromValue: change.from == null ? null : String(change.from),
					toValue: change.to == null ? null : String(change.to),
				}];
			});
		}),
	);
	return { results };
}

/** table name → kinds (events carry raw table names; one table can back more
 *  than one kind — meetings are documents rows). /api/sync intersects this
 *  with the client's subscribed kinds before fetching rows. */
export function kindsForTable(tableName: string, subscribed: Set<string>): string[] {
	const kinds: string[] = [];
	for (const [kind, def] of Object.entries(SYNC_KINDS)) {
		if (subscribed.has(kind) && getTableName(def.table) === tableName) kinds.push(kind);
	}
	return kinds;
}

export async function fetchRowsForKinds(kind: string, rowIds: string[]): Promise<Record<string, unknown>[]> {
	const def = SYNC_KINDS[kind];
	// biome-ignore lint/suspicious/noExplicitAny: generic registry table column access
	const t = def.table as any;
	if (!def.omit?.length) {
		return db.select().from(def.table).where(inArray(t.id, rowIds)) as unknown as Promise<Record<string, unknown>[]>;
	}
	// prune secret columns (password/key hashes, wrapped DEKs) from the feed
	const cols = { ...getTableColumns(def.table) };
	for (const k of def.omit) delete cols[k];
	return db.select(cols).from(def.table).where(inArray(t.id, rowIds)) as unknown as Promise<Record<string, unknown>[]>;
}
