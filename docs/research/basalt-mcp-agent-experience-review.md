# Basalt MCP agent-experience review

**Recommendation: repair the existing business tools before adding more, use Linear for actionable work, and keep feedback-server for sanitized cross-project intake only. Do not build a third issue tracker in Basalt.**

**Two priority defects need separate follow-up:** a generic doc write can alter a signed quote’s rendered terms, and feedback-server MCP reads appear exposed to public intake credentials. Neither was exploited or changed live. Tracked as [ASPTR-237](https://linear.app/aspectrr00/issue/ASPTR-237/block-mcp-edits-to-docs-backing-non-draft-quotes) and [ASPTR-236](https://linear.app/aspectrr00/issue/ASPTR-236/restrict-feedback-mcp-reads-to-owner-authorized-credentials).

**Status — fixes implemented (2026-11-27, this branch):** F1-F16 and the two follow-ups are repaired in `web/src` with a structural contract test (`web/src/lib/mcp-contract.test.ts`, 21 checks); ASPTR-236 is fixed on the `asptr-236-feedback-read-auth` branch of `aspectrr/feedback-server`. Both pending Collin review/deploy; the findings below remain as the audit record.

**Privacy precondition:** feedback-server's reviewed MCP authorization appears to let public intake credentials read feedback and screenshots. Deployed parity is unverified. Keep confidential content out until this is resolved; tracked separately in [ASPTR-236](https://linear.app/aspectrr00/issue/ASPTR-236/restrict-feedback-mcp-reads-to-owner-authorized-credentials).

Issue: [ASPTR-233](https://linear.app/aspectrr00/issue/ASPTR-233/basalt-mcp-server-review-ax). Reviewed 2026-11-27 against checkout `af41406c52ca860c956327c9021ae5d7f2467c97` and the connected `basalt` MCP server. This is an audit and proposed backlog, not an implementation or authorization to remove tools.

## 1. Scope and evidence limits

The deployed business server advertises **62 tools**. The checkout defines the same 62 names, each with a dispatch handler. The live registry returns **21 component kinds**. Matching names do not prove matching deployed implementation: the server exposes the fixed name/version `madcactus-brain` / `1.0.0`, not a build revision. The separate client portal endpoint has six tools and client-scoped authentication; it must not be merged into the admin business surface. [B:28-39,1160-1173; P:18-26,58-106,111-157]

Evidence comes from **17 main walkthrough calls plus one delegated brain-query call**, five bounded feedback listings, inspection of the business tool definitions/handlers and relevant libraries, and **41 existing tests across four files**. Live observations below are a small walkthrough, not a statistical model comparison, latency benchmark, security certification, or production write test.

**Safety caveat:** no create/update/send/subscribe/paid-enrichment tool was invoked. However, calling apparently read-oriented tools is not guaranteed to be storage-read-only. The initial `query` can start a background brain cycle when the last cycle is at least 24 hours old or missing. Gmail search can hydrate missing local threads, and opening an email can backfill HTML. We cannot establish from the responses whether these conditional writes occurred. No claim of “production unchanged” is made. These side effects are themselves an audit finding. [B:1182-1187; D:823-827; G:800-823,826-854]

Private emails, client terms, attachment identifiers, credentials, activity keys, and share links are deliberately not reproduced. Concrete IDs in the walkthrough are represented by values obtained from preceding reads, not copied into a permanent fixture.

### Evidence key

Line references below refer to the pinned checkout, not future versions.

Feedback-server source references use local checkout commit `f8b92f3264a96a1d1a7f2d6a64e4ff46d9a6140a` in `aspectrr/feedback-server`; that is not a claim about its deployed revision. `FB:path:line-range` names files in that repository. The installed feedback-server skill was also read to compare its ask-once/user-quotation policy with Basalt's diagnostic-reporting nudge.

- **B**: [business MCP route](../../web/src/routes/api/brain-mcp.ts).
- **P**: [client portal MCP route](../../web/src/routes/api/mcp.ts).
- **R**: [component registry](../../web/src/registry/registry.ts).
- **L**: [read-before-write ledger](../../web/src/lib/read-gate.ts).
- **S**: [brain search](../../web/src/lib/brain/search.ts).
- **W**: [workspace search](../../web/src/lib/brain/workspace-search.ts).
- **D**: [brain distillation](../../web/src/lib/brain/distill.ts).
- **G**: [Gmail integration](../../web/src/lib/gmail.ts).
- **O**: [email outbox](../../web/src/lib/email-outbox.ts).
- **T**: [document persistence](../../web/src/lib/docs.ts).
- **MCP**: [official tools specification, protocol 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/server/tools), especially error handling, structured results, annotations, and input validation.

## 2. What is already good

**The registry is the right foundation.** Discovery, typed component references, cards, ownership FKs, and cross-references give agents a shared business vocabulary. Preserve the distinction between ownership and references. Brain slugs deliberately remain a separate knowledge vocabulary. [R:1-11,472-513,630-694]

**Task-oriented tools are useful even when generic reads exist.** `get_person`, quote actuals, campaign stats, and funnel worklists avoid reconstructing the business with dozens of table reads. A specialized tool is justified when it packages a real workflow, rather than merely renaming a generic row lookup. [B:724-747,802-905]

**Human approval and writing quality are valuable constraints.** Quote tools only draft; document writes carry versions and reopen human review; voice violations reject writes without an agent override. Do not “improve AX” by deleting these protections. Email is different: `create_email_draft(send_at=...)` can schedule delivery, so it must not be described as universally draft-only. [B:678-700,802-855,2241-2369; T:273-313]

**Funnels already show a better result contract.** The live paginated worklist returned `matched`, `limit`, `offset`, the chosen run, item IDs, and verdicts. The matching stats call exposed stage rules and pass/fail/unreached counts. Reuse that clarity elsewhere rather than inventing a universal mega-tool. [B:2401-2533]

## 3. Live agent walkthrough

Tool names below omit the client-side `basalt_` namespace. Calls with stored-record IDs use the preceding read's result. Nothing in this section authorizes replaying writes.

### A. Find knowledge and the right business object

1. `query({query:"Basalt MCP server agent experience feedback tool errors"})` returned no pages, facts, or open loops, plus six chunks that were off-topic for the audit question. This is one observed relevance failure, not proof every query fails. Source confirms nearest-neighbor chunks have no similarity cutoff, distance, source-record link, freshness field, or merge deduplication. The response does not distinguish strong evidence from a weak semantic fallback. [S:12-17,24-41,44-100]
2. `list_component_types({})` returned 21 kinds. Discovery works, but advertised statuses are label-map keys rather than complete state vocabularies. For example, `doc` advertises only `draft`, while the later live newsletter listing included `published` and `final`. Several stateful kinds advertise no statuses. [R:95-110,151-169,507-513]
3. `search_components({q:"Basalt"})` returned five addressable email-thread hits. They could be passed to other tools. This is useful object discovery, but it has no kind filter, count, cursor, or truncation signal. [R:581-609]
4. `search_workspace({query:"Basalt MCP"})` returned ten email snippets without thread/message IDs or source links. An agent cannot directly open a hit with `get_email`, so it must search again. All four result families omit their object IDs. [W:18-77]

**Agent wish:** search results that are relevant, attributable, fresh, and directly openable. Another search tool is not the first fix.

### B. Read an email and inspect a document

5. `list_emails({q:"from:asptr233-never-match@example.invalid newer_than:1d",limit:2})` returned `[]`, a useful no-match control.
6. `list_emails({q:'subject:"Skill Optimization"',limit:1})` returned one thread with an internal UUID. `get_email({thread_id:returned_id})` then returned three chronological messages and attachment metadata. The navigation works. However, the “plain text bodies” tool also returns full `bodyHtml`, quoted history, account/provider IDs, and long attachment IDs. This inflates context unnecessarily. The requested list limit is applied after Gmail search/hydration, not before it. [B:1819-1833; G:804-854]
7. `list_docs({kind:"newsletter"})` returned three documents with IDs, status, version, genre, and timestamp. `get_doc({doc_id:first_id})` returned the full markdown and version. Read navigation works; no document was edited.
8. `lint_voice_check({text:"Quick note: this is a synthetic MCP audit sample, not a message to send.",surface:"docs",genre:"informational"})` returned zero violations across 34 checked patterns, ten ranked lessons, and eight known genres. This is a useful preflight, but it does not prove a subsequent write succeeds or that every learned rule applies to this scope.

**Agent wish:** compact email content by default, a complete draft/edit payload on demand, and a preflight whose documented session can actually be reused by the write.

### C. Inspect a quote and work a funnel

9. `list_quotes({status:"accepted",limit:1})` returned one quote with computed required/optional totals and `projectId:null`. This sample cannot directly feed `project_actuals`, which requires a project ID. It does not establish how many quotes lack project links. Source confirms no project/name filter on `project_actuals`; finding comparable projects is still a separate discovery task. No quote or actuals record was changed. [B:858-877,2371-2399]
10. `list_funnel_items({limit:1})` returned one item, `matched:350`, `limit:1`, and `offset:0`, plus the selected run ID. `funnel_stats({run_id:returned_run_id})` returned seven stage definitions and consistent run-level item counts. The single item had a stored revenue note containing `$NaN–$NaNM`; treat this as a data-quality warning, not a new inference about the company or proof the current writer still produces it.

**Agent wish:** choose a funnel/run explicitly and see data-quality warnings before spending enrichment credits. Do not silently repair or re-run paid stages during an audit.

### D. Recover from bad inputs

11. `get_component({kind:"__asptr233_unknown__",id:"00000000-0000-0000-0000-000000000000"})` returned an error with a useful next tool: `list_component_types`.
12. `get_person({})` returned an error directing the caller to supply a name/ID or use component search. The schema itself permits this empty call.
13. `list_funnel_items({run_id:"00000000-0000-0000-0000-000000000000",limit:1})` returned a useful not-found error, suggesting the latest-run read.
14. `get_component({kind:"company",id:"not-a-uuid"})` instead raised a tool execution error containing generated SQL and bound parameters. The same class of mistake should yield a clean validation error, not leak database internals.

The numbered groups above contain 17 business calls in total, including the paired list/get and worklist/stats calls. Domain errors are serialized as normal text results; exceptions take the JSON-RPC internal-error path. These need different repair behavior, but callers currently have to infer it from prose. [B:1994-2009,2099-2106,2443-2450,2810-2817]

## 4. Findings, ranked by consequence

### F1. P1: The advertised read-before-write workflow is broken for named sessions

**Proven in source and an isolated ledger reproduction.** Twelve prerequisite read-tool schemas omit `chat_uuid`: `get_doc`, `get_component`, `search_components`, `list_links`, `list_outreach`, `list_campaigns`, `campaign_stats`, `get_due_follow_ups`, `list_quotes`, `funnel_stats`, `list_funnel_items`, and `list_funnel_schedules`. Their handlers register reads using `sessionKey(toolArgs.chat_uuid)`, while guarded writes advertise or require a named session. Of these twelve reads plus `list_oauth_apps`, only the OAuth read exposes the field. [B:295-298,358-405,578-595,705-782,857-905,1006-1051,1175-1178,1706-1718; L:7-16,23-55]

A schema-following `get_doc({doc_id})` records the read in `__shared__`; `write_doc({...chat_uuid:"session-a"})` checks `session-a` and fails. Omitting the session everywhere weakens isolation, and some writes require it. Passing an undeclared extra field is an accidental workaround, not a usable contract. Deploys/restarts erase the ledger; it is per-process and capped at 200 sessions, with no record version or expiry. It is a caution gate, not authorization or stale-write protection.

**Smallest fix:** expose the same session field on every prerequisite read and standardize its use in guarded writes, binding ledger scope to the authenticated principal. Keep a clearly bounded compatibility path if old callers omit it. Return the exact prerequisite call in structured errors. Do not add a durable ledger just to solve a missing schema field; address multi-instance behavior when choosing the deployment contract.

**Acceptance:** exercise the published read schema followed by the published write schema in an isolated route-level test. Same session passes, different session blocks, missing-session policy is explicit, and a process reset produces a recoverable reread instruction. Also test stale record versions separately; a remembered read alone cannot prevent a lost update.

### F2. P1: Quote updates can partially commit, and lint rejection can be hidden

**Proven by operation order, not exercised on production.** `update_quote` changes the quote/doc title, deletes/reinserts priced items, and only then applies the narrative lesson/lint gates. A lessons rejection can therefore follow successful structural changes. Worse, the result of `agentWrite` is unconditionally replaced by quote totals; its lint-rejection result can be reported as ordinary success. Deleting old items before inserting replacements without a transaction creates a data-loss window on insert failure. `create_quote` also creates the body doc, quote, and line items in separate operations. [B:2289-2306,2316-2368; T:288-313]

**Smallest fix:** validate every supplied field and preflight all prose first, then persist the complete quote change atomically. Propagate a rejected narrative unchanged. Keep draft-state checks at the commit boundary so a concurrent human send cannot race an earlier status read. Preserve the existing draft-only rule.

**Acceptance:** title + items + rejected prose leaves every record unchanged; injected line-insert failure restores old items; valid changes commit together; retry behavior is explicit; a simultaneous send cannot result in MCP editing a sent quote. Creation failure leaves no orphan body doc or itemless quote.

### F3. P1: Input schemas describe constraints that the server does not consistently enforce

The route dispatches raw arguments with ad hoc coercions instead of validating against the advertised schemas. Quote numeric fields use `Number(value) || 0`, accepting negative values and silently turning invalid/missing values into zero; item names default rather than consistently enforcing the schema. Some selectors require “one of ID or name” only in prose. The malformed company ID live probe exposed SQL through the catch-all error path. [B:75-83,802-855,1112-1137,1175-1184,2813-2817]

**Smallest fix:** validate tool arguments at the boundary, using existing dependencies or small explicit checks before database/provider calls. Reject malformed IDs, wrong types, invalid enums, non-finite/negative financial values, invalid dates, empty required fields, and ambiguous/missing selectors. Keep legitimate zero values explicit. Validation must preserve the existing slug exception for short links and custom-scheme OAuth redirects.

**Acceptance:** table-driven invalid inputs produce actionable field errors and no writes/provider calls. Test `null`, arrays, unknown enum values, malformed UUIDs, negative/fractional limits, invalid timestamps, and quote item numbers. No SQL or credentials appear in tool-visible errors.

### F4. P1: Tool names hide consequential side effects and host assumptions

`query`/`get_entity` can launch untracked background refresh through `maybeRunCycle`; the explicit cycle tool instead has a job ID and status reader. `create_email_draft` can auto-send when `send_at` is supplied. `run_funnel_stage` spends credits, `set_funnel_schedule` enables ongoing paid work, and OAuth tools manage credentials. There are zero `annotations` and zero `outputSchema` entries across the 62 definitions. These metadata fields are optional in MCP, so their absence alone is not a protocol violation. They would help clients distinguish read, write, external, and destructive operations. [B:226-1085,678-700,991-1079,1182-1187,1220-1230; D:823-827]

Email attachments are advertised as absolute **server-local** paths, but a remote agent's local `/tmp` file is not on the deployed server. The underlying helper reads arbitrary caller-supplied paths with `Bun.file`; size checks occur after bytes are loaded, and the total cap is checked at send time. This creates both a usability dead end and a privileged-file exposure risk, especially combined with scheduled delivery. This is a source-level risk, not a tested exploit. [O:21-25,31-71,168-174]

**Smallest fix:** make knowledge queries free of refresh mutations, reporting freshness and an explicit refresh option through the existing cycle tools. Label hydration separately if retained. Keep normal email creation unscheduled; require an explicit authorized scheduling step before delivery. Accept uploaded attachment references, or restrict local-path ingestion to an approved server directory with pre-read size checks. Add truthful annotations after fixing hidden effects. Do not claim they replace authorization.

**Acceptance:** a knowledge read does not start a job or paid work; scheduled delivery requires explicit intent; attachment paths outside the allowed root and over-budget files fail before upload/send; provider credentials never enter generic payloads or logs.

### F5. P2: Search and graph results are incomplete without saying so

Workspace search omits source IDs. Component search limits to five per kind, then takes the first 40 overall without ranking/paging. Ownership children default to ten per kind, funnel items to 500, and reference edges to 50, while descriptions promise complete backlinks. There is no count/cursor/truncation signal on those graph results. Agents can mistake “not returned” for “does not exist.” [W:18-77; R:581-609,650-694; B:711-713]

**Smallest fix:** return source refs/links on workspace hits; add kind/owner filters and explicit pagination to generic listing/search/link traversal; include `has_more` or `truncated` whenever capped. Reuse the existing funnel worklist's explicit scope/count pattern. A generic `list_components` is justified only for the bounded structured listing not covered by search today, not as a new universal query language.

**Acceptance:** fixtures exceeding every cap can be exhausted deterministically with no missing/duplicate rows; every result can be opened; a no-match is distinguishable from a capped page.

### F6. P2: Knowledge results need relevance, provenance, freshness, and an honest dossier contract

The first live query returned off-topic semantic neighbors. Source concatenates lexical and semantic chunks without deduplication or returned scores; pages rank by emotional weight and recency rather than exposed query relevance. Facts in query output have no source-record refs; the return shape has no sync/compilation timestamp. `get_entity` promises open loops and recent timeline, but its handler returns only brief/takes/facts. It resolves one fuzzy company with `limit(1)`, so ambiguous input can silently choose a person/company context incorrectly. [S:12-100; B:190-198,238-246,1186-1207]

**Smallest fix:** deduplicate, return evidence references and freshness, expose retrieval method/score, and calibrate a similarity threshold against real positive/negative queries. Keep the threshold adjustable rather than inventing a magic constant in this audit. Either return the promised dossier sections or narrow the description. Return candidate IDs for ambiguous names. Prefer typed component reads for current business state, not distilled memory alone.

**Acceptance:** known relevant queries hit expected sources; no-match controls abstain; duplicates disappear; every factual answer cites an openable source and timestamp; ambiguous names return candidates instead of a first match.

### F7. P2: Errors, retry safety, and postconditions are not machine-readable

Expected gate/not-found/provider errors become a successful MCP result containing JSON text with an `error` property; thrown exceptions become JSON-RPC internal errors. MCP supports execution errors with `isError:true` and structured results, allowing a client to recover intentionally. The route currently supplies neither a consistent error code nor `retryable`, `required_read`, `written`, or a call correlation ID across all cases. [B:2810-2817; MCP]

Retry risk is real: create tools such as campaign/doc/quote/video creation generally have no request idempotency key. `mark_campaign_email_sent` increments a sequence based on the stored step, so replaying a successful call after losing the response can advance another touch. A read gate is not deduplication. Existing idempotent paths, such as component linking and named funnel creation, should keep their specific semantics rather than receiving a blanket “safe to retry” claim. [B:1353-1364,408-420,759-761,908-910]

**Smallest fix:** return a stable success/error envelope and MCP `isError` for execution failures; include repair steps and explicit write outcome. Add request IDs/idempotency or expected-step/version guards first on externally consequential or non-repeatable writes. On timeout after a possible commit, instruct the agent to read back, not blindly retry. Use structured content with the existing text fallback; add output schemas incrementally, not a giant framework.

**Acceptance:** known validation, gate, provider, and conflict failures produce distinct codes and actionable next steps. A lost-response retry creates one record or advances one step, never two. Successful results identify the affected record and resulting state.

### F8. P2: Editing and discovery payloads omit information agents must preserve

`get_component` truncates string fields at 200 characters and drops null/date/object values from its generic row. Its draft supplement restores the full email body, but omits `signatureText`, despite the write tool telling agents to preserve `signature_text`. The contact supplement returns attachment filenames only, while the attachment tool says it can obtain message/attachment IDs from that path. `get_person` does return richer message metadata. `list_component_types` derives status vocabularies from friendly labels, not the underlying states. [B:697,736-743,2005-2068; R:507-513]

**Smallest fix:** return a complete, explicit editable draft projection, including nullable fields, footer overrides, attachments, and a revision token. Correct the attachment discovery instructions or include the required IDs. Put state vocabulary in the registry's existing component contract, separate from optional labels. Flag truncation rather than implying the row is complete.

**Acceptance:** reading then changing only a draft subject preserves the full body, footer override, recipients, attachments, and schedule policy. Every advertised attachment-discovery path yields usable IDs. All valid component states are discoverable.

### F9. P2: Long operations need a status/read-back path, not repeated paid calls

Explicit brain refresh already returns a job ID, but its description tells callers to poll until `done`, omitting the terminal `failed` state that the runner stores. Lazy refresh has no job ID. Paid funnel batches are synchronous and may run up to 500 items; a client timeout does not tell an agent which provider calls completed. Preserve existing caches and resumable work, but expose completion/failure and spent-work boundaries. [B:256-268,991-1002,1225-1230; cycle runner:11-45]

**Smallest fix:** correct terminal-state instructions immediately. Route lazy refresh through the explicit status model if retained. Introduce a job/status response for paid batches only if realistic client timeouts cannot cover bounded synchronous execution; do not add a general job platform speculatively.

**Acceptance:** a failed cycle terminates polling with an error; a timed-out batch can be read back and resumed without recharging completed work; results identify partial completion and provider failures.

### F10. P3: Description duplication creates conflicting instructions and unnecessary calls

`get_voice_lessons` says a recent read plus `lessons_reviewed=true` is required, while `gateLessonsForText` also accepts the text-specific auto-no path with `lessons_applied=true`. Doc schemas still require `lessons_reviewed`/`chat_uuid` regardless of the advertised alternative. The lesson limit description says default 25 while the tool's main description says top ten. Separate lint tools overlap, but the richer `lint_voice_check` also returns text-ranked lessons and genres. These inconsistencies make agents pay avoidable repair-call costs. [B:164-187,451-490,495-612]

**Smallest fix:** document one canonical happy path and one intentional blocked-write recovery path. Keep hard lint enforcement. Make `lint_voice_check` the recommended preflight; retain `lint_voice_text` as a compatibility alias until actual usage proves retirement is safe. Shorten repeated prose without removing consequences, prerequisites, or exact limits. Move OAuth administration and refresh operations out of the default day-to-day discovery set when client tooling supports scoped exposure.

**Acceptance:** a new agent can draft using the published schemas alone, without an intentional surprise first failure or undeclared arguments. Old integrations keep working through a documented compatibility window.

### Additional P1/P2 defects from an independent isolated handler audit

**F11. P1: generic `write_doc` can alter terms on an accepted quote.** `update_quote` blocks non-draft quotes, but generic `write_doc` only checks the document-read and voice gates. The client quote query renders the current body-doc markdown for non-draft quotes, including accepted quotes with signatures. Therefore the quote-specific draft-only guard is bypassed by the shared document tool. Source inspected; no live quote was edited. [B:1714-1747,2316-2325; T:282-313; `web/src/lib/client-queries.ts`:738-779]

**Fix/acceptance:** ASPTR-237 tracks a transaction-safe owner-status guard. Verify generic writes to sent/accepted/rejected quote docs fail without changing body/version; draft quote editing still works; concurrent send-vs-write resolves as conflict or edit-before-send. The client-rendered signed body must remain unchanged after a blocked write.

**F12. P1: new agent-authored docs can be marked `final` before review.** MCP create handlers pass `author:"agent"` but no status; `createDoc` defaults status to `final` independent of author. The schema describes `draft` as agent-pushed/awaiting review and `final` as human-approved. Scheduler still requires `scheduled`, so this is false review state, not evidence of automatic publication. [B:1635-1659,1661-1689,2289-2294; `web/src/lib/docs.ts`:22-45; `web/src/db/schema.ts`:889-890]

**Fix/acceptance:** default agent-authored creations to `draft`; test create_doc/post/newsletter and quote body, verify dashboard review state, preserve human-created `final`, and confirm the scheduler cannot claim an unscheduled draft.

**F13. P1: an attachment upload failure does not block a requested scheduled email.** `createEmailDraft` intentionally returns an existing `outboxId` plus `attachmentError` so the agent can repair that same draft. The MCP caller schedules whenever it sees an outbox ID, without checking `attachmentError`, on both create and revise. A queued message may therefore send without the attachment its body promises. The route flow was exercised with a stub; no message was sent. [B:1835-1852,1888-1933; `web/src/lib/email-outbox.ts`:362-368,108-134]

**Fix/acceptance:** attachment failures must leave the draft available but unscheduled, or unschedule an existing revision safely. Read back the same draft ID, repair the attachment, then schedule only after all requested files are present; prove no send occurs in an isolated ticker test.

**F14. P1: retry after an uncertain email/campaign acknowledgement can duplicate an external action.** If Gmail accepts a send and later local mirror persistence fails, the catch path marks the outbox row failed although Gmail may have delivered; retry blocks only `sent`, not a retained provider acceptance. Separately, repeating `mark_campaign_email_sent` increments from the current step again because it has no expected-step/acknowledgement ID. These are source-level retry risks, not observed duplicate sends. [B:408-420,1527-1555; `web/src/lib/email-outbox.ts`:163-170,218-311]

**Fix/acceptance:** persist provider acceptance and reconcile local state without resending; make a campaign acknowledgement idempotent with a stable send ID or expected-step conditional. Inject a post-acceptance DB failure and repeat the same mocked acknowledgement; exactly one provider action and one sequence advance must result.

**F15. P1/P2: an `ai_signal` batch can process twice the requested limit.** The runner uses `cap` for unscored work and separately takes up to another `cap` partial-roster backfill set. With `limit:1`, as many as two companies can enter processing; at `500`, as many as 1,000. Credit cost depends on cache/vendor dedup, so this is a double company-work bound, not proof credits always double. [B:991-1002,2642-2646; `web/src/lib/funnel-stages.ts`:240-251,366-390]

**Fix/acceptance:** subtract already-attempted companies from the partial-roster budget or build one bounded worklist. Assert at most 1 and at most 500 driver invocations for mixed queue/backfill fixtures; measure actual provider spend separately.

**F16. P2: email attachment retrieval supplies the local message UUID to Gmail.** The handler resolves metadata using the local `email_messages.id`, then passes that same ID to `fetchAttachment`, which constructs Gmail's `/messages/{id}/attachments/...` URL. Local rows also store Gmail's separate `gmailId`. This likely makes the documented attachment fetch fail, though no remote attachment read was attempted. [B:2124-2157; `web/src/lib/gmail.ts`:216-249]

**Fix/acceptance:** select and pass `gmailId`, and verify the requested attachment ID belongs to that message before fetching. A mocked URL test must prove the provider receives the Gmail ID while the public tool continues to accept the local row ID.

**Other bounded issues:** an existing-prospect update parses but ignores `video_url`/`video_description` (B:1285-1287,1301-1323); `add_campaign_company` advertises empty `next_send_at` as clear but rejects it, and can lazily create the campaign before validating the date (B:1375-1401). Both were exercised only in an isolated handler harness. Fix the smallest contract mismatch and test the preserved/clear behavior before adding new tools.

## 5. Tool portfolio: keep, improve, add, retire

Every currently advertised tool is assigned below. Family counts sum to 62. This is a task-based exposure recommendation, not a claim that tool count by itself measures quality.

### Brain and workspace: 8

Keep `query`, `get_entity`, `list_open_loops`, `search_workspace`, `get_recent_activity`, `list_clients`, `run_brain_cycle`, and `get_brain_cycle`.

Improve search/dossier contracts, freshness, scope, pagination, and terminal-state handling. Expose the two cycle tools as explicit maintenance operations rather than requiring a refresh on normal reads. Do not merge brain knowledge search and component lookup into an ambiguous “search everything” tool.

### Outreach and campaigns: 11

Keep `list_outreach`, `set_outreach_brain`, `create_campaign`, `add_campaign_company`, `list_campaigns`, `set_campaign_templates`, `campaign_stats`, `get_due_follow_ups`, `mark_campaign_email_sent`, `stop_campaign_company`, and `newsletter_subscribe`.

Prioritize scoped reads, safe replay, field-preservation semantics, and correct video updates. Newsletter enrollment is an external action, not a harmless final step to run automatically after every completed sequence. Do not replace task-specific campaign sequencing with generic row mutation.

### Voice and documents: 13

Keep `get_voice_lessons`, `lint_voice_check`, `create_doc`, `create_post`, `create_newsletter`, `set_newsletter_subject`, `set_channel_appendix`, `list_docs`, `get_doc`, `write_doc`, `list_doc_versions`, and `get_doc_diff`. Keep `lint_voice_text` available as a compatibility alias; stop presenting it as the separate canonical workflow after consolidation.

Preserve surface-specific creation, human review, versions, and hard body lint. The subject/appendix tools deliberately document advisory lint today; either keep that distinction explicit or make a deliberate product decision to hard-gate them, not an accidental migration.

### Email: 3

Keep `list_emails`, `get_email`, and `create_email_draft`. Improve bounded output, account identity, complete revision payloads, upload-based attachments, and explicit scheduling authorization. A separate scheduling operation is justified if scheduled sending remains agent-accessible; removing the optional field without a compatibility plan would break callers.

### Short links: 2

Keep `create_short_link` and `list_short_links`. Preserve opaque generated slugs; make list output paginated and complete for large stores.

### Components, people, and video: 8

Keep `list_component_types`, `get_component`, `search_components`, `link_components`, `list_links`, `get_person`, `get_email_attachment`, and `create_video`.

Add **one registry-driven `list_components`** only if filtered/paged enumeration cannot be made clear through existing list/search tools. Require `kind`, bounded pagination, stable order, and optional existing ownership/status filters. Do not add 21 bespoke list tools or a generic arbitrary-SQL tool. Prefer complete existing projections over another “get draft” or “get person attachments” tool.

### Quotes and estimating: 4

Keep `create_quote`, `update_quote`, `list_quotes`, and `project_actuals`. Fix atomicity and validation before adding quote capabilities. Never add MCP send/sign/accept operations to make the workflow appear complete; those are deliberately human/client actions.

### Funnels: 10

Keep `funnel_stats`, `list_funnel_items`, `create_funnel`, `create_funnel_run`, `scrape_funnel_company`, `add_funnel_items`, `run_funnel_stage`, `list_funnel_schedules`, `set_funnel_schedule`, and `record_funnel_verdict`.

Add funnel/run filtering and selection to existing discovery tools, rather than immediately adding more tools. Make the selected/default run explicit, expose data-quality warnings and paid-work outcomes, and reconcile the outdated “every non-soft stage passes” promotion wording with the actual configured promotion rules. Preserve runtime stage parameters and credit limits.

### OAuth administration: 3

Keep `list_oauth_apps`, `create_oauth_app`, and `update_oauth_app` for authorized maintenance. Prefer hiding them from ordinary business drafting/search sessions rather than deleting them. Make whole-list redirect replacement, secret-return behavior, and custom-scheme validation explicit. Do not put OAuth secrets in generic component cards or feedback.

### What should not be built now

No new issue tracker, universal CRUD/action tool, arbitrary SQL escape hatch, per-kind MCP boilerplate, generalized job framework, automatic feedback-to-ticket firehose, or breaking tool deletion based on this small audit sample. Fixing existing schemas and handlers has stronger evidence than adding a large new surface.

## 6. Feedback ownership decision

### What the current systems actually do

**Feedback-server is an intake log, not a work queue.** Its four tools mint a one-use code, submit, list, and fetch a screenshot. Records contain source/message, optional severity/rating/agent ID, and optional screenshot, but no assignee, issue status, resolution, issue link, or update/close tool. Reads do not consume codes; submissions require a fresh one-use code with a ten-minute lifetime. In an OAuth connection, minting the code explicitly avoids treating the OAuth bearer as a submission code. [FB:src/mcp.ts:27-140; FB:src/db.ts:13-44,56-96]

**Actual feedback exists, but demand is not measured.** The latest global page returned 30 records, IDs 52-81, across multiple apps/skills, including test-like entries. The exact `source="basalt"` query returned entry **81**, dated **2026-11-25**, reporting a `list_docs`/`get_doc` inconsistency. Entry **67** mixed positive business-lens feedback with confusion about Basalt diff direction. The aliases `madcactus-dashboard`, `madcactus`, and `basalt-mcp` returned no exact-source matches. These are bounded observations, not a complete corpus, current reproductions, or proof that no related Linear issue exists. No screenshots were retrieved.

**Basalt does not currently own a feedback object.** It has no registered feedback/Linear-issue component or dedicated feedback table in the inspected code. Its dashboard widget import is aliased to a function returning `null` because the package is still Solid-1-built. Restoring capture is a compatibility task, not a reason to build a tracker. Basalt already has an optional Linear overview, but it filters to issues assigned to the key owner and displays at most eight, so it is not a complete intake queue. Live configuration/rendering was not checked. [R:478-500; web/src/feedback-widget-stub.ts:1-7; web/vite.config.ts:49-55; web/src/lib/overview.ts:115-162]

The ticket's word “results” is ambiguous voice-transcription terminology. No standalone Results subsystem was established. Funnel stage results are business verdicts, not a suitable feedback table. Do not invent a product requirement from that word.

### Confidentiality must be fixed before richer capture

The reviewed feedback HTTP code publicly mints intake codes. The MCP connection accepts such a code, then exposes list/screenshot tools without a separate owner-read check, unlike REST reads. No attack was executed, token minted, or production exploitability established. The source-level confidentiality concern is concrete enough to require remediation before confidential capture. Review OAuth owner authentication at the same boundary. [FB:src/http.ts:24-32,79-111; FB:src/index.ts:20-47; FB:src/mcp.ts:100-140]

**ASPTR-236** tracks the feedback-server authorization concern. **ASPTR-237** tracks the quote-body approval bypass. Both are parented follow-ups; ASPTR-237 is urgent because accepted quote prose is rendered with the existing signature. These are source-level findings, not confirmed exploitation or a reason to run production mutation tests.

### Decision between the three options

**Keep feedback-server for raw experience evidence, conditionally.** It preserves cross-project ratings, praise, confusion, and sanitized diagnostics without turning everything into committed work. Its access boundary must be repaired, and autonomous agent diagnostics must be explicitly distinguished from quoted user feedback. The current feedback skill requires asking once and using the user's words, while the Basalt server asks agents to report tool failures. Those instructions need one policy; do not impersonate user sentiment.

**Use Linear for accepted bugs/improvements, owners, priority, and closure.** A concrete defect found while working an authorized issue belongs on that issue, or a parented follow-up if genuinely separate. Search for an existing root-cause issue before creating one. Every agent should not create an issue for every rating, learning, duplicate, or successful workaround. Direct-to-Linear reporting is appropriate for clearly actionable authorized work and sensitive concerns; it need not be double-written to feedback.

**Defer a Basalt tracker.** It duplicates permissions, capture, status, deduplication, and closure while coupling non-Basalt feedback to the consulting application. A real Basalt feedback object would require its own table, registry definition/card, admin route, generated migration, and transactional UI. If dashboard convenience becomes necessary, display canonical Linear records or links without copying their lifecycle state.

### Proposed routing policy

1. **Capture:** canonical new Basalt source `basalt`, only after agreeing on the reporting policy. Retain legacy source names. Include attribution, tool/surface, sanitized expected/actual behavior, minimal repro, impact, and known environment/build. Existing message text can hold these fields for the pilot; no schema change is necessary.
2. **Triage:** proposed owner **Collin**, until delegated, reviews at least once every **7 days**. Security/data-loss concerns go directly to the appropriate restricted issue/incident path when authorized, not a weekly public-intake queue.
3. **Deduplicate:** search by tool + symptom/root cause and service-qualified feedback ID. One canonical issue can cite multiple reports. A tool name alone is not a deduplication key.
4. **Record the decision:** use an existing private Linear intake issue or review note to map each reviewed feedback ID to an issue, duplicate, needs-information, or not-actionable rationale. These are review dispositions, not a new app status machine. Unregistered `feedback`/`linear-issue` kinds must not be invented in `entity_links`.
5. **Close:** the canonical Linear issue carries the fix/PR, verification, or explicit won't-fix/duplicate rationale. A retained feedback row is historical evidence, not a still-open issue. The feedback API cannot currently write back a resolution; the intake note holds that mapping. Do not promise bidirectional sync or reporter notification.

### Acceptance and reasons to revisit

Run a **four-week pilot**, proposed rather than already measured: review once per seven days; account for every Basalt-related record in each explicitly bounded reviewed batch; give every accepted item one canonical issue and owner; require verification/rationale on every closure. Start by reproducing/searching entry 81 and classifying entry 67, without assuming either deserves a new issue.

Before capture is widened, isolated feedback-server tests must show that public intake credentials cannot list any source or retrieve screenshots, owner reads work, and intended public submissions still work. Align the Basalt nudge and feedback skill on consent, attribution, redaction, code-first submission, and the destination for failures.

Add one-way promotion/reconciliation only if manual triage exceeds **30 minutes/week for two consecutive weeks**, or **two accepted reports are lost/unlinked within four weeks**. These are proposed decision thresholds, not observed statistics. Keep idempotency and read-back mandatory. Consider a first-class Basalt component only for an approved need such as Basalt-native relationships, role-scoped client access, or retention requirements that the two existing services cannot meet.

**No bulk migration now.** Later consolidation requires a complete source/consumer inventory, redaction/access policy, backup, preserved service-qualified IDs/timestamps/attribution, screenshot access mapping, a reversible dedup dry run, and verification before old storage becomes read-only. Uncontrolled dual writes would create the inconsistency this ticket is trying to remove.

## 7. Ordered implementation backlog and acceptance checks

1. **Protect quote integrity (F2/F3/F11).** Preflight, atomic update, commit-time draft guard, immutable non-draft quote body through every write path, and financial validation. Tests prove rejected writes leave title/body/items/version unchanged and cannot alter signed terms.
2. **Repair the session and error contracts (F1/F7).** Publish session inputs on prerequisite reads, define missing-session behavior, add route-level schema-driven read/write tests, and standardize actionable execution errors. Do not “fix” by disabling read gates.
3. **Make external effects explicit and safe (F4/F9/F13-F15).** Remove refresh from normal knowledge reads; require explicit intent for scheduling, subscriptions, OAuth changes, and paid automation; fail closed on attachment errors; make post-acceptance retries safe; honor paid batch caps.
4. **Correct human-review states and read completeness (F5/F6/F8/F12/F16).** Ensure agent creates remain drafts; add source refs, freshness, scoped paging, honest truncation, complete draft projections, and compact/usable attachment navigation.
5. **Improve idempotency and observability (F7/F9/F14).** Use request IDs/expected versions or steps only where replay matters; expose terminal states and partial results; read back after unconfirmed writes.
6. **Reduce overlap and close the feedback loop (F10/section 6).** Align descriptions, recommend one lint preflight, retain compatibility aliases, route actionable work to Linear, and define triage/closure ownership before automating.

This order is consequence-driven, not a time estimate. Business-tool items can become parented follow-ups under ASPTR-233 after the review is accepted. Feedback authorization (ASPTR-236) and quote-body integrity (ASPTR-237) are already parented follow-ups. No bulk backlog was created.

## 8. Verification and maintenance

### Checks run

- Read the linked issue in full; it was already **In Progress** and was not moved backward.
- Connected to the live Basalt server and compared all 62 advertised names to source definitions.
- Independently extracted definitions and handlers: **62 unique definitions = 62 handlers**. This checks routing presence only, not schema/behavior correctness.
- Checked the thirteen prerequisite read schemas listed in F1: twelve omit the session field; `list_oauth_apps` includes it.
- Reproduced the shared-read/named-write mismatch using the pure ledger in memory. No database was used.
- Ran the existing isolated test subset with a dummy database URL: **41 passed, 0 failed**, 236 assertions across `read-gate.test.ts`, `registry.test.ts`, `voice-lint.test.ts`, and `quotes.test.ts`. These test helpers, not the full MCP request workflows, which explains why the contract defects can coexist with green tests.
- Two separate parented Linear follow-ups were created for the source-level feedback-read authorization concern (**ASPTR-236**) and the signed-quote-body write bypass (**ASPTR-237**). Neither finding was exploit-tested or reproduced against production data.
- No application source/schema/migration changes, paid stage calls, attachment downloads, sends, or production write-tool tests were performed. No browser/dashboard or full build/typecheck was needed for this document-only deliverable.

Runnable isolated check, from the repository root:

```sh
cd web
DATABASE_URL=postgres://dummy@localhost:5/dummy bun test \
  src/lib/read-gate.test.ts src/lib/registry.test.ts \
  src/lib/voice-lint.test.ts src/lib/quotes.test.ts
bun -e 'import assert from "node:assert/strict"; import {clearLedger,noteRead,requireRead,sessionKey} from "./src/lib/read-gate.ts"; clearLedger(); noteRead(sessionKey(undefined),"doc:synthetic"); assert.equal(requireRead(sessionKey("audit-session"),"doc:synthetic","get_doc").ok,false); assert.equal(requireRead(sessionKey(undefined),"doc:synthetic","get_doc").ok,true); console.log("session mismatch reproduced")'
```

The second command proves the current mismatch; it is not a desired future regression contract. Once F1 is fixed, replace it with a schema-driven route test showing the supported happy path and cross-session rejection.

### How to keep this working

Use a small fixed workflow suite, not tool-count targets: discover/open a source; read/edit a draft; reject a bad quote without changes; retry one campaign step; page a large link graph; inspect/resume a failed job; capture/triage/close feedback. Run write cases only against isolated fixtures.

For each scenario, retain the task, allowed side effects, expected record state, call transcript with sensitive content removed, and deterministic assertions. Track completion rate, repair calls, duplicate/partial writes, missing-source rate, output bytes, and provider spend. Establish baselines before imposing numeric performance targets. Run the suite when schemas, guards, providers, or deployment topology change.

Add low-cost, redacted invocation diagnostics around the existing route: tool, duration, outcome/error code, build revision, correlation ID, and affected opaque record IDs. Never record email bodies, uploaded secrets, bearer keys, OAuth client secrets, or full argument blobs by default. Use this evidence to decide which aliases to retire and which missing tools agents actually need.

**Next action:** address ASPTR-236's confidentiality boundary, then start the quote-integrity/session-contract fixes. Accept the proposed intake/Linear ownership policy before automating promotion. Do not start by building feedback CRUD in Basalt.
