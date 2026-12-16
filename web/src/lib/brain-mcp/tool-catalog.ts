import { OUTREACH_STAGES } from "~/db/schema";

/** The MCP tool catalog: name, teaching description, input schema — pure data.
 *  The dispatch (tools/call switch) stays in web/src/routes/api/brain-mcp.ts.
 *  Agents adding a tool: add the definition here, its case there. */
export const TOOLS = [
	{
		name: "query",
		description:
			"Search the company brain — the distilled memory of our clients and our own work: entity pages (what we know about a company), facts (verified specifics with confidence), takes (conclusions with weight), and open loops (who owes what, unanswered threads, with due dates). CALL THIS whenever a task touches a client or past work — before outreach, quotes, project planning, or writing to a client: one query beats re-deriving context from raw records. Examples: 'what do we know about Customs Data Lock', 'who owes us a reply', 'what did we promise CDL last quarter'. The response reports freshness; refreshing is explicit via run_brain_cycle. If it returns little, try get_entity(<company>) for the full dossier or search_components for specific records.",
		inputSchema: {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		},
	},
	{
		name: "get_entity",
		description:
			"Full brain dossier for one client/company: distilled brief, durable facts, conclusions (takes), and open loops. Use for any client-specific question. Ambiguous names return candidate matches instead of guessing.",
		inputSchema: {
			type: "object",
			properties: {
				client: { type: "string", description: "Client name (fuzzy match, aliases work)" },
			},
			required: ["client"],
		},
	},
	{
		name: "list_open_loops",
		description:
			"Open commitments and unanswered threads across all clients — what is waiting on whom.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "run_brain_cycle",
		description:
			"Start a brain refresh cycle (sync entities, detect loops, extract facts, consolidate takes) in the background. Returns { id } immediately — poll get_brain_cycle with it until status is done or failed.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "get_brain_cycle",
		description:
			"Status of a brain cycle run: pass the id from run_brain_cycle, or call with no args for the 10 most recent runs.",
		inputSchema: {
			type: "object",
			properties: { id: { type: "string", description: "run id from run_brain_cycle" } },
		},
	},
	{
		name: "search_workspace",
		description:
			"Full-text search across synced email, documents, and projects. Use after the memory tools for recent specifics.",
		inputSchema: {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		},
	},
	{
		name: "get_recent_activity",
		description: "What changed recently across the workspace: email/doc counts, latest emails and docs, active projects, open deliverables.",
		inputSchema: {
			type: "object",
			properties: { days: { type: "number", description: "lookback window, default 14" } },
		},
	},
	{
		name: "list_clients",
		description: "List all client companies (for resolving get_entity arguments).",
		inputSchema: { type: "object", properties: {} },
	},
	// ── Outreach prospects (brain wiring) ──
	{
		name: "list_outreach",
		description:
			"List outreach prospects with their brain wiring: brain_url, activity key, and video_url. Use to check which prospect a brain belongs to, to read the current activity key before updating it, or to see which prospects have outreach videos linked.",
		inputSchema: {
			type: "object",
			properties: { chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" } },
		},
	},
	{
		name: "set_outreach_brain",
		description:
			'Create or update an outreach prospect\'s brain wiring. Matches by company (case-insensitive; creates the prospect if unknown). Set brain_url (e.g. https://<name>.madcactus.org) and brain_activity_key (the brain\'s ACTIVITY_KEY) so the dashboard can pull /activity. Set video_url to the CAP share link once the outreach video is recorded (the dashboard then serves the tracked /v/:id email link). Omit brain_activity_key / video_url to leave them unchanged. Omit stage to leave it unchanged; stages: ' + OUTREACH_STAGES.join(" → ") + ". The ICP fit fields are research facts (region, revenue_band, tech_team). ai_interest fills ONLY from observed behavior (gate fired → high; click without return → some; sequence ended silent → none) — never guess it. icpApproved is UI-only: the human approves fit. Read-before-write gate: updating an EXISTING prospect requires a prior list_outreach or get_prospect read this session; creating a new prospect is unrestricted (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				company: { type: "string", description: "prospect company name (matched case-insensitively)" },
				brain_url: { type: "string" },
				brain_activity_key: { type: "string", description: "omit to leave the existing key unchanged" },
				video_url: { type: "string", description: "CAP share URL for the outreach video; empty string clears it" },
				video_description: { type: "string", description: "what the video shows / why it exists; shown in the dashboard" },
				stage: { type: "string", enum: [...OUTREACH_STAGES], description: "omit to leave unchanged" },
				contact_name: { type: "string" },
				email: { type: "string" },
				notes: { type: "string" },
				region: { type: "string", description: "ICP fit: e.g. Indiana / Midwest" },
				revenue_band: { type: "string", description: "ICP fit: e.g. $30-70M" },
				tech_team: { type: "string", enum: ["unknown", "none", "small", "large"] },
				ai_interest: { type: "string", enum: ["unknown", "none", "some", "high"], description: "behavior only: gate fired → high; click no return → some; silent → none" },
				source_note: { type: "string", description: "where the row came from + which finding elicited any response" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["company"],
		},
	},
	// ── Campaigns (email sequences) ──
	{
		name: "create_campaign",
		description: "Create an outreach campaign (a named email-sequence container). Companies attach with add_campaign_company.",
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string" },
				description: { type: "string" },
			},
			required: ["name"],
		},
	},
	{
		name: "add_campaign_company",
		description:
			"Add or update a company in a campaign's target list. Resolves the campaign by campaign_id, or lazily creates it by campaign_name. Upserts on (campaign, company). sequence_step starts at 1; set next_send_at to when the first email should go and next_email_note to what it should say (the finding). Read-before-write gate: for an existing campaign, call list_campaigns or campaign_stats first (chat_uuid scopes the ledger); lazily-created campaigns are exempt.",
		inputSchema: {
			type: "object",
			properties: {
				campaign_id: { type: "string" },
				campaign_name: { type: "string", description: "resolved case-insensitively; created if unknown" },
				company_name: { type: "string" },
				contact_email: { type: "string" },
				next_send_at: { type: "string", description: "ISO timestamp; empty string clears it" },
				next_email_note: { type: "string", description: "what the next email should say — the finding for this touch" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["company_name"],
		},
	},
	{
		name: "list_campaigns",
		description:
			"Campaigns with their frozen templates (subject+body per touch, on the campaign — never a doc) and their target companies (step, next_send_at, note) with each company's linked CRM board stage.",
		inputSchema: {
			type: "object",
			properties: { chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" } },
		},
	},
	{
		name: "set_campaign_templates",
		description:
			"Set a campaign's full email sequence — the frozen copy lives ON the campaign. touches: [{step, subject, body}] with {{slots}} for the per-company fill (first_name, company, watch_sentence, finding_1..3, link, owner_role). EVERY body is voice-linted (surface=email) before persisting; any avoid-violation rejects the whole call with per-touch violations — nothing is saved partially. Replaces the campaign's templates wholesale. Read-before-write gate: call list_campaigns or campaign_stats first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				campaign_id: { type: "string" },
				campaign_name: { type: "string", description: "resolved case-insensitively" },
				touches: {
					type: "array",
					items: {
						type: "object",
						properties: {
							step: { type: "number", description: "1-based sequence position" },
							subject: { type: "string" },
							body: { type: "string" },
						},
							required: ["step", "subject", "body"],
					},
				},
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["touches"],
		},
	},
	{
		name: "campaign_stats",
		description:
			"Gmail-grounded per-campaign stats: for each company — sends, first/last sent, replied, reply count, last reply snippet — plus totals (companies touched, emails sent, companies replied, reply rate) and per-touch reply counts. Replies are counted from synced inbound messages from the exact contact after the first linked send; no stage flags. Omit campaign args for all campaigns.",
		inputSchema: {
			type: "object",
			properties: {
				campaign_id: { type: "string" },
				campaign_name: { type: "string", description: "resolved case-insensitively" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
		},
	},
	{
		name: "get_due_follow_ups",
		description:
			"Campaign companies whose next_send_at is now or past — the daily send queue. Excludes companies whose board stage is replied/meeting/won/shutdown. Each row: campaign, company, contact email, step, note.",
		inputSchema: {
			type: "object",
			properties: { chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" } },
		},
	},
	{
		name: "mark_campaign_email_sent",
		description:
			'Record that this company\'s step-N email went out and schedule the next. Advances sequence_step; next_send_at = sent_at + cadence delta. cadence "rung-1" (findings ladder): day-0 → +5d → +12d, done after step 3. cadence "rung-2" (post-Loom): day-0 → +4d → +8d, done after step 3. After the last step next_send_at goes null — sequence complete (then newsletter_subscribe applies). Optionally set next_email_note for the next touch. Read-before-write gate: the row must have been read this session — list_campaigns or get_due_follow_ups (chat_uuid scopes the ledger).',
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "campaign_companies id" },
				campaign_name: { type: "string" },
				company_name: { type: "string" },
				cadence: { type: "string", enum: ["rung-1", "rung-2"], description: "default rung-1" },
				sent_at: { type: "string", description: "ISO timestamp, default now" },
					next_email_note: { type: "string", description: "omit to leave unchanged" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
		},
	},
	{
		name: "stop_campaign_company",
		description:
			"Kill a company's sequence: next_send_at → null, note prefixed STOPPED:<reason>. Use on reply, bounce, or gate-fired escalation. Read-before-write gate: the row must have been read this session — list_campaigns or get_due_follow_ups (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string" },
				campaign_name: { type: "string" },
				company_name: { type: "string" },
				reason: { type: "string" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
		},
	},
	{
		name: "newsletter_subscribe",
		description:
			"Add an email to The Basalt Dispatch (Resend contact, Basalt Dispatch segment) — the nurture handoff when a rung-1 sequence completes. The shutdown email discloses the add; Resend's unsubscribe is honored.",
		inputSchema: {
			type: "object",
			properties: { email: { type: "string" } },
			required: ["email"],
		},
	},
	// ── Voice ──
	{
		name: "get_voice_lessons",
		description:
			"Collin's voice lessons derived from his real edits. REQUIRED before any doc write: pass chat_uuid (your session id) — doc writes (write_doc/create_doc/create_post/create_newsletter) are REJECTED unless this was called with the same chat_uuid within the last hour and the write carries lessons_reviewed=true, OR the write follows the auto-no bounce with lessons_applied=true. Also pass surface (email|docs|post|newsletter) and genre to get the rules that apply to exactly what you're writing plus the global ones. Returns the top 10 by confidence (default; raise with limit) — the write-time auto-no returns lessons ranked for your specific text instead. known_genres lists the genre vocabulary — REUSE an existing genre instead of inventing near-duplicates.",
		inputSchema: {
			type: "object",
			properties: {
				limit: { type: "number", description: "max lessons returned, default 10" },
				surface: { type: "string", enum: ["email", "docs", "post", "newsletter"], description: "what you are writing — scopes the lessons" },
				genre: { type: "string", description: "freeform subtype within the surface, e.g. marketing|informational|casual — match an existing genre spelling" },
				topic: { type: "string", enum: ["subject", "cta"], description: "fetch only subject- or CTA-learnings — REQUIRED before drafting a newsletter subject or CTA copy" },
				chat_uuid: { type: "string", description: "Your session id — records the lessons review that doc writes gate on. Pass it every time." },
			},
		},
	},
	{
		name: "lint_voice_text",
		description:
			"Check text against Collin's voice patterns BEFORE landing it via write_doc or create_email_draft. Pass surface/genre matching what the text is (post, newsletter, email, plain doc) so only the rules learned for that kind apply. Returns avoid-violations with the rule and fix example — fix them first; writes return the same lint back.",
		inputSchema: {
			type: "object",
			properties: {
				text: { type: "string" },
				surface: { type: "string", enum: ["email", "docs", "post", "newsletter"] },
				genre: { type: "string" },
			},
			required: ["text"],
		},
	},
	{
		name: "lint_voice_check",
		description:
			"One-off voice check for ANY text — no doc, no write, no gates. Returns the avoid-violations (with rule + fix example) AND the top 10 voice lessons ranked for exactly this text. The loop: call this, fix what the violations and lessons flag, call again, and only use the text elsewhere once it comes back clean. Same judgment a write-time auto-no gives, available standalone. Requires surface (email|docs|post|newsletter) so the right rules apply.",
		inputSchema: {
			type: "object",
			properties: {
				text: { type: "string" },
				surface: { type: "string", enum: ["email", "docs", "post", "newsletter"], description: "what the text is — scopes rules and lessons" },
				genre: { type: "string", description: "freeform subtype, match an existing genre spelling" },
			},
			required: ["text", "surface"],
		},
	},
	// ── Docs ──
	{
		name: "create_doc",
		description:
			"Create a plain internal markdown doc (kind=null — NOT a post/newsletter; use create_post/create_newsletter for those) and return its id. doc ids are UUIDs — use this when list_docs has no fitting doc before write_doc. The body is voice-linted BEFORE creation: any avoid-violation REJECTS the call — fix the flagged text and resubmit (no override; if a rule is wrong, tell Collin to disable it). First write attempt auto-no's: the call bounces with the top voice lessons ranked for YOUR text — apply them, then resubmit with lessons_applied=true. Alternatively pass lessons_reviewed=true after get_voice_lessons with your chat_uuid (within 1h).",
		inputSchema: {
			type: "object",
			properties: {
				title: { type: "string" },
				markdown: { type: "string", description: "Optional initial body — must pass voice lint (zero avoid-violations) or the call is rejected." },
				genre: { type: "string", description: "Freeform subtype (marketing|informational|…) — scopes the voice rules. MUST be an existing genre from get_voice_lessons known_genres; new ones need confirm_new_genre=true." },
				confirm_new_genre: { type: "boolean", description: "Set true only when no existing genre fits — mints this genre into the vocabulary." },
				lessons_applied: { type: "boolean", description: "true = you read the lessons returned by the auto-no (or get_voice_lessons) and this text applies them. Required on resubmit." },
lessons_reviewed: { type: "boolean", description: "true = you called get_voice_lessons with this chat_uuid, read the lessons, and this text follows them. Required." },
				chat_uuid: { type: "string", description: "Your session id — must match the chat_uuid used for get_voice_lessons." },
			},
			required: ["title", "lessons_reviewed", "chat_uuid"],
		},
	},
	{
		name: "create_post",
		description:
			"Create a LinkedIn post draft (kind=post). Read get_voice_lessons with surface=post and your chat_uuid first. HARD GATES: the call is REJECTED if the body has any avoid-violation (fix and resubmit — no override). First write attempt auto-no's: the call bounces with the top voice lessons ranked for YOUR text — apply them, then resubmit with lessons_applied=true. Collin previews, edits, and schedules it in the dashboard; you never schedule or publish. Drafts only.",
		inputSchema: {
			type: "object",
			properties: {
				title: { type: "string", description: "Internal title — the post body is the markdown." },
				markdown: { type: "string", description: "Post body — plain markdown, no headings; it renders as LinkedIn text. Must pass voice lint (zero avoid-violations)." },
				genre: { type: "string", description: "Freeform subtype, e.g. marketing|casual|story — MUST reuse an existing genre from get_voice_lessons known_genres; new ones need confirm_new_genre=true." },
				confirm_new_genre: { type: "boolean", description: "Set true only when no existing genre fits — mints this genre into the vocabulary." },
				lessons_applied: { type: "boolean", description: "true = you read the lessons returned by the auto-no (or get_voice_lessons) and this text applies them. Required on resubmit." },
lessons_reviewed: { type: "boolean", description: "true = you called get_voice_lessons with this chat_uuid, read the lessons, and this text follows them. Required." },
				chat_uuid: { type: "string", description: "Your session id — must match the chat_uuid used for get_voice_lessons." },
			},
			required: ["title", "markdown", "lessons_reviewed", "chat_uuid"],
		},
	},
	{
		name: "create_newsletter",
		description:
			"Create a Basalt Dispatch newsletter issue draft (kind=newsletter). The doc title IS the email subject — set a real subject as the title (or refine it after with set_newsletter_subject). Read get_voice_lessons with surface=newsletter and your chat_uuid first — fetch topic=subject AND topic=cta lessons too (subject and CTA have their own learnings). HARD GATES: the call is REJECTED if the body has any avoid-violation (fix and resubmit — no override). First write attempt auto-no's: the call bounces with the top voice lessons ranked for YOUR text — apply them, then resubmit with lessons_applied=true. Channel CTA copy goes through set_channel_appendix (never in the body markdown). Collin previews (email + web), edits, and schedules it; you never send. Drafts only.",
		inputSchema: {
			type: "object",
			properties: {
				title: { type: "string", description: "The email subject / issue headline — doubles as the subject line" },
				markdown: { type: "string", description: "Issue body prose — no Subject: line, no CTA block (use set_channel_appendix). Must pass voice lint (zero avoid-violations)." },
				genre: { type: "string", description: "Freeform subtype, e.g. marketing|informational — MUST reuse an existing genre from get_voice_lessons known_genres; new ones need confirm_new_genre=true." },
				confirm_new_genre: { type: "boolean", description: "Set true only when no existing genre fits — mints this genre into the vocabulary." },
				lessons_applied: { type: "boolean", description: "true = you read the lessons returned by the auto-no (or get_voice_lessons) and this text applies them. Required on resubmit." },
lessons_reviewed: { type: "boolean", description: "true = you called get_voice_lessons with this chat_uuid, read the lessons, and this text follows them. Required." },
				chat_uuid: { type: "string", description: "Your session id — must match the chat_uuid used for get_voice_lessons." },
			},
			required: ["title", "markdown", "lessons_reviewed", "chat_uuid"],
		},
	},
	{
		name: "set_newsletter_subject",
		description:
			'Set the subject line of a newsletter issue (kind=newsletter). The doc title IS the subject — this renames the doc, and the same text becomes the email subject and the web headline. Never put the subject in the body markdown. Runs Collin\'s voice lint on the subject and returns warnings (advisory — the subject lands regardless); fix flagged wording before or after, Collin reviews in the dashboard. Read-before-write gate: call get_doc(doc_id) first (chat_uuid scopes the ledger).',
		inputSchema: {
			type: "object",
			properties: {
				doc_id: { type: "string" },
				subject: { type: "string", description: "The email subject line / issue title" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["doc_id", "subject"],
		},
	},
	{
		name: "set_channel_appendix",
		description:
			'Set the AFTER-THE-BODY copy (CTA block) of a newsletter issue for one channel — channel: "email" or "web". This is the ONLY place channel-specific copy goes; never write channel CTAs into the body markdown. New issues already carry the default /brain CTA here — overwrite it only when Collin asks for different copy. Runs Collin\'s voice lint (surface=newsletter) and returns warnings (advisory — the copy lands regardless). Read-before-write gate: call get_doc(doc_id) first (chat_uuid scopes the ledger).',
		inputSchema: {
			type: "object",
			properties: {
				doc_id: { type: "string" },
				channel: { type: "string", enum: ["email", "web"] },
				content: { type: "string", description: "markdown rendered after the issue body" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["doc_id", "channel", "content"],
		},
	},
	{
		name: "list_docs",
		description:
			"List markdown docs (id, title, kind, genre, status, version, updatedAt). status=draft means an agent write awaits human review. Pass kind=post|newsletter|docs (docs = plain) to filter.",
		inputSchema: {
			type: "object",
			properties: { kind: { type: "string", enum: ["post", "newsletter", "docs"] } },
		},
	},
	{
		name: "get_doc",
		description:
			"Get a doc's current markdown. (Collin's voice rules are NOT docs anymore — they live in the brain: query/get_entity surfaces lessons derived from his real edits.)",
		inputSchema: {
			type: "object",
			properties: {
				doc_id: { type: "string" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["doc_id"],
		},
	},
	{
		name: "write_doc",
		description:
			"Write into a markdown doc as an attributed agent edit. mode: append (default) adds a section; replace rewrites the body. HARD GATES: the write is REJECTED (nothing lands) if the text has any avoid-violation — fix and resubmit; no override exists, if a rule is wrong tell Collin to disable it — First write attempt auto-no's: the call bounces with the top voice lessons ranked for YOUR text — apply them, then resubmit with lessons_applied=true. On success the write lands as an agent version and re-opens the doc for human review (status=draft). Pass genre to tag/retag the doc (marketing|informational|casual…) so its edits teach and lint under the right scope — reuse an existing genre from get_voice_lessons known_genres. Read-before-write gate: call get_doc(doc_id) first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				doc_id: { type: "string" },
				content: { type: "string", description: "Must pass voice lint (zero avoid-violations scoped to the doc's kind+genre) or the write is rejected." },
				chat_uuid: { type: "string", description: "Your session id — must match the chat_uuid used for get_voice_lessons." },
				lessons_applied: { type: "boolean", description: "true = you read the lessons returned by the auto-no (or get_voice_lessons) and this text applies them. Required on resubmit." },
lessons_reviewed: { type: "boolean", description: "true = you called get_voice_lessons with this chat_uuid, read the lessons, and this text follows them. Required." },
				mode: { type: "string", enum: ["append", "replace"] },
				genre: { type: "string", description: "Tag/retag the doc — scopes which voice rules lint it and which lessons its edits teach. MUST reuse an existing genre; new ones need confirm_new_genre=true." },
				confirm_new_genre: { type: "boolean", description: "Set true only when no existing genre fits — mints this genre into the vocabulary." },
			},
			required: ["doc_id", "content", "lessons_reviewed", "chat_uuid"],
		},
	},
	{
		name: "list_doc_versions",
		description:
			"Version history of a doc (version number, author agent|human, timestamps) — how humans edited what agents wrote.",
		inputSchema: {
			type: "object",
			properties: { doc_id: { type: "string" } },
			required: ["doc_id"],
		},
	},
	{
		name: "get_doc_diff",
		description:
			"Word-level diff of one doc version vs the previous — exactly what the human changed in an agent write. Returns {parts:[{value, added?, removed?}]}.",
		inputSchema: {
			type: "object",
			properties: {
				doc_id: { type: "string" },
				version: { type: "number", description: "version number from list_doc_versions" },
			},
			required: ["doc_id", "version"],
		},
	},
	// ── Short links ──
	{
		name: "create_short_link",
		description:
			"Create a tracked short link /l/<slug> that 302s to target and counts every human click (bots/prefetchers are filtered) — click-through tracking for social posts, lead magnets, etc. Put UTM params in target; the shared link stays clean. The slug is a generated unguessable key (never chosen) — call list_short_links first to see existing links, or to report CTR per link/post. Pass doc_id when the link ships inside a specific post/newsletter — that ties clicks to the doc for conversion attribution. Returns the ready-to-share url.",
		inputSchema: {
			type: "object",
			properties: {
				target: { type: "string", description: "Destination URL, must start with http(s):// — UTM params go here" },
				doc_id: { type: "string", description: "Optional: docs.id of the post/newsletter this link ships in — attaches the link for per-doc click attribution" },
			},
			required: ["target"],
		},
	},
	{
		name: "list_short_links",
		description:
			"All short links with click counts (human clicks only) and the attached post/newsletter when set, most-clicked first. Read before create_short_link to check for an existing slug, or to report CTR per link/post.",
		inputSchema: { type: "object", properties: {} },
	},
	// ── Email ──
	{
		name: "list_emails",
		description:
			"List recent inbox threads (or search with q using Gmail search syntax like 'from:eric newer_than:30d'). Read before writing cold emails or follow-ups.",
		inputSchema: {
			type: "object",
			properties: { q: { type: "string" }, limit: { type: "number" } },
		},
	},
	{
		name: "get_email",
		description: "Read a full thread (all messages, plain text bodies).",
		inputSchema: {
			type: "object",
			properties: { thread_id: { type: "string", description: "emailThreads row id from list_emails" } },
			required: ["thread_id"],
		},
	},
	{
		name: "create_email_draft",
		description:
			"Create an email for Collin to review in the dashboard Drafts tab. Read get_voice_lessons FIRST and pre-check with lint_voice_text (surface=email). HARD GATE: any avoid-violation REJECTS the call before anything is saved — fix the flagged text and resubmit; nothing lands until it's clean. First write attempt auto-no's: the call bounces with the top voice lessons ranked for YOUR text — apply them, then resubmit with lessons_applied=true. To revise a draft you already created, pass its draft_id (same fields) instead of creating a new one. NEVER hand-write a sign-off (Thanks,/Best,/— Collin) at the end of the body — the footer/signature is appended at send time from the signature field, and a hand-written one lands doubled above it; end the body on your last content line. The human sends by default; pass send_at (ISO) to schedule auto-send via the outbox ticker — the voice gate applies either way. Pass chat_uuid = your session id for provenance. Attachments: pass absolute server-local file paths; each caps at 20MB, total at ~24MB (Gmail's send limit). Read-before-write gate: revising via draft_id requires a prior get_email_draft(id) read — it returns the full draft (complete body) — new drafts are unrestricted (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				to: { type: "string" },
				cc: { type: "string", description: "comma-separated Cc addresses" },
				bcc: { type: "string", description: "comma-separated Bcc addresses" },
				subject: { type: "string" },
				body: { type: "string" },
				draft_id: { type: "string", description: "outbox id from a previous create_email_draft — updates that draft in place instead of creating a new one" },
				lessons_applied: { type: "boolean", description: "true = you read the lessons returned by the auto-no (or get_voice_lessons) and this text applies them. Required on resubmit." },
chat_uuid: { type: "string" },
				thread_id: { type: "string", description: "set for replies" },
				send_at: { type: "string", description: "ISO timestamp — schedules the draft for auto-send via the outbox ticker; omit for a plain draft" },
				campaign_company_id: { type: "string", description: "campaign_companies id — links this send to its campaign company for Gmail-grounded stats (list_campaigns has ids)" },
				campaign_step: { type: "number", description: "which touch of the campaign sequence this email is (1-based)" },
				signature: { type: "string", enum: ["full", "plain", "none"], description: "outbound footer: full (branded), plain (just 'Collin'), none. Omit = auto: campaign drafts get plain, everything else full" },
				signature_text: { type: "string", description: "verbatim footer text overriding the branded variant (the human may edit this in the composer; preserve an existing draft's signature_text on revise unless asked)" },
				attachments: { type: "array", items: { type: "string" }, description: "absolute server-local file paths to attach (works on create AND draft_id revisions; ≤20MB each, ≤24MB total)" },
			},
			required: ["to", "subject", "body"],
		},
	},
	// ── Components (registry-driven generic tools) ──
	{
		name: "list_component_types",
		description:
		"THE MAP OF THE BUSINESS. Every first-class component with a teaching description of what it IS. Call this before hand-rolling any tool or query — every kind has a get_<kind> read (get_issue, get_company, get_quote, …), and components are addressable as {kind, id} in search_components, link_components, and @[kind:id] mentions in docs.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "get_person",
		description:
			"Everything about one person: all their email addresses, recent email to/from any of them (with attachment names), their companies, projects, quotes, invoices, deliverables, outreach lifecycle stage, meetings, docs that mention them, and the brain dossier (facts, open loops, timeline). Resolve by id or fuzzy name/email. Use this for any 'what do we know about Eric' question — do NOT hand-roll per-table queries.",
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string", description: "person name or an email address — fuzzy over contact names, exact over addresses" },
				id: { type: "string", description: "contact uuid (from search_components)" },
			},
		},
	},
	{
		name: "get_email_attachment",
		description:
			"Fetch an email attachment's BYTES on demand — sync stores metadata only (nothing on disk), so this is the one path to the content. Pass message_id + attachment_id from get_person recent_email. Returns base64 content + filename/size/type. Use it when you actually need the file (a signed PDF, a spreadsheet).",
		inputSchema: {
			type: "object",
			properties: {
				message_id: { type: "string", description: "email_messages.id (uuid)" },
				attachment_id: { type: "string", description: "Gmail attachmentId from the message's attachments metadata" },
			},
			required: ["message_id", "attachment_id"],
		},
	},
	{
		name: "search_components",
		description:
			"Search every registered component at once (titles, subtitles, searchable columns). Returns kind+id+title hits — feed each id into its kind's get_<kind> read (list_component_types names them). workspace-search stays for raw brain retrieval; this is the component-level finder.",
		inputSchema: {
			type: "object",
			properties: { q: { type: "string" }, chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" } },
			required: ["q"],
		},
	},
	{
		name: "link_components",
		description:
			"Cross-reference two components (from → to). Ownership NEVER goes here — real FKs own rows; this records references/mentions (e.g. video relates-to prospect, doc mentions company). Idempotent. Read-before-write gate: read BOTH endpoints first (their get_<kind> read, search_components, or list_links hits also register — chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				from_kind: { type: "string" },
				from_id: { type: "string" },
				to_kind: { type: "string" },
				to_id: { type: "string" },
				link_type: { type: "string", description: "default 'references'" },
				context: { type: "string", description: "why this link exists" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["from_kind", "from_id", "to_kind", "to_id"],
		},
	},
	{
		name: "list_links",
		description: "All links for one component with resolved cards — entity_links both directions plus declared FK owners/children.",
		inputSchema: {
			type: "object",
			properties: {
				kind: { type: "string" },
				id: { type: "string" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["kind", "id"],
		},
	},
	{
		name: "create_video",
		description:
			"Record an outreach video (CAP share link or mp4 URL) as a first-class video component. Pass prospect (company name, fuzzy — created if unknown) to own it; the tracked email link is /v/<video-id>. Watch telemetry lands on the video row automatically.",
		inputSchema: {
			type: "object",
			properties: {
				url: { type: "string", description: "CAP share URL or direct .mp4 URL" },
				title: { type: "string", description: "what the video is; defaults to 'Outreach video — <company>'" },
				description: { type: "string", description: "what it shows / why it exists" },
				prospect: { type: "string", description: "prospect company name (matched case-insensitively; created if unknown)" },
				prospect_id: { type: "string", description: "outreach_prospects id, alternative to prospect" },
			},
			required: ["url"],
		},
	},
	{
		name: "create_issue",
		description:
			"Create an internal issue in the Linear-lite tracker. Issues are internal work items for Collin + agents (bugs, chores, follow-ups) — NOT client-visible (that's a deliverable). Returns the ISS-<n> key: put it in your branch name / PR title and the GitHub webhook links the PR and moves the issue (merged PR → in_review). Optionally attaches to a project.",
		inputSchema: {
			type: "object",
			properties: {
				title: { type: "string" },
				description: { type: "string" },
				status: { type: "string", enum: ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "canceled"], description: "default backlog" },
				priority: { type: "number", enum: [0, 1, 2, 3, 4], description: "0=none, 1=urgent, 2=high, 3=medium, 4=low" },
				assignee: { type: "string", description: "'collin' or 'agent:<name>'" },
				project_id: { type: "string", description: "optional projects id to attach" },
				parent_issue_id: { type: "string", description: "optional parent issue (uuid or ISS-<n> key) — creates this issue as its sub-issue (one level deep; a sub-issue can't itself be a parent)" },
			},
			required: ["title"],
		},
	},
	{
		name: "update_issue",
		description:
			"Update an internal issue: title, description, status, priority, assignee, project, parent (sub-issue attach/detach). Read-before-write: get_issue(id) first (ISS-<n> keys work). done/canceled are terminal — pass reopen=true to move them back to todo. The admin board updates live.",
		inputSchema: {
			type: "object",
			properties: {
				issue_id: { type: "string" },
				title: { type: "string" },
				description: { type: "string" },
				status: { type: "string", enum: ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "canceled"] },
				priority: { type: "number", enum: [0, 1, 2, 3, 4], description: "0=none, 1=urgent, 2=high, 3=medium, 4=low" },
				assignee: { type: "string" },
				project_id: { type: "string", description: "pass '' or null to detach" },
				parent_issue_id: { type: "string", description: "parent issue (uuid or ISS-<n> key); pass '' or null to detach. Rejected if the parent is itself a sub-issue — no nesting." },
				reopen: { type: "boolean", description: "required to move done/canceled → todo" },
			},
			required: ["issue_id"],
		},
	},
	{
		name: "add_issue_comment",
		description:
			"Post a progress comment on an internal issue — the activity thread Collin reads in /admin/issues. Use instead of silent status churn: say what happened. Read-before-write: get_issue(id) first (ISS-<n> keys work).",
		inputSchema: {
			type: "object",
			properties: {
				issue_id: { type: "string" },
				body: { type: "string" },
				author: { type: "string", description: "default 'agent'" },
			},
			required: ["issue_id", "body"],
		},
	},
	{
		name: "create_quote",
		description:
			"Create a fixed-price QUOTE DRAFT (the BCW Forms quote is the canonical shape). items[] are priced line items split required/optional — per-group subtotals render as 'Base subtotal' and 'Everything-in total', and detail is the rich per-line prose (what it covers). markdown is the narrative body (what we are building / guarantee / exclusions / client provides / timeline / payment) stored as a docs row and voice-linted like create_doc: the first attempt auto-no's with lessons ranked for YOUR text, resubmit with lessons_applied=true. Companies must already exist (never auto-creates a client on a financial doc). DRAFTS ONLY: you cannot send/accept/reject — Collin sends from the dashboard, the client signs in the portal. Returns quote id, doc id, computed totals.",
		inputSchema: {
			type: "object",
			properties: {
				company: { type: "string", description: "company name, matched case-insensitively against existing clients" },
				company_id: { type: "string", description: "companies id, alternative to company" },
				project_id: { type: "string", description: "projects id — links the quote so project_actuals variance shows" },
				title: { type: "string" },
				items: {
					type: "array",
					minItems: 1,
					items: {
						type: "object",
						properties: {
							name: { type: "string", description: "the Part label / workstream" },
							detail: { type: "string", description: "what this line covers — the rich prose the client reads" },
							hours: { type: "number", description: "estimated hours (price = hours × rate)" },
							rate: { type: "number", description: "hourly rate for this line" },
							group: { type: "string", enum: ["required", "optional"], description: "default required" },
						},
						required: ["name"],
					},
				},
				markdown: { type: "string", description: "narrative body markdown; a BCW-shaped skeleton is generated if omitted" },
				valid_days: { type: "number", description: "default 30 — 'Quote valid: N days' header line" },
				quoted_cap_hours: { type: "number", description: "optional hour cap (CDL-style)" },
				genre: { type: "string", description: "voice scope for the body; default 'quote'" },
				chat_uuid: { type: "string", description: "your session id — required for the voice gates" },
				lessons_applied: { type: "boolean" },
				lessons_reviewed: { type: "boolean" },
			},
			required: ["title", "items", "chat_uuid"],
		},
	},
	{
		name: "update_quote",
		description:
			"Revise a DRAFT quote: replace title and/or items and/or markdown (markdown goes through the same voice gates as write_doc, mode=replace). Rejected once sent/accepted/rejected — quotes are immutable via MCP after send; Collin edits sent quotes in the dashboard. Returns the recomputed totals.",
		inputSchema: {
			type: "object",
			properties: {
				quote_id: { type: "string" },
				title: { type: "string" },
				items: { type: "array", minItems: 1, description: "REPLACES all line items (same shape as create_quote items)" },
				markdown: { type: "string", description: "REPLACES the narrative body" },
				genre: { type: "string" },
				chat_uuid: { type: "string", description: "your session id — required for the voice gates" },
				lessons_applied: { type: "boolean" },
				lessons_reviewed: { type: "boolean" },
			},
			required: ["quote_id", "chat_uuid"],
		},
	},
	{
		name: "list_quotes",
		description:
			"Quotes with computed totals, newest first. status=accepted gives the signed contracts — the calibration set for estimating new work. status=sent are awaiting client signature.",
		inputSchema: {
			type: "object",
			properties: {
				status: { type: "string", enum: ["draft", "sent", "accepted", "rejected"] },
				company_id: { type: "string" },
				limit: { type: "number", description: "default 50, max 100" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
		},
	},
	{
		name: "project_actuals",
		description:
			"THE ESTIMATING LOOP for one project: hours logged (total/billable), labor cost (billable × project rate), invoiced (total + by status), the linked quote (required/optional subtotals, everything-in total, quoted hours, cap), and variance (labor cost − quote total; hours vs cap). Call it on similar past projects BEFORE drafting a quote, and after finishing work to see how the estimate held up.",
		inputSchema: {
			type: "object",
			properties: { project_id: { type: "string" } },
			required: ["project_id"],
		},
	},
	// ── Funnels (read-only stage aggregates + verdict-filtered worklists) ──
	{
		name: "funnel_stats",
		description:
			"Per-stage pass/fail/unreached counts for one funnel run (defaults to the latest run). THE drop-off table: where ICP companies die between pull and promotion. Pair with list_funnel_items to pull the survivors or fails at any stage.",
		inputSchema: {
			type: "object",
			properties: {
				run_id: { type: "string", description: "funnel_runs id; omit for the latest run" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
		},
	},
	{
		name: "list_funnel_items",
		description:
			"Funnel items for one run, filtered by stage verdict — e.g. stage=ai_signal&verdict=fail for the fail pile, verdict=unreached for what hasn't been scored yet. Returns each item's full verdict list with notes. Paginated (limit ≤ 100).",
		inputSchema: {
			type: "object",
			properties: {
				run_id: { type: "string", description: "funnel_runs id; omit for the latest run" },
				stage: { type: "string", description: "stage key (funnel_stats has them)" },
				verdict: { type: "string", enum: ["pass", "fail", "unreached"], description: "unreached = no verdict row for that stage yet" },
				q: { type: "string", description: "case-insensitive company substring" },
				limit: { type: "number", description: "default 50, max 100" },
				offset: { type: "number" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
		},
	},
	// ── Funnels (write: build and run a funnel without raw REST) ──
	{
		name: "create_funnel",
		description:
			"Create a funnel (idempotent on name) whose stages clone the ungated freight skeleton (hq_state, ai_signal, headcount, revenue_band, tech_team, ops_trigger, owner_led — all soft, nothing drops a company; an ai_signal pass is the only promotion gate, and ops_trigger + owner_led form the trigger path that promotes an ai_signal fail). Optional extra_stages: [{key, label, gate, method?, position?}] splices custom soft stages in (default after hq_state; method defaults to source) — e.g. the Importers ICP's customs_evidence. Then create_funnel_run → add_funnel_items → run_funnel_stage.",
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string", description: "unique funnel name, e.g. 'Legal ICP'" },
				description: { type: "string" },
				extra_stages: {
					type: "array",
					description: "custom soft stages: {key, label, gate, method (source|api|agent|human, default source), position (insert after this skeleton stage key, default hq_state)}",
					items: {
						type: "object",
						properties: {
							key: { type: "string" },
							label: { type: "string" },
							gate: { type: "string" },
							method: { type: "string", enum: ["source", "api", "agent", "human"] },
							position: { type: "string" },
						},
						required: ["key", "label", "gate"],
					},
				},
			},
			required: ["name"],
		},
	},
	{
		name: "create_funnel_run",
		description:
			"Open a run for a funnel (by funnel_name, case-insensitive, or funnel_id). source defaults to 'paste'. Returns the run id that add_funnel_items / run_funnel_stage / funnel_stats consume.",
		inputSchema: {
			type: "object",
			properties: {
				funnel_name: { type: "string" },
				funnel_id: { type: "string" },
				source: { type: "string", enum: ["importyeti", "fmcsa", "paste", "mixed"], description: "default 'paste'" },
				note: { type: "string", description: "where the pull came from, e.g. 'Best Lawyers pull 2026-10'" },
			},
		},
	},
	{
		name: "scrape_funnel_company",
		description:
			"Deep-scrape one funnel company's ImportYeti page (free — replaces the 1-credit-per-record API endpoint): suppliers, monthly shipment volumes, recent bills of lading, addresses, and manifest-confidentiality periods, merged into the item's rawData as `scrape`. Runs at gate-fire/promotion only, one company per call (5s pacer, ~5s each). Needs IMPORTYETI_COOKIE set and alive. The slug defaults to the slugified company name — pass slug when that misses (check importyeti.com/company/<slug> by hand). Read-before-write gate: list_funnel_items first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				item_id: { type: "string", description: "funnel item id (list_funnel_items)" },
				slug: { type: "string", description: "ImportYeti company slug (/company/<slug>); default: slugified company name" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["item_id"],
		},
	},
	{
		name: "add_funnel_items",
		description:
			"Import companies into an open run (≤100 per call, deduped per run, already-promoted companies skipped). A state field auto-writes the hq_state verdict. Re-pulls are safe. Read-before-write gate: funnel_stats or list_funnel_items on this run first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				run_id: { type: "string" },
				items: {
					type: "array",
					items: {
						type: "object",
						properties: {
							companyName: { type: "string" },
							city: { type: "string" },
							state: { type: "string" },
							sourceUrl: { type: "string" },
							sourceKind: { type: "string" },
							rawData: { type: "object", description: "free-form evidence kept on the item" },
						},
						required: ["companyName"],
					},
				},
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["run_id", "items"],
		},
	},
	{
		name: "run_funnel_stage",
		description:
			"Batch-run an api-method stage (ai_signal, headcount, revenue_band, tech_team, ops_trigger) for queued items through its Prospeo driver — CREDITS. Nothing gates: the queue is simply items without this stage's verdict yet. ai_signal runs the paid enrich + roster first (its cache answers the other stages free). limit bounds the batch; re-calls resume where it stopped. agent-method stages (owner_led) are yours: judge then record_funnel_verdict. Read-before-write gate: funnel_stats or list_funnel_items on this run first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				run_id: { type: "string" },
				stage: { type: "string", description: "stage key (funnel_stats has them)" },
				limit: { type: "number", description: "default 50, max 500" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["run_id", "stage"],
		},
	},
	{
		name: "list_funnel_schedules",
		description:
			"Every funnel with its automation schedule — enabled is the running switch the scheduler obeys (discovery pulls + daily paid enrichment). Call before/after set_funnel_schedule to see what's running.",
		inputSchema: {
			type: "object",
			properties: { chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" } },
		},
	},
	{
		name: "set_funnel_schedule",
		description:
			"Enable or disable a funnel's automation schedule — this IS the running switch for scheduled discovery + paid enrichment (Prospeo credits). Pass funnel_name (case-insensitive) or funnel_id, plus enabled true|false. Disabling stops future scheduler ticks; a batch already in flight finishes. Read-before-write gate: list_funnel_schedules first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				funnel_name: { type: "string" },
				funnel_id: { type: "string" },
				enabled: { type: "boolean", description: "true = running, false = stopped" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["enabled"],
		},
	},
	{
		name: "record_funnel_verdict",
		description:
			"Record one stage verdict (pass|fail) for a funnel item — the same upsert + promotion path as the REST endpoint. agent/human stages land here; also overrides any auto verdict. Promotion fires when every non-soft stage passes. Read-before-write gate: list_funnel_items first (chat_uuid scopes the ledger).",
		inputSchema: {
			type: "object",
			properties: {
				item_id: { type: "string" },
				stage: { type: "string" },
				verdict: { type: "string", enum: ["pass", "fail"] },
				note: { type: "string", description: "evidence summary, e.g. 'tier1: 2 employees post AI work'" },
				evidence_url: { type: "string" },
				method: { type: "string", enum: ["source", "api", "agent", "human"], description: "default 'human'" },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["item_id", "stage", "verdict"],
		},
	},
	{
		name: "list_oauth_apps",
		description:
			"List every OAuth client app registered with Supabase Auth (name, client_id, redirect_uris, auth_method). Call first before update_oauth_app — read-before-write gate — and to look up client_ids.",
		inputSchema: {
			type: "object",
			properties: { chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" } },
		},
	},
	{
		name: "create_oauth_app",
		description:
			"Register a new OAuth client app (Supabase Auth): name + redirect_uris (string[]) required; auth_method one of none|client_secret_basic|client_secret_post (default none = public/PKCE). client_secret is returned ONCE in the result — store it immediately.",
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string" },
				redirect_uris: { type: "array", items: { type: "string" }, description: "exact redirect URIs; web = https, mobile apps may use custom schemes" },
				auth_method: { type: "string", enum: ["none", "client_secret_basic", "client_secret_post"] },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["name", "redirect_uris"],
		},
	},
	{
		name: "update_oauth_app",
		description:
			"Update an OAuth client: rename it, replace redirect_uris (WHOLE-LIST replace — pass the complete new list, anything omitted is dropped), or change auth_method. Pass client_id + only the fields changing. Read-before-write gate: list_oauth_apps first.",
		inputSchema: {
			type: "object",
			properties: {
				client_id: { type: "string" },
				name: { type: "string" },
				redirect_uris: { type: "array", items: { type: "string" }, description: "complete replacement list" },
				auth_method: { type: "string", enum: ["none", "client_secret_basic", "client_secret_post"] },
				chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
			},
			required: ["client_id"],
		},
	},
] as const;
