// Structural contract tests for the brain MCP fixes from ASPTR-233.
// The route file is db-bound, so these assert the published contracts by
// reading the source — schema fields, guard order, and effect placement that
// pure-helper tests can't see. If one fails, the agent-facing contract broke.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { issueNumber } from "./issue-key";

const root = join(import.meta.dir, "..", "..");
// the route + the extracted catalog: case bodies live in the route, tool
// definitions (descriptions/schemas) live in src/lib/brain-mcp/tool-catalog.ts
const route = readFileSync(join(root, "src/routes/api/brain-mcp.ts"), "utf8") + "\n" + readFileSync(join(root, "src/lib/brain-mcp/tool-catalog.ts"), "utf8");
const outbox = readFileSync(join(root, "src/lib/email-outbox.ts"), "utf8");
const stages = readFileSync(join(root, "src/lib/funnel-stages.ts"), "utf8");
const registry = readFileSync(join(root, "src/registry/registry.ts"), "utf8");
const mentions = readFileSync(join(root, "src/lib/entity-links.ts"), "utf8");
const workspace = readFileSync(join(root, "src/lib/brain/workspace-search.ts"), "utf8");
const docsLib = readFileSync(join(root, "src/lib/docs.ts"), "utf8");
const crdtLib = readFileSync(join(root, "src/lib/crdt-text-db.ts"), "utf8");

test("ISS keys are exact positive integers, not prefix or unsafe-number matches", () => {
	expect(issueNumber(" iss-6 ")).toBe(6);
	expect(issueNumber("ISS-180")).toBe(180);
	for (const bad of ["ISS-18x", "ISS-018", "ISS-0", "ISS--6", "ISS-6-foo", "ISS-9007199254740992"]) {
		expect(issueNumber(bad)).toBeNull();
	}
});

test("issue lookup preserves canonical UUIDs and returns its complete description", () => {
	expect(registry).toContain("where(eq(issues.number, number))");
	expect(registry).toContain("cardFromRow(issue as AnyComponentDefinition, row)");
	const nr = route.slice(route.indexOf("const isNamedRead"), route.indexOf('case "get_person"'));
	expect(nr).toContain("resolveIssueId(inputId)");
	// the full-description exception lives in the shared projectRow
	expect(route).toContain('kind === "issue" && k === "description"');
	expect(registry).toContain("all: [...ISSUE_STATUSES]");
	for (const tool of ["update_issue", "add_issue_comment"]) {
		expect(route.slice(route.indexOf(`case "${tool}"`))).toContain("resolveIssueId(String(toolArgs.issue_id");
	}
});

test("a named read is generated per registered kind and sensitive fields never ride a named read", () => {
	const named = registry.slice(registry.indexOf("export function namedReadTools"), registry.indexOf("// ── Row loading + cards"));
	expect(named).toContain('name: `get_${d.kind.replaceAll("-", "_")}`');
	expect(named).toContain('d.kind === "issue" ? "row id (uuid) or its ISS-<n> key"');
	expect(named).toContain('d.kind === "short-link" ? "its slug');
	const omit = registry.slice(registry.indexOf("export const NAMED_READ_OMIT"), registry.indexOf("export type NamedReadTool"));
	expect(omit).toContain('"secure-share": ["token", "wrappedDek"]');
	expect(omit).toContain('meeting: ["transcriptJson"]');
	const routeList = route.slice(route.indexOf('case "tools/list"'), route.indexOf('case "tools/call"'));
	expect(routeList).toContain("[...TOOLS, ...namedReadTools(), ...namedWriteTools()]");
	// the advertised get_<kind>/create_<kind>/update_<kind> names route through
	// the default-block router (the switch has no dynamic cases)
	const nc = route.slice(route.indexOf("const isNamedRead"), route.indexOf('case "get_person"'));
	expect(nc).toContain('toolName.startsWith("get_")');
	expect(nc).toContain('toolName.startsWith("create_") || toolName.startsWith("update_")');
	expect(nc).toContain('Unknown tool: ${toolName}');
	// named reads share the generic scalar projection (projectRow) +
	// 200-char cap via projectRow (issue description rides untruncated)
	expect(nc).toContain("projectRow(kind,");
	expect(nc).toContain("truncated: true");
	expect(route).toContain('Object.entries(rowForNamedRead(kind, rawRow))');
	expect(route).toContain("await resolveIssueId(inputId)");
	expect(nc).toContain('nameKey(kind, card.title)');
	// PR review: named reads validate ids BEFORE any db round-trip (same
	// discipline everywhere) — malformed uuids and missing ISS keys
	// return the structured error, never a raw lookup
	const validateAt = nc.indexOf("UUID_RE.test(id)");
	// null-row path: deletedCard directly — the id is pre-resolved + uuid-gated,
	// so a null rawRow is a missing row and resolveCard's second load is dead
	const cardAt = nc.indexOf("deletedCard({ kind, id })");
	const loadAt = nc.indexOf("await loadRow(def, id)");
	expect(validateAt).toBeGreaterThan(-1);
	expect(loadAt).toBeGreaterThan(validateAt); // validation precedes the round-trip
	expect(cardAt).toBeGreaterThan(loadAt); // null-row card comes after the single load
	expect(nc).toContain('`no issue ${inputId}`');
});

test("contact create validates the company before inserting and commits member + membership atomically", () => {
	const wt = route.slice(route.indexOf("const isNamedRead"), route.indexOf('case "get_person"'));
	const contact = wt.slice(wt.indexOf('case "contact": {', wt.indexOf("op === \"create\"")), wt.indexOf('case "project": {', wt.indexOf("op === \"create\"")));
	const companyCheckAt = contact.indexOf("company_id not found");
	const insertAt = contact.indexOf("tx.insert(clientMembers)");
	expect(companyCheckAt).toBeGreaterThan(-1);
	expect(insertAt).toBeGreaterThan(companyCheckAt);
	expect(contact).toContain("db.transaction");
	expect(contact).toContain("tx.insert(clientCompanyMembers)");
	// round-5 review: uuid-format guards run BEFORE any query on the write paths
	expect(wt.indexOf('foreignIdError = `${f} must be a uuid')).toBeGreaterThan(wt.indexOf("op === \"create\""));
	const rowGuardAt = wt.indexOf("if (!UUID_RE.test(rowId))");
	const rowSelectAt = wt.indexOf("db.select().from(def.table!)");
	expect(rowGuardAt).toBeGreaterThan(-1);
	expect(rowSelectAt).toBeGreaterThan(rowGuardAt);
	expect(route.slice(route.indexOf('case "update_quote"'), route.indexOf("── Short links", route.indexOf('case "update_quote"')))).toContain("if (!UUID_RE.test(quoteId))");
});

test("named writes exist only for the agreed kinds and stay inside their field whitelist", () => {
	const writes = registry.slice(registry.indexOf("export const NAMED_WRITES"), registry.indexOf("const WRITE_NOTES"));
	// exact allow-list: scope creep here is a policy failure, not a refactor
	for (const allowed of ["company", "contact", "project", "deliverable", "video", "campaign", "tech_asset"]) {
		expect(writes).toContain(`${allowed}: {`);
	}
	for (const forbidden of ["invoice", "quote", "secure-share", "user", "proof", "project-update", "agent-run", "email-thread", "pull_request", "pr_review", "security_finding", "sequence-template", "meeting", "short-link", "funnel-run", "funnel-item", "tool", "issue", "techAsset", "company:"]) {
		// forbidden kinds appear only in the comment text, never as policy keys —
		// skip comment noise by checking the kind is not a key line
		if (["company:"].includes(forbidden)) continue;
		expect(writes.includes(`\n\t${forbidden}: {`)).toBe(false);
	}
	// destructive/decided-elsewhere fields are never whitelisted
	expect(writes).not.toContain("url");
	expect(writes).not.toContain("activeScan");
	expect(writes).not.toContain("templates");
	expect(writes).not.toContain("clientVisible");
	const wt = route.slice(route.indexOf("const isNamedRead"), route.indexOf('case "get_person"'));
	// update path keeps the read-before-write gate and reports unique-violations
	expect(wt).toContain("requireRead(readSession");
	expect(wt).toContain("23505");
	// tech-asset create can never arm active scans (human decision on /admin/tech)
	expect(wt).toContain("activeScan: false");
	// create/update tool names come from the registry generator, not by hand
	const gen = registry.slice(registry.indexOf("export function namedWriteTools"), registry.indexOf("/** Discovery list"));
	expect(gen).toContain("`create_${toolName}`");
	expect(gen).toContain("`update_${toolName}`");
});

/** Slice of `source` from the tool definition `name` to the next definition. */
function toolDef(source: string, name: string): string {
	const start = source.indexOf(`name: "${name}"`);
	expect(start).toBeGreaterThan(-1);
	const next = source.indexOf('\n\tname: "', start + 1);
	return source.slice(start, next === -1 ? source.length : next);
}

const LEDGER_DESC = "scopes the read-before-write ledger";

test("every ledger-gated read advertises chat_uuid (F1: same session read satisfies the write)", () => {
	const reads = [
		"list_outreach", "list_campaigns", "campaign_stats", "get_due_follow_ups",
		"get_doc", "search_components", "list_links", "list_quotes",
		"funnel_stats", "list_funnel_items", "list_funnel_schedules", "add_funnel_items",
		"list_oauth_apps",
	];
	for (const name of reads) {
		expect(toolDef(route, name)).toContain(LEDGER_DESC);
	}
});

test("write_doc blocks edits to docs backing non-draft quotes (ASPTR-237)", () => {
	const writeDoc = route.slice(route.indexOf('case "write_doc"'), route.indexOf('case "set_newsletter_subject"'));
	expect(writeDoc).toContain("quotes.bodyDocId");
	expect(writeDoc).toContain('status !== "draft"');
	expect(writeDoc).toContain("immutable via MCP once sent");
});

test("agent doc saves to quote bodies hold the quote row lock across the write (ASPTR-237)", () => {
	const save = docsLib.slice(docsLib.indexOf("export async function saveDocMarkdown"), docsLib.indexOf("export async function setDocStatus"));
	// guard is agent-only — human saves on sent quote bodies stay allowed
	// (Collin edits sent quotes in the dashboard by design)
	const agentBranch = save.indexOf('author === "agent"');
	expect(agentBranch).toBeGreaterThan(-1);
	// lock + write land in ONE transaction, so a dashboard send cannot
	// interleave: write wins the lock → send waits (edit landed pre-send);
	// send wins → guard aborts BEFORE trackText touches history and before
	// the docs row moves — body and version byte-for-byte unchanged
	expect(save).toContain("db.transaction");
	expect(save).toContain("quotes.bodyDocId");
	const lockAt = save.indexOf('.for("update")');
	const trackAt = save.indexOf("trackText(");
	const updateAt = save.indexOf("update(docs)");
	expect(lockAt).toBeGreaterThan(-1);
	expect(save.indexOf("quotes.bodyDocId")).toBeGreaterThan(agentBranch);
	expect(lockAt).toBeLessThan(trackAt);
	expect(trackAt).toBeLessThan(updateAt);
	// nothing lands on the conflict path: the abort precedes any mutation
	expect(save).toContain('status !== "draft"');
	// version history rides the SAME tx (audit finding): a rollback after
	// trackText must not leave a stray text version; human path keeps the
	// plain global-db call
	expect(save).toContain('trackText("doc", id, row.loroSnapshot, author, markdown, tx)');
	expect(save).toContain('trackText("doc", id, row.loroSnapshot, author, markdown)');
});

test("trackText threads a caller's transaction through the version write (ASPTR-237 audit)", () => {
	expect(crdtLib).toContain("type DbLike = typeof db");
	// recordVersion + trackText default to the global pool but accept tx
	expect(crdtLib).toContain("client: DbLike = db");
	const recordBody = crdtLib.slice(crdtLib.indexOf("async function recordVersion"), crdtLib.indexOf("export async function trackText"));
	for (const op of ["const [last] = await client", "await client.update(textVersions)", "await client.insert(textVersions)"]) {
		expect(recordBody).toContain(op);
	}
	expect(crdtLib).toContain("recordVersion(entity, entityId, author, next, client)");
});

test("agentWrite reports a quote-status race as a structured conflict, not a throw (ASPTR-237)", () => {
	// agentWrite is the file's last export — slice to EOF
	const agentWrite = docsLib.slice(docsLib.indexOf("export async function agentWrite"));
	expect(agentWrite).toContain("e instanceof QuoteBodyLockedError");
	expect(agentWrite).toContain('blocked: "quote_status"');
	// the union is on the declared return type so callers can rely on it
	expect(docsLib).toContain('{ ok: false; blocked: "quote_status"; error: string }');
});

test("update_quote validates and gates everything before mutating, then commits under a draft guard (F2)", () => {
	const uq = route.slice(route.indexOf('case "update_quote"'), route.indexOf('case "list_quotes"'));
	const validateAt = uq.indexOf("validateQuoteItems");
	const lessonsAt = uq.indexOf("gateLessonsForText");
	const lintAt = uq.indexOf("lintVoiceText(");
	const txAt = uq.indexOf("db.transaction");
	expect(validateAt).toBeGreaterThan(-1);
	expect(txAt).toBeGreaterThan(-1);
	expect(validateAt).toBeLessThan(lessonsAt);
	expect(validateAt).toBeLessThan(lintAt);
	expect(lintAt).toBeLessThan(txAt); // lint preflight runs before the structural tx
	expect(uq).toContain('for("update")');
	expect(uq).toContain("QuoteNotDraftError");
	// agentWrite rejection propagates instead of being overwritten by totals
	expect(uq).toContain('"error" in write');
});

test("quote item numbers are validated, not silently zeroed (F15: financial trust boundary)", () => {
	expect(route).toContain("hours: raw.hours === undefined || raw.hours === \"\" ? 0 : Number(raw.hours)");
	expect(route).toContain("function validateQuoteItems");
	expect(route).toContain("!Number.isFinite(hours) || hours < 0");
});

test("create_quote validates numbers, project ownership, and commits atomically with doc compensation", () => {
	const cq = route.slice(route.indexOf('case "create_quote"'), route.indexOf('case "update_quote"'));
	expect(cq).toContain("validateQuoteItems");
	expect(cq).toContain("valid_days must be a positive whole number");
	expect(cq).toContain("not found on that company");
	expect(cq).toContain("db.transaction");
	expect(cq).toContain("deleteDoc(doc.id)");
});

test("agent-authored docs, posts, newsletters, and quote bodies start as draft (F12)", () => {
	// the draft status is set by the DISPATCH (case bodies in the route), not the
	// tool definition — slice case-to-case
	for (const [a, b] of [["create_doc", "create_post"], ["create_post", "list_docs"]] as const) {
		expect(route.slice(route.indexOf(`case "${a}"`), route.indexOf(`case "${b}"`))).toContain("status: \"draft\"");
	}
});

test("create_email_draft fails closed on attachment errors instead of scheduling (F13)", () => {
	const caseAt = route.indexOf('case "create_email_draft"');
	const draft = route.slice(caseAt, route.indexOf("── Short links", caseAt));
	expect(draft).toContain("hasAttachmentError");
	expect(draft).toContain("unscheduleOutboxDraft");
	expect(draft).toContain("fix the attachments and re-schedule");
});

test("sendOutboxInner persists provider acceptance before mirrors and refuses double-send (F14)", () => {
	const acceptAt = outbox.indexOf('status: "sent", body, gmailMessageId');
	const mirrorAt = outbox.indexOf("trackText(\"email_draft\", row.id, row.loroSnapshot, \"human\", body)");
	expect(acceptAt).toBeGreaterThan(-1);
	expect(acceptAt).toBeLessThan(mirrorAt);
	expect(outbox).toContain("row.gmailMessageId && row.status !== \"sent\"");
	expect(outbox).toContain("do not resend");
});

test("ai_signal backfill shares the caller's cap instead of doubling it (F15)", () => {
	expect(stages).toContain("const backfillBudget = Math.max(0, cap - items.length)");
	expect(stages).toContain(".limit(backfillBudget)");
});

test("attachment fetch passes Gmail's message id, not the local row id (F16)", () => {
	const att = route.slice(route.indexOf('case "get_email_attachment"'), route.indexOf('case "search_components"'));
	expect(att).toContain("gmailId: emailMessages.gmailId");
	expect(att).toContain("fetchAttachment(account, row.gmailId, attachmentId)");
	expect(att).toContain("is not on message");
});

test("search_components reports truncation; search_workspace returns actionable ids (F5)", () => {
	expect(registry).toContain("truncated: flat.length > 40");
	const sc = route.slice(route.indexOf('case "search_components"'), route.indexOf('case "link_components"'));
	expect(sc).toContain("truncated");
	expect(workspace).toContain("thread_id: emailThreads.id");
	expect(workspace).toContain("id: documents.id");
	expect(workspace).toContain("id: projects.id");
	expect(workspace).toContain("id: docs.id");
});

test("linksFor flags capped backlink queries (F5)", () => {
	expect(registry).toContain("truncated: boolean;");
	expect(registry).toContain("if (rows.length > 50) truncated = true;");
	expect(registry).toContain("if (rows.length >= (d.ownerQueryLimit ?? 10)) truncated = true;");
});

test("component discovery exposes real status vocabularies (F8)", () => {
	expect(registry).toContain('all: ["draft", "final", "scheduled", "publishing", "published", "failed"]');
	expect(registry).toContain("statuses: d.status?.all ?? Object.keys(d.status?.labels ?? {})");
});

test("@[kind:id] mentions accept underscore kinds like pull_request", () => {
	expect(mentions).toContain("[a-z0-9_-]+");
});

test("knowledge reads no longer auto-run the brain cycle (F4)", () => {
	expect(route).not.toContain("maybeRunCycle");
});

test("set_outreach_brain forwards video fields for existing prospects (F10)", () => {
	const sob = route.slice(route.indexOf('case "set_outreach_brain"'), route.indexOf('case "create_campaign"'));
	const existing = sob.slice(sob.indexOf("if (existing)"), sob.indexOf("} else {"));
	expect(existing).toContain("setProspectVideo(existing.id");
});

test("add_campaign_company validates next_send_at before creating a campaign; \"\" clears (F10)", () => {
	const acc = route.slice(route.indexOf('case "add_campaign_company"'), route.indexOf('case "list_campaigns"'));
	const validateAt = acc.indexOf("let nextSendAt: Date | null | undefined");
	const campaignAt = acc.indexOf("let campaignId");
	expect(validateAt).toBeGreaterThan(-1);
	expect(validateAt).toBeLessThan(campaignAt);
	expect(acc).toContain('raw === ""');
});

test("list_docs filters in SQL so one full kind page can't empty another (F5)", () => {
	const ld = route.slice(route.indexOf('case "list_docs"'), route.indexOf('case "get_doc"'));
	expect(ld).toContain(".from(docs)");
	expect(ld).toContain("isNull(docs.kind)");
	expect(ld).not.toContain("listDocs()");
});

test("list_quotes clamps limit to a positive bounded number (F3)", () => {
	expect(route).toContain("Math.max(1, Math.min(Number(toolArgs.limit) || 50, 100))");
});

test("tools/list advertises readOnly annotations for genuinely read-only tools (F4)", () => {
	const tl = route.slice(route.indexOf('case "tools/list"'), route.indexOf('case "tools/call"'));
	expect(tl).toContain("readOnlyHint: true");
	for (const name of ["query", "get_doc", "list_quotes", "run_funnel_stage", "update_quote"]) {
		const advertised = tl.includes(`"${name}"`);
		expect(advertised).toBe(name !== "run_funnel_stage" && name !== "update_quote");
	}
});

test("named reads validate ids before queries, flag truncation, and carry per-kind payloads (F3/F8)", () => {
	const nb = route.slice(route.indexOf("const isNamedRead"), route.indexOf('case "get_person"'));
	expect(nb).toContain("is not a valid");
	expect(nb).toContain("truncated: true");
	// quote payload: priced items + totals ride the named read
	expect(nb).toContain("computeQuoteTotals(items)");
	// email-draft payload: the full body rides the read (revise gate needs it)
	expect(nb).toContain("signatureText: rawRow.signatureText");
	// issue payload: the comment thread rides the read
	expect(nb).toContain("issueComments");
	// company payload: the brain rides the read (brief + facts + open loops)
	expect(nb).toContain("await brainRide(String(rawRow?.name ?? card.title");
	expect(nb).toContain('brainOpenLoops.status, "open"');
	// the brain rides people, projects, prospects, and deliverables too
	for (const k of ["contact", "project", "prospect", "deliverable"]) {
		expect(nb).toContain(`if (kind === "${k}"`);
	}
	expect(nb).toContain("brainRide(p.name)");
	expect(registry).toContain('company: "Rides the company brain');
	// round-6 review: a generated get_<kind> never collides with a hand-written tool
	expect(registry).toContain('const NAMED_READ_SKIP = new Set(["doc"])');
	expect(registry).toContain("!NAMED_READ_SKIP.has(d.kind)");
	// the query tool teaches what the brain IS with concrete example probes
	const qd = toolDef(route, "query");
	expect(qd).toContain("who owes what");
	expect(qd).toContain("Examples:");
	// server instructions put the brain ahead of client-facing work
	expect(route).toContain("pull it BEFORE planning any client-facing work");
	// get_component is gone — a stale call degrades to the unknown-kind error,
	// never a silent resurrect through the get_* router
	expect(nb).toContain('unknown kind "${slug}" — call list_component_types');
	// attachment ids stay reachable via get_person (F8)
	const gp = route.slice(route.indexOf('case "get_person"'), route.indexOf('case "get_email_attachment"'));
	expect(gp).toContain("recent_email: d.messages");
});

test("sub-issues (ISS-187): create/update_issue carry parent_issue_id through the depth-1 gate", () => {
	const ci = toolDef(route, "create_issue");
	expect(ci).toContain("parent_issue_id");
	expect(ci).toContain("one level deep");
	const ui = toolDef(route, "update_issue");
	expect(ui).toContain("parent_issue_id");
	expect(ui).toContain("detach");
	// both write paths run the shared depth-1 validator BEFORE touching the row
	const createCase = route.slice(route.indexOf('case "create_issue"'), route.indexOf('case "update_issue"'));
	expect(createCase).toContain("validateParentLink");
	const updateCase = route.slice(route.indexOf('case "update_issue"'), route.indexOf('case "add_issue_comment"'));
	expect(updateCase.indexOf("validateParentLink")).toBeGreaterThan(updateCase.indexOf("parent_issue_id"));
	// ''/null detaches — same vocabulary as project_id
	expect(updateCase).toContain('toolArgs.parent_issue_id === null || toolArgs.parent_issue_id === ""');
	// get_issue rides the tree: children + parent in the same read
	expect(route).toContain("extras.children");
	expect(route).toContain("extras.parent");
	// the sync tx path (admin UI) enforces the same rule server-side
	const sync = readFileSync(join(root, "src/lib/sync/sync-server.ts"), "utf8");
	expect(sync).toContain('"parentIssueId"');
	expect(sync).toContain("validateParentLink");
});
