import {
	pgTable,
	bigserial,
	uuid,
	text,
	timestamp,
	boolean,
	integer,
	pgEnum,
	index,
	uniqueIndex,
	primaryKey,
	bigint,
	pgView,
	doublePrecision,
	check,
	jsonb,
	real,
	date,
	type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql, eq } from "drizzle-orm";

// ── Enums ──────────────────────────────────────────────────────────

export const engagementType = pgEnum("engagement_type", [
	"retainer",
	"hourly",
	"project",
]);

export const projectStatus = pgEnum("project_status", [
	"active",
	"paused",
	"completed",
]);

export const deliverableStatus = pgEnum("deliverable_status", [
	"planned",
	"in_progress",
	"review",
	"completed",
	"blocked",
]);
export const issueStatus = pgEnum("issue_status", [
	"backlog",
	"todo",
	"in_progress",
	"in_review",
	"blocked",
	"done",
	"canceled",
]);

// Internal dashboard users — the issue-assignee vocabulary. Solo shop: one
// human + the agents that work for it. issues.assignee stores the NAME (text)
// so historical rows keep matching without a backfill.
export const userKind = pgEnum("user_kind", ["human", "agent"]);

// Linear-shaped vocab for the internal tracker; enumValues feeds the sync
// whitelist validator and UI selects (single source of truth).
export const ISSUE_STATUSES = issueStatus.enumValues;


export const documentType = pgEnum("document_type", [
	"link",
	"file",
	"transcript",
]);

export const documentVisibility = pgEnum("document_visibility", [
	"client",
	"internal",
	// unpublished meeting draft pushed by the Anarlog publisher; invisible to
	// clients until explicitly published from /admin/meetings
	"draft",
]);

export const invoiceStatus = pgEnum("invoice_status", [
	"draft",
	"sent",
	"paid",
	"void",
]);

// ── Outreach pipeline (admin CRM-lite) ─────────────────────────────

// Single source of truth for stage values — the column default, the check
// constraint, and the UI advance buttons all derive from this array.
// "candidate" = scraped from LinkedIn search, awaiting Collin's ICP review;
// only icpApproved rows may get an automated connection invite.
export const OUTREACH_STAGES = [
	"candidate",
	"proposed",
	"sent",
	"watching",
	"replied",
	"meeting",
	"won",
	"shutdown",
] as const;

export type OutreachStage = (typeof OUTREACH_STAGES)[number];

// display-only labels — DB stage values never change ("watching" reads wrong in the UI)
export const OUTREACH_STAGE_LABELS: Partial<Record<OutreachStage, string>> = { watching: "watched" };
export const stageLabel = (s: string) => OUTREACH_STAGE_LABELS[s as OutreachStage] ?? s;

export const outreachProspects = pgTable(
	"outreach_prospects",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		company: text("company").notNull(),
		contactName: text("contact_name"),
		email: text("email"),
		// ── person-card fields (one row per person; a company may have several rows) ──
		phone: text("phone"),
		linkedinUrl: text("linkedin_url"),
		// Prospeo person id — the exact enrich-person key (90-day re-enrich is free)
		// and the dedup key for saved-search imports
		prospeoPersonId: text("prospeo_person_id"),
		title: text("title"),
		// set when Prospeo revealed the field — kept even if the value is later cleared,
		// so the UI can say "revealed" vs "unknown"
		emailRevealedAt: timestamp("email_revealed_at", { withTimezone: true }),
		phoneRevealedAt: timestamp("phone_revealed_at", { withTimezone: true }),
		stage: text("stage").notNull().default("proposed"),
		nextActionAt: timestamp("next_action_at", { withTimezone: true }),
		nextActionNote: text("next_action_note"),
		brainUrl: text("brain_url"),
		// secret the brain's /activity endpoint expects (x-activity-key). Lives
		// here, not in an env secret — one row per prospect, editable in the UI.
		brainActivityKey: text("brain_activity_key"),
		// outreach videos live in the `videos` table (first-class component;
		// telemetry + watch links there). Legacy /v/<prospect-id> email links
		// still resolve via the watch route's prospect fallback.
		// campaign this prospect came from (set null when the campaign is deleted)
		campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
		// person this prospect is about (auto-matched from prospect.email; set null when the person is deleted)
		contactId: uuid("contact_id").references(() => clientMembers.id, { onDelete: "set null" }),
		// the client org this prospect became / already is (unifies outreach + CRM views)
		companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
		// ── ICP qualification (researched by Collin or the sourcing loop — never asked of the lead) ──
		region: text("region").notNull().default("unknown"),
		revenueBand: text("revenue_band").notNull().default("unknown"),
		techTeam: text("tech_team").notNull().default("unknown"), // none|small|large|unknown
		aiInterest: text("ai_interest").notNull().default("unknown"), // none|some|high|unknown
		// yes = the sourcing automation MAY send a connection invite (human fit review gate)
		icpApproved: boolean("icp_approved").notNull().default(false),
		// where the row came from ("li-search 2026-09-19", campaign name, …)
		sourceNote: text("source_note"),
		// set once the connect automation sent the invite — never invite twice
		invitedAt: timestamp("invited_at", { withTimezone: true }),
		notes: text("notes"),
		// multi-touch cadence position: which template is running and the
		// 1-based step; both null = no sequence applied (manual scheduling)
		sequenceTemplateId: uuid("sequence_template_id").references(() => sequenceTemplates.id, { onDelete: "set null" }),
		sequenceStep: integer("sequence_step"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [
		// stage values come from the static const above — safe to inline raw
		check(
			"outreach_stage_check",
			sql`${t.stage} in ${sql.raw(`(${OUTREACH_STAGES.map((s) => `'${s}'`).join(", ")})`)}`,
			),
		index("idx_prospects_contact").on(t.contactId),
		index("idx_prospects_company").on(t.companyId),
		index("idx_prospects_prospeo_person").on(t.prospeoPersonId),
		index("idx_prospects_linkedin").on(t.linkedinUrl),
	],
	);

// ── Saved searches (Prospeo search-person rails — the Sales Navigator replacement) ──
// Each row is one /search-person filter payload run on a schedule; every hit
// lands directly on the board as a candidate person row (no funnel stages — the
// filters ARE the qualification). Reveal (email/phone) stays a manual per-card
// button: Prospeo charges 1 credit per email, 10 per mobile.
export const savedSearches = pgTable("saved_searches", {
	id: uuid("id").primaryKey().defaultRandom(),
	name: text("name").notNull().unique(),
	// the exact /search-person `filters` payload (dashboard Search-API export compatible)
	filters: jsonb("filters").$type<Record<string, unknown>>().notNull().default({}),
	enabled: boolean("enabled").notNull().default(true),
	intervalDays: integer("interval_days").notNull().default(7),
	maxPages: integer("max_pages").notNull().default(4),
	// pagination cursor: each run continues where the last stopped, so weekly
	// runs walk the whole result set instead of re-pulling page 1 (pages Prospeo
	// already served dedupe free for 30 days; wraps to 1 past the end)
	nextPage: integer("next_page").notNull().default(1),
	lastRunAt: timestamp("last_run_at", { withTimezone: true }),
	// in-flight lock: claimed by the scheduler or Run-now before any Prospeo
	// request (atomic UPDATE ... WHERE claimable), cleared on completion;
	// stale claims expire so a crashed run can't wedge the search shut
	claimedAt: timestamp("claimed_at", { withTimezone: true }),
	lastResult: text("last_result"),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});
export type SavedSearch = typeof savedSearches.$inferSelect;

// ── Prospect touch log (the "everything in one place" record) ──────
// One row per completed touch, written when the sequence advances. The board
// card shows the last one; the full list is the outreach history.
export const prospectTouches = pgTable(
	"prospect_touches",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		prospectId: uuid("prospect_id")
			.notNull()
			.references(() => outreachProspects.id, { onDelete: "cascade" }),
		step: integer("step").notNull(),
		channel: text("channel").notNull(),
		subject: text("subject"),
		note: text("note"),
		completedAt: timestamp("completed_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_touches_prospect").on(t.prospectId, t.completedAt)],
);
export type ProspectTouch = typeof prospectTouches.$inferSelect;

// ponytail: doublePrecision (float8) instead of numeric. Float8 gives 15-digit
// precision with native JS numbers — no string conversion needed. Real money
// columns would use numeric, but this app's amounts never exceed 7 digits.
// Upgrade to numeric if billion-dollar invoices become a concern.

// ── Funnels (staged ICP verification, freight first) ───────────────
// A funnel is an ordered stage list; a run is one pull of companies; items
// move through stages via verdict rows. 6/6 passes → auto-promote to
// outreach_prospects with icpApproved=true. All state is DB rows, so pulls
// and verification resume where they stopped.

// how a stage verdict can be produced: source = evidence arrived with the
// pull; api = batch driver (Apollo); agent = Orca browser/web prompt; human =
// typed in by hand. Stage.method is the batch-automatable one ("Run stage"
// button); humans can record any method.
export const FUNNEL_METHODS = ["source", "api", "agent", "human"] as const;
export type FunnelMethod = (typeof FUNNEL_METHODS)[number];

export type FunnelStage = {
	key: string;
	label: string;
	gate: string;
	method: FunnelMethod;
	/** Tunable gate numbers, edited at runtime on the run page; code holds defaults. */
	params?: Record<string, number> | null;
	/** Signal-only stage: verdicts are recorded but never block later stages or promotion. */
	soft?: boolean;
};

export const funnels = pgTable("funnels", {
	id: uuid("id").primaryKey().defaultRandom(),
	name: text("name").notNull().unique(),
	description: text("description"),
	stages: jsonb("stages").$type<FunnelStage[]>().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	// archive (never delete) — enriched rawData is too expensive to lose; a
	// finished funnel greys out and drops out of the New-run dropdown
	archivedAt: timestamp("archived_at", { withTimezone: true }),
});

export const funnelRuns = pgTable(
	"funnel_runs",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		funnelId: uuid("funnel_id")
			.notNull()
			.references(() => funnels.id, { onDelete: "cascade" }),
		// importyeti | fmcsa | paste | mixed
		source: text("source").notNull().default("paste"),
		status: text("status").notNull().default("open"), // open | closed
		note: text("note"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		closedAt: timestamp("closed_at", { withTimezone: true }),
	},
	(t) => [check("funnel_run_status_check", sql`${t.status} in ('open', 'closed')`)],
);

export const funnelItems = pgTable(
	"funnel_items",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		runId: uuid("run_id")
			.notNull()
			.references(() => funnelRuns.id, { onDelete: "cascade" }),
		companyName: text("company_name").notNull(),
		city: text("city"),
		state: text("state"),
		sourceUrl: text("source_url"),
		// importyeti | fmcsa | paste
		sourceKind: text("source_kind"),
		// the pulled evidence (address, authority type, BOL counts) — kept so
		// stage verdicts are recomputable without re-scraping
		rawData: jsonb("raw_data"),
		// set at promotion → outreach_prospects
		prospectId: uuid("prospect_id").references(() => outreachProspects.id, { onDelete: "set null" }),
		promotedAt: timestamp("promoted_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [uniqueIndex("funnel_items_run_company_uq").on(t.runId, t.companyName)],
);

export const funnelStageResults = pgTable(
	"funnel_stage_results",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		itemId: uuid("item_id")
			.notNull()
			.references(() => funnelItems.id, { onDelete: "cascade" }),
		stage: text("stage").notNull(),
		verdict: text("verdict").notNull(), // pass | fail
		evidenceUrl: text("evidence_url"),
		note: text("note"),
		method: text("method").notNull().default("human"),
		checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("funnel_stage_results_item_stage_uq").on(t.itemId, t.stage),
		check("funnel_stage_verdict_check", sql`${t.verdict} in ('pass', 'fail')`),
		check(
			"funnel_stage_method_check",
			sql`${t.method} in ${sql.raw(`(${FUNNEL_METHODS.map((m) => `'${m}'`).join(", ")})`)}`,
		),
	],
);

// Per-funnel automation config: what the scheduler pulls, how often, and how
// much enrichment to spend per day. One row per funnel (unique funnelId).
export const funnelSchedules = pgTable(
	"funnel_schedules",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		funnelId: uuid("funnel_id")
			.notNull()
			.unique()
			.references(() => funnels.id, { onDelete: "cascade" }),
		enabled: boolean("enabled").notNull().default(false),
		// fmcsa | prospeo_ai (search-person AI hits) | prospeo_company (search-company industry list) | mep (Made in Indiana directory) | null (none)
		discoverySource: text("discovery_source"),
		discoveryIntervalDays: integer("discovery_interval_days").notNull().default(7),
		enrichPerDay: integer("enrich_per_day").notNull().default(50),
		techPerDay: integer("tech_per_day").notNull().default(15),
		lastDiscoveryAt: timestamp("last_discovery_at", { withTimezone: true }),
		lastEnrichAt: timestamp("last_enrich_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [check("funnel_schedule_source_check", sql`${t.discoverySource} is null or ${t.discoverySource} in ('fmcsa', 'prospeo_ai', 'prospeo_company', 'mep')`)],
);

// ── Companies (the org / client company) ───────────────────────────

export const companies = pgTable("companies", {
	id: uuid("id").primaryKey().defaultRandom(),
	name: text("name").notNull(),
	// pseudonyms the meeting publisher matches against Anarlog titles,
	// stored as a JSON array of strings (e.g. ["CDL", "Customs Data Lock"])
	aliases: text("aliases"),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at")
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

// ── Replaced SaaS tools (the savings ledger) ───────────────────────
// One row per client SaaS tool we replaced with an in-house build.
// Savings accrue from cutoverDate (null = planned, $0 until cut over) —
// the raw material for /portal/value's gross-saved number and admin net ROI.
export const tools = pgTable(
	"tools",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		monthlyCost: doublePrecision("monthly_cost").notNull().default(0),
		// null = not yet cut over (planned); savings only accrue from this date
		cutoverDate: timestamp("cutover_date"),
		notes: text("notes"),
		// false = the replaced subscription is immaterial next to the engagement;
		// admin ledger + net ROI still count it, the client-facing pages hide it
		clientVisible: boolean("client_visible").notNull().default(true),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_tools_company").on(t.companyId)],
);

// ── Outreach campaigns (email sequences) ──────────────────────────
// The CRM board tracks people progressing through stages; campaigns track
// the sequence itself — which companies are in it, when the next email goes
// out, and what it should say. Prospects link here via campaignId.
// One touch of a campaign's email sequence — the frozen copy lives ON the
// campaign (templates jsonb), not in a doc. step is the sequence position.
export type CampaignTouch = { step: number; subject: string; body: string };

export const campaigns = pgTable("campaigns", {
	id: uuid("id").primaryKey().defaultRandom(),
	name: text("name").notNull(),
	description: text("description"),
	templates: jsonb("templates").$type<CampaignTouch[]>().notNull().default([]),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

export const campaignCompanies = pgTable(
	"campaign_companies",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		campaignId: uuid("campaign_id")
			.notNull()
			.references(() => campaigns.id, { onDelete: "cascade" }),
		// denormalized name on purpose: campaign targets often aren't in the
		// CRM yet — a prospect row gets created (and linked) only once outreach
		// actually starts
		companyName: text("company_name").notNull(),
		contactEmail: text("contact_email"),
		sequenceStep: integer("sequence_step").notNull().default(1),
		nextSendAt: timestamp("next_send_at", { withTimezone: true }),
		// what the next email should say / which template
		nextEmailNote: text("next_email_note"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [uniqueIndex("campaign_company_uq").on(t.campaignId, t.companyName)],
);

// ── Sequence templates (multi-touch outreach cadences) ────────────
// An ordered touch list (channel, day offset from the previous touch,
// subject/note stub). Applying one to a prospect row stamps nextActionAt;
// completing a touch advances sequenceStep and re-stamps. The last step
// repeats monthly — cadences never silently end.
export const TOUCH_CHANNELS = [
	"call",
	"voicemail",
	"email",
	"linkedin-connect",
	"linkedin-comment",
	"on-thread",
	"loom",
	"quiet",
] as const;
export type TouchChannel = (typeof TOUCH_CHANNELS)[number];
export type SequenceTouch = {
	channel: TouchChannel;
	/** days after the previous touch completes (0 = same day) */
	dayOffset: number;
	/** email subject / short stub shown on the card */
	subject?: string;
	/** what to actually do/say — the stub that lands in nextActionNote */
	note?: string;
	/** the actual copy: email body, call script, LI message — what the Today
	 *  queue renders. Kept on the template so scripts stay current in one place. */
	body?: string;
};

export const sequenceTemplates = pgTable("sequence_templates", {
	id: uuid("id").primaryKey().defaultRandom(),
	name: text("name").notNull().unique(),
	description: text("description"),
	steps: jsonb("steps").$type<SequenceTouch[]>().notNull().default([]),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});
export type SequenceTemplate = typeof sequenceTemplates.$inferSelect;

// ── Client members (the person / portal login) ─────────────────────

export const clientMembers = pgTable("client_members", {
	id: uuid("id").primaryKey().defaultRandom(),
	name: text("name").notNull(),
	email: text("email").notNull().unique(),
	// ponytail: nullable — Supabase Auth is the password store now (invite-by-email).
	// Column retained for back-compat, unused going forward. Drop in a future cleanup.
	passwordHash: text("password_hash"),
	isActive: boolean("is_active").notNull().default(true),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at")
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

// ── Junction: members ↔ companies (many-to-many) ───────────────────
// Same person can be on multiple companies; a company has multiple members.

export const clientCompanyMembers = pgTable(
	"client_company_members",
	{
		memberId: uuid("member_id")
			.notNull()
			.references(() => clientMembers.id, { onDelete: "cascade" }),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [primaryKey({ columns: [t.memberId, t.companyId] })],
);

// ── Person email addresses (one person, many addresses) ───────────
// Primary/login email stays on client_members (Supabase Auth matches it).
// Every other address a person sends/receives from lives here; email→person
// identity resolution checks both. Unique: two people can't share an address.
export const clientMemberEmails = pgTable(
	"client_member_emails",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		memberId: uuid("member_id")
			.notNull()
			.references(() => clientMembers.id, { onDelete: "cascade" }),
		email: text("email").notNull().unique(), // stored lowercase
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_member_emails_member").on(t.memberId)],
);

// ── Projects / Engagements ─────────────────────────────────────────

export const projects = pgTable(
	"projects",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		name: text("name").notNull(),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		engagementType: engagementType("engagement_type")
			.notNull()
			.default("hourly"),
		hourlyRate: doublePrecision("hourly_rate").notNull().default(0),
		// fixed-price engagements (engagement_type = 'project')
		fixedPrice: doublePrecision("fixed_price"),
		// retainer only; null = uncapped
		monthlyCapHours: doublePrecision("monthly_cap_hours"),
		status: projectStatus("status").notNull().default("active"),
		startDate: date("start_date"),
		endDate: date("end_date"),
		notes: text("notes"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_projects_company").on(t.companyId)],
);

// One evidence and permission record per engagement. Public copy is approved
// separately from private feedback; only the exact approved draft can publish.
export const projectProofs = pgTable("project_proofs", {
	id: uuid("id").primaryKey().defaultRandom(),
	projectId: uuid("project_id").notNull().unique().references(() => projects.id, { onDelete: "cascade" }),
	baseline: text("baseline").notNull().default(""),
	result: text("result").notNull().default(""),
	period: text("period").notNull().default(""),
	evidence: text("evidence").notNull().default(""),
	publicDraft: text("public_draft").notNull().default(""),
	followUpOn: date("follow_up_on"),
	requestedAt: timestamp("requested_at", { withTimezone: true }),
	feedback: text("feedback").notNull().default(""),
	testimonial: text("testimonial").notNull().default(""),
	reviewerId: uuid("reviewer_id").references(() => clientMembers.id, { onDelete: "set null" }),
	reviewerName: text("reviewer_name").notNull().default(""),
	reviewedDraft: text("reviewed_draft"),
	respondedAt: timestamp("responded_at", { withTimezone: true }),
	publicationScope: text("publication_scope").notNull().default("private"),
	approvedDraft: text("approved_draft"),
	approvedCompanyId: uuid("approved_company_id"),
	approvedCompanyName: text("approved_company_name").notNull().default(""),
	approvedAt: timestamp("approved_at", { withTimezone: true }),
	publishedAt: timestamp("published_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (t) => [check("proof_publication_scope", sql`${t.publicationScope} in ('private', 'anonymous', 'named')`)]).enableRLS();

export type ProjectProof = typeof projectProofs.$inferSelect;

// ── Time entries ───────────────────────────────────────────────────

export const timeEntries = pgTable(
	"time_entries",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		// optional link to the deliverable these hours built (set null on
		// deliverable deletion — the hours survive unlinked)
		deliverableId: uuid("deliverable_id").references(() => deliverables.id, {
			onDelete: "set null",
		}),
		// optional link to the quote line item ("part" of the quote) these hours
		// built — powers per-part burn vs quoted hours
		quoteItemId: uuid("quote_item_id").references(() => quoteItems.id, {
			onDelete: "set null",
		}),
		entryDate: timestamp("entry_date").notNull().defaultNow(),
		hours: doublePrecision("hours").notNull(),
		description: text("description").notNull(),
		billable: boolean("billable").notNull().default(true),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_time_entries_date").on(t.entryDate),
		index("idx_time_entries_project").on(t.projectId),
		index("idx_time_entries_quote_item").on(t.quoteItemId),
	],
);

// ── Documents ──────────────────────────────────────────────────────

export const documents = pgTable(
	"documents",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// nullable only for visibility='draft' meeting imports — assigned at
		// publish time. Publish action enforces non-null before flipping to client.
		projectId: uuid("project_id")
			.references(() => projects.id, { onDelete: "cascade" }),
		type: documentType("type").notNull().default("link"),
		title: text("title").notNull(),
		url: text("url"),
		fileName: text("file_name"),
		fileSize: bigint("file_size", { mode: "number" }),
		mimeType: text("mime_type"),
		description: text("description"),
		// full-text-searchable body (transcripts, pasted doc content)
		content: text("content"),
		visibility: documentVisibility("visibility")
			.notNull()
			.default("client"),
		// transcript audio attachment
		audioPath: text("audio_path"),
		audioFileName: text("audio_file_name"),
		// speaker blocks for meeting transcripts: JSON array of
		// { speaker, start_ms, end_ms, text } — drives the block editor + audio cuts
		transcriptJson: text("transcript_json"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_documents_project").on(t.projectId)],
);

// ── Invoices ───────────────────────────────────────────────────────

export const invoices = pgTable(
	"invoices",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		number: text("number").notNull(),
		amount: doublePrecision("amount").notNull(),
		status: invoiceStatus("status").notNull().default("draft"),
		issueDate: timestamp("issue_date").notNull().defaultNow(),
		dueDate: timestamp("due_date"),
		paymentUrl: text("payment_url"),
		fileName: text("file_name"),
		fileSize: bigint("file_size", { mode: "number" }),
		storagePath: text("storage_path"),
		notes: text("notes"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_invoices_project").on(t.projectId)],
);

// ── Quotes (fixed-price proposals; accepted+signed = the contract) ──
// Canonical structure: the BCW Forms quote — header block, narrative body
// (a docs row), required + optional line-item tables, signature block.
// Totals are NEVER stored: line amount = hours × unitRate, computed on read
// so the math cannot drift from the items.

export const quoteStatus = pgEnum("quote_status", [
	"draft",
	"sent",
	"accepted",
	"rejected",
]);

export const quoteGroup = pgEnum("quote_group", ["required", "optional"]);

export const quotes = pgTable(
	"quotes",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		// set when the quoted work is projectized
		projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
		// narrative body: engagement overview, guarantee, exclusions, payment terms
		bodyDocId: uuid("body_doc_id")
			.notNull()
			.references(() => docs.id, { onDelete: "cascade" }),
		title: text("title").notNull(),
		status: quoteStatus("status").notNull().default("draft"),
		validDays: integer("valid_days").notNull().default(30),
		// contract period, copied onto the linked project on attach/import
		startDate: date("start_date"),
		endDate: date("end_date"),
		// CDL-style hour cap; null = pure per-line fixed price
		quotedCapHours: doublePrecision("quoted_cap_hours"),
		notes: text("notes"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [
		index("idx_quotes_company").on(t.companyId),
		index("idx_quotes_project").on(t.projectId),
		index("idx_quotes_body_doc").on(t.bodyDocId),
	],
);

export const quoteItems = pgTable(
	"quote_line_items",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		quoteId: uuid("quote_id")
			.notNull()
			.references(() => quotes.id, { onDelete: "cascade" }),
		sortOrder: integer("sort_order").notNull().default(0),
		group: quoteGroup("group").notNull().default("required"),
		name: text("name").notNull(),
		detail: text("detail"),
		hours: doublePrecision("hours").notNull().default(0),
		unitRate: doublePrecision("unit_rate").notNull().default(0),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_quote_items_quote").on(t.quoteId)],
);

// snapshot of items+status taken on every status transition — "what changed
// between sends" (client cuts happen via revise-and-resend)
export const quoteVersions = pgTable(
	"quote_versions",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		quoteId: uuid("quote_id")
			.notNull()
			.references(() => quotes.id, { onDelete: "cascade" }),
		version: integer("version").notNull(),
		status: quoteStatus("status").notNull(),
		itemsJson: jsonb("items_json").notNull(),
		subtotal: doublePrecision("subtotal").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [uniqueIndex("quote_versions_quote_version_key").on(t.quoteId, t.version)],
);

// click-to-sign audit trail (ESIGN-valid): who typed their name, when, from where
export const quoteSignatures = pgTable(
	"quote_signatures",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		quoteId: uuid("quote_id")
			.notNull()
			.references(() => quotes.id, { onDelete: "cascade" }),
		memberId: uuid("member_id")
			.references(() => clientMembers.id, { onDelete: "cascade" }),
		signerName: text("signer_name").notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [uniqueIndex("quote_signatures_quote_member_key").on(t.quoteId, t.memberId)],
);

// ── API Keys (per member — grants access to all their companies' projects) ─

export const apiKeys = pgTable(
	"api_keys",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// null = admin-created key (not tied to a portal member) — used for
		// server-to-server auth like the Anarlog meeting publisher
		memberId: uuid("member_id")
			.references(() => clientMembers.id, { onDelete: "cascade" }),
		label: text("label").notNull().default("Default"),
		keyHash: text("key_hash").notNull().unique(),
		keyPrefix: text("key_prefix").notNull(),
		lastUsedAt: timestamp("last_used_at"),
		revokedAt: timestamp("revoked_at"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_api_keys_member").on(t.memberId),
		index("idx_api_keys_hash").on(t.keyHash),
	],
);

// ── Deliverables ───────────────────────────────────────────────────

export const deliverables = pgTable(
	"deliverables",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		title: text("title").notNull(),
		// DEL-<n> key — humans put it in branch names / PR titles; the GitHub
		// webhook matches it (see lib/github-prs.ts). The sequence + backfill
		// + DEFAULT live in a custom migration (drizzle can't emit an identity
		// column that replays safely on a populated table).
		number: integer("number").unique(),
		description: text("description").default(""),
		status: deliverableStatus("status").notNull().default("planned"),
		sortOrder: integer("sort_order").notNull().default(0),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_deliverables_project").on(t.projectId)],
);

export const deliverableUpdates = pgTable(
	"deliverable_updates",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		deliverableId: uuid("deliverable_id")
			.notNull()
			.references(() => deliverables.id, { onDelete: "cascade" }),
		body: text("body").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		index("idx_deliverable_updates_deliverable").on(t.deliverableId),
	],
);

// One settled Pi task. Agent elapsed time is wall runtime, never billable hours.
// Deliverable/project attribution is a reference in entity_links.
export type AgentRunModelUsage = {
	provider: string;
	model: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	apiCostUsd: number;
};

export const agentRuns = pgTable(
	"agent_runs",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		sessionId: text("session_id").notNull(),
		runId: text("run_id").notNull(),
		startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
		endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
		elapsedMs: integer("elapsed_ms").notNull(),
		title: text("title").notNull(),
		workspace: text("workspace"),
		usage: jsonb("usage").$type<AgentRunModelUsage[]>().notNull().default([]),
		status: text("status").$type<"proposed" | "confirmed" | "dismissed">().notNull().default("proposed"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("uq_agent_runs_session_run").on(t.sessionId, t.runId),
		index("idx_agent_runs_ended").on(t.endedAt),
		check("agent_run_elapsed_check", sql`${t.elapsedMs} >= 0`),
		check("agent_run_span_check", sql`${t.endedAt} >= ${t.startedAt}`),
		check("agent_run_status_check", sql`${t.status} in ('proposed', 'confirmed', 'dismissed')`),
	],
);

// ── Project status updates (client-facing broadcasts) ──────────────
// Collin posts a status update on a project from the admin side; emailing
// the company's portal members goes through lib/notify.ts (Resend) and
// flips emailedAt. Registered in the registry as kind "project-update".
export const projectUpdates = pgTable(
	"project_updates",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		projectId: uuid("project_id")
			.notNull()
			.references(() => projects.id, { onDelete: "cascade" }),
		title: text("title"),
		body: text("body").notNull(),
		// null = posted without emailing stakeholders
		emailedAt: timestamp("emailed_at"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_project_updates_project").on(t.projectId)],
);

// ── Issues (internal tracker — never exposed to the portal) ────────
// Linear-lite for Collin + agents: status pipeline, priority, comments,
// ISS-<n> GitHub PR linking. Deliverables stay the client-visible contract
// work; issues are internal. projectId is a reference (SET NULL on delete)
// — an issue survives the project it was about.
export const issues = pgTable(
	"issues",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// ISS-<n> key — humans put it in branch names / PR titles; the GitHub
		// webhook matches it (see lib/github-prs.ts). Fresh table, so drizzle can
		// emit the identity directly (deliverables needed a companion migration
		// only because it was already populated).
		number: integer("number").generatedByDefaultAsIdentity().notNull().unique(),
		title: text("title").notNull(),
		description: text("description").default(""),
		status: issueStatus("status").notNull().default("backlog"),
		// Linear's priority scale: 0=none, 1=urgent, 2=high, 3=medium, 4=low
		priority: integer("priority").notNull().default(0),
		// free text: "collin" | "agent:<name>" — no auth wiring (solo shop)
		assignee: text("assignee"),
		// marker for the "Created by me" view — auth email for UI-created issues,
		// "agent" for MCP-created ones (the MCP key is memberless)
		createdBy: text("created_by"),
		projectId: uuid("project_id").references(() => projects.id, {
			onDelete: "set null",
		}),
		// one-level sub-issues (ISS-187): a sub-issue cannot itself be a parent
		// (depth-1 enforced in app code, see lib/issue-parents.ts), which makes
		// cycles structurally impossible. Deleting a parent promotes children to
		// standalone issues — never destroys trackable work.
		parentIssueId: uuid("parent_issue_id").references((): AnyPgColumn => issues.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [
		index("idx_issues_project").on(t.projectId),
		index("idx_issues_parent").on(t.parentIssueId),
		index("idx_issues_status").on(t.status),
	],
// Internal tracker (admin + MCP only): enableRLS with no policies = default
// deny for anon/authenticated keys; every server path uses the service role,
// which bypasses RLS (finding rls:basalt:issues).
).enableRLS();

export const issueComments = pgTable(
	"issue_comments",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		author: text("author").notNull(), // same vocabulary as issues.assignee
		body: text("body").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_issue_comments_issue").on(t.issueId)],
).enableRLS(); // same internal-tracker default-deny as issues (finding rls:basalt:issue_comments)

// Activity timeline for an issue (Linear-style feed): created / status /
// priority / assignee moves + PR links. Comments stay in issue_comments and
// get interleaved at render time.
export const issueEventType = pgEnum("issue_event_type", [
	"created",
	"status",
	"priority",
	"assignee",
	"linked_pr",
]);

export const issueEvents = pgTable(
	"issue_events",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		issueId: uuid("issue_id")
			.notNull()
			.references(() => issues.id, { onDelete: "cascade" }),
		// who did it — null = the signed-in admin (solo shop, implied),
		// "agent" = MCP write, "github" = PR webhook
		actor: text("actor"),
		type: issueEventType("type").notNull(),
		// for status/priority/assignee: the transition; for linked_pr: the PR
		// label "repo#123"; unused for created
		fromValue: text("from_value"),
		toValue: text("to_value"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [index("idx_issue_events_issue").on(t.issueId)],
);

// Internal users (registry kind "user") — who issues get assigned to.
// Internal users (registry kind "user") — who issues get assigned to.
export const users = pgTable(
	"users",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// the string stored in issues.assignee — stable, human-readable
		name: text("name").notNull().unique(),
		kind: userKind("kind").notNull().default("human"),
		active: boolean("active").notNull().default(true),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
);


// ── Pull requests (GitHub App webhook mirror) ─────────────────────
// Rows mirror GitHub PRs; githubId is the stable API id so webhook
// redelivery upserts instead of duplicating. Never owned by basalt —
// linked to deliverables via entity_links (linkType "pr").
export const pullRequests = pgTable(
	"pull_requests",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		githubId: bigint("github_id", { mode: "number" }).notNull().unique(),
		repo: text("repo").notNull(), // owner/name
		number: integer("number").notNull(),
		title: text("title").notNull(),
		state: text("state").notNull().default("open"),
		merged: boolean("merged").notNull().default(false),
		url: text("url").notNull(),
		author: text("author").notNull(),
		headBranch: text("head_branch").notNull(),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_pull_requests_repo_number").on(t.repo, t.number)],
);

// ── GitHub identities (Basalt ↔ GitHub account links) ─────────────
// A basalt admin completed the GitHub App user-authorization flow at
// /admin/github/link. basaltUserId is a Supabase auth user id — no FK,
// auth.users lives outside our schema (same pattern as slack_users).
export const githubUsers = pgTable(
	"github_users",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		githubId: bigint("github_id", { mode: "number" }).notNull().unique(),
		login: text("login").notNull(),
		basaltUserId: uuid("basalt_user_id").notNull(),
		linkedAt: timestamp("linked_at").notNull().defaultNow(),
	},
	(t) => [index("idx_github_users_basalt").on(t.basaltUserId)],
);

// App installations mirrored from webhooks (installation events, and
// opportunistically from pull_request payloads) — the /admin/github page
// shows what's connected.
export const githubInstallations = pgTable("github_installations", {
	id: uuid("id").primaryKey().defaultRandom(),
	installationId: bigint("installation_id", { mode: "number" }).notNull().unique(),
	accountLogin: text("account_login").notNull().default(""),
	repoSelection: text("repo_selection").notNull().default(""),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at")
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

// ── Basalt Reviewer (the PR-review product's tables) ──────────────
// Owned and written by the basalt-reviewer service (own repo, own Fly
// app) but stored HERE so reviews are first-class basalt data:
// pr_review registry component, company-page section, links to the
// pull_requests mirror. Basalt reads; the service writes. Column
// shapes are mirrored in the reviewer repo — change both together.
export const REVIEWER_REVIEW_STATUSES = [
	"posted",
	"failed",
	"skipped_draft",
	"skipped_bot",
	"skipped_unapproved",
	"skipped_budget",
	"skipped_too_large",
	"failed_ledger",
] as const;

export const reviewerInstallations = pgTable("reviewer_installations", {
	id: uuid("id").primaryKey().defaultRandom(),
	installationId: bigint("installation_id", { mode: "number" }).notNull().unique(),
	accountLogin: text("account_login").notNull().default(""),
	// which client this GitHub org belongs to — set by hand in the
	// reviewer's /admin; null until mapped. Reviews survive a deleted
	// company, the mapping just degrades.
	companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
	approved: boolean("approved").notNull().default(false),
	enabled: boolean("enabled").notNull().default(true),
	// PR Steward: auto-fix failing CI/conflicts on this client's PRs
	steward: boolean("steward").notNull().default(false),
	// Weekly deep audit (full sandbox bring-up + PoC proving on the default
	// branch). Opt-in — the per-PR audit is cheap-static and always on.
	audits: boolean("audits").notNull().default(false),
	// approval policy lane: off | observe | active
	approvalsMode: text("approvals_mode").notNull().default("off"),
	note: text("note"),
	createdAt: timestamp("created_at").notNull().defaultNow(),
	updatedAt: timestamp("updated_at")
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

export const reviewerReviews = pgTable(
	"reviewer_reviews",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		installationId: bigint("installation_id", { mode: "number" }).notNull(),
		repo: text("repo").notNull(), // owner/name
		prNumber: integer("pr_number").notNull(),
		prGithubId: bigint("pr_github_id", { mode: "number" }).notNull(),
		commitSha: text("commit_sha").notNull(),
		lane: text("lane").notNull().default("fast"), // fast | deep
		// posted | failed | skipped_draft | skipped_bot | skipped_unapproved
		// | skipped_budget | skipped_too_large | failed_ledger
		status: text("status").notNull().default("posted"),
		// pr_audit | repo_audit | null (null = pre-audit rows: fast/deep/fix/approvals)
		kind: text("kind"),
		model: text("model"),
		fallbackUsed: boolean("fallback_used").notNull().default(false),
		// OpenCode Go bills per request, not tokens — the ledger counts requests
		requests: integer("requests").notNull().default(0),
		securityCount: integer("security_count").notNull().default(0),
		qualityCount: integer("quality_count").notNull().default(0),
		testsPassed: integer("tests_passed"), // deep lane only
		testsFailed: integer("tests_failed"),
		error: text("error"),
		// posted review markdown — the dashboard shows findings without a GitHub trip
		body: text("body"),
		// the sandbox jobId this row spawned (durable callback claim key —
		// the in-memory pending map dies with the auto-stop process)
		sandboxTaskId: text("sandbox_task_id"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("reviewer_reviews_uq").on(t.prGithubId, t.commitSha, t.lane),
		index("idx_reviewer_reviews_installation").on(t.installationId, t.createdAt),
		index("idx_reviewer_reviews_repo_number").on(t.repo, t.prNumber),
		index("idx_reviewer_reviews_sandbox_task").on(t.sandboxTaskId),
	],
);

// ── Security findings (weekly audit, first-class) ─────────────────
// One row per deduped finding per client company, upserted by the weekly
// scan workflow's findings POST (POST /api/security/findings, cron secret).
// fingerprint is scan.ts's dedupe key; unique per company so week-over-week
// NEW/STILL-OPEN/FIXED deltas come from this table instead of a state file.
// ── Tech assets (per-company tech footprint) ─────────────────
// The client's declared exposure surface: git repos, public-facing sites,
// and on-prem/hosted systems. Drives /admin/tech and the weekly scan's
// target manifest (GET /api/security/targets, cron secret).
export const techAssets = pgTable(
	"tech_assets",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		// repo ("owner/name") | site (URL) | host (on-prem system)
		kind: text("kind").notNull(),
		name: text("name").notNull(),
		// hosts only: CPE string for the NVD/KEV CVE watch
		cpe: text("cpe"),
		// sites only: run the full ZAP active scan instead of passive baseline
		activeScan: boolean("active_scan").notNull().default(false),
		notes: text("notes"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_tech_assets_company").on(t.companyId, t.kind)],
);

export const SECURITY_FINDING_STATUSES = ["new", "open", "fixed", "accepted", "false_positive"] as const;
export type SecurityFindingStatus = (typeof SECURITY_FINDING_STATUSES)[number];

export const securityFindings = pgTable(
	"security_findings",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		// Monday of the scan week that last reported this finding (YYYY-MM-DD)
		weekOf: date("week_of").notNull(),
		// osv | gitleaks | semgrep | rls | zap | infra | gh
		tool: text("tool").notNull(),
		severity: text("severity").notNull().default("medium"), // critical|high|medium|low|info
		fingerprint: text("fingerprint").notNull(),
		title: text("title").notNull(),
		detail: text("detail").notNull().default(""),
		// the Fix block — exact command or patch-level instruction
		fixText: text("fix_text").notNull().default(""),
		// repo/file/site the finding came from
		where: text("where").notNull().default(""),
		// human decisions (accepted / false_positive) are sticky across scans;
		// fixed flips back to open if the fingerprint reappears (regression)
		status: text("status").notNull().default("new"),
		kev: boolean("kev").notNull().default(false),
		prUrl: text("pr_url"),
		firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
		lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
		resolvedAt: timestamp("resolved_at", { withTimezone: true }),
	},
	(t) => [
		uniqueIndex("uq_security_findings_company_fp").on(t.companyId, t.fingerprint),
		index("idx_security_findings_company").on(t.companyId, t.status),
	],
);

// ── Webhook claims (shared dedupe for double-delivered GitHub events) ──
// The app's own hook AND the org-level webhook both deliver every event to
// /api/reviewer/webhook. An in-process Map can't hold the claim across Fly
// instances or a rolling deploy, so the claim lives here: short-TTL row,
// claimed via INSERT ... ON CONFLICT DO NOTHING (empty return = duplicate).
export const webhookClaims = pgTable("webhook_claims", {
	key: text("key").primaryKey(),
	claimedAt: timestamp("claimed_at").notNull().defaultNow(),
});

// ── Reviewer findings (OpenSec-style audit lane, first-class) ─────
// One row per deduped audit finding per repo. The audit lane proves
// HIGH/CRITICAL findings with PoCs run against a local sandbox bring-up;
// result pages (/f/:id?t=<hmac>) render the evidence by unguessable link.
// prNumber null = repo-level finding (repo audits land in a later phase).
export const REVIEWER_FINDING_STATUSES = ["open", "proven", "fix_suggested", "fixing", "resolved", "rejected"] as const;
export type ReviewerFindingStatus = (typeof REVIEWER_FINDING_STATUSES)[number];

export const reviewerFindings = pgTable(
	"reviewer_findings",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		installationId: bigint("installation_id", { mode: "number" }).notNull(),
		repo: text("repo").notNull(), // owner/name
		prNumber: integer("pr_number"), // null = repo finding
		prGithubId: bigint("pr_github_id", { mode: "number" }),
		// cwe:relative/path:symbol — stable across line drift so re-audits dedupe
		findingKey: text("finding_key").notNull(),
		title: text("title").notNull(),
		severity: text("severity").notNull().default("medium"), // critical|high|medium|low
		cwe: text("cwe").notNull().default(""),
		// open → proven → fix_suggested → fixing → resolved | rejected.
		// resolved regresses to open when a re-audit still exploits it;
		// rejected is admin-terminal and never re-opened.
		status: text("status").notNull().default("open"),
		traceMd: text("trace_md").notNull().default(""),
		pocMd: text("poc_md").notNull().default(""), // replayable PoC for re-audits
		evidenceMd: text("evidence_md").notNull().default(""),
		suggestionMd: text("suggestion_md"),
		fixRef: text("fix_ref"), // fix PR URL once opened
		staticOnly: boolean("static_only").notNull().default(false),
		introducedByPr: boolean("introduced_by_pr").notNull().default(true),
		lastCheckedSha: text("last_checked_sha"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at").notNull().defaultNow().$onUpdate(() => new Date()),
	},
	(t) => [
		uniqueIndex("reviewer_findings_uq").on(t.repo, t.findingKey),
		index("idx_reviewer_findings_installation").on(t.installationId, t.status),
		index("idx_reviewer_findings_repo_pr").on(t.repo, t.prNumber),
	],
);

// ── Fix requests (one-click fix PRs) ──────────────────────────────
// Created from /admin/security findings, PR reviews, or reviewer finding
// result pages; spawns the shared sandbox runner which applies the fix and
// opens a PR. Same guardrail machinery as the steward.
export const FIX_REQUEST_STATUSES = ["queued", "running", "opened", "failed", "cant_fix", "stopped"] as const;

export const fixRequests = pgTable(
	"fix_requests",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// exactly one of these is set
		findingId: uuid("finding_id").references(() => securityFindings.id, { onDelete: "cascade" }),
		reviewId: uuid("review_id").references(() => reviewerReviews.id, { onDelete: "set null" }),
		reviewerFindingId: uuid("reviewer_finding_id").references(() => reviewerFindings.id, { onDelete: "set null" }),
		installationId: bigint("installation_id", { mode: "number" }).notNull(),
		repo: text("repo").notNull(),
		status: text("status").notNull().default("queued"),
		sandboxTaskId: text("sandbox_task_id"),
		prUrl: text("pr_url"),
		prNumber: integer("pr_number"),
		error: text("error"),
		createdAt: timestamp("created_at").notNull().defaultNow(),
		updatedAt: timestamp("updated_at")
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_fix_requests_finding").on(t.findingId), index("idx_fix_requests_review").on(t.reviewId), index("idx_fix_requests_reviewer_finding").on(t.reviewerFindingId)],
);

// ── Timer (singleton — one running timer, id always 1) ────────────
// A running timer is a row here; stopping converts it into a time entry.

export const timer = pgTable("timer", {
	id: integer("id").primaryKey(), // constrained to 1 via CHECK in migration 0004
	projectId: uuid("project_id")
		.notNull()
		.references(() => projects.id, { onDelete: "cascade" }),
	description: text("description").notNull().default(""),
	startedAt: timestamp("started_at").notNull().defaultNow(),
});

// ── View: monthly hours per project ────────────────────────────────

export const monthlyHoursByProject = pgView("monthly_hours_by_project").as(
	(q) =>
		q
			.select({
				projectId: projects.id,
				projectName: projects.name,
				month: sql`date_trunc('month', ${timeEntries.entryDate})`.as(
					"month",
				),
				hours: sql`sum(${timeEntries.hours})`.as("hours"),
			})
			.from(projects)
			.innerJoin(timeEntries, eq(timeEntries.projectId, projects.id))
			.groupBy(
				projects.id,
				projects.name,
				sql`date_trunc('month', ${timeEntries.entryDate})`,
			),
);

// publishing = scheduler claimed it and is dispatching; failed = dispatch
// errored (publish_error holds why) and stays visible for retry
export const docStatus = pgEnum("doc_status", ["draft", "final", "scheduled", "publishing", "published", "failed"]);
// where a newsletter goes: both channels (default) or web archive only
export const publishChannel = pgEnum("publish_channel", ["email+web", "web"]);
// null kind = plain doc; "post" = LinkedIn post, "newsletter" = Basalt Dispatch issue
export const docKind = pgEnum("doc_kind", ["post", "newsletter"]);

// ── Docs (CRDT markdown documents + version history) ───────────────

export const docs = pgTable(
	"docs",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		title: text("title").notNull().default("Untitled"),
		// markdown projection of the Loro doc — canonical for search/export/lint
		markdown: text("markdown").notNull().default(""),
		// base64 Loro snapshot — CRDT merge layer (agent appends vs human edits)
		loroSnapshot: text("loro_snapshot").notNull().default(""),
		version: integer("version").notNull().default(0),
		// draft = awaiting human review (agent-pushed), final = human-approved
		status: docStatus("status").notNull().default("final"),
		// post/newsletter → Finalize button becomes Schedule; null → plain doc
		kind: docKind("kind"),
		// freeform subtype the voice engine learns per: "marketing", "informational", …
		genre: text("genre"),
		// post → optional first comment published by the author right after the
		// post goes live (the “comment below” growth move),
		firstComment: text("first_comment"),
		// newsletter → "web" skips the Resend broadcast; the site page still goes live
		publishChannel: publishChannel("publish_channel").notNull().default("email+web"),
		// snapshot of the live web version at publish/republish time — later edits
		// change `markdown` but keep rendering the old version until republished
		webMarkdown: text("web_markdown"),
		// Basalt Dispatch issue number — minted once at first publish (max+1
		// across newsletters) and never reused, so unlisting an issue doesn't
		// renumber the rest. Null until first publish; newsletters only.
		issueNumber: integer("issue_number"),
		// ── Channel appendix (newsletters): per-channel copy AFTER the body —
		// the CTA block. Never injected into body markdown; rendered after it
		// by renderIssueBody(). Empty for pre-appendix issues.
		emailAppendix: text("email_appendix").notNull().default(""),
		webAppendix: text("web_appendix").notNull().default(""),
		// ── Send tracking — reality checks for the learnings loop. Opens come
		// from the seal pixel (/api/track/open), per-person clicks from the /l/
		// redirect (newsletter_events). resendBroadcastId = ops metadata (find the
		// issue's broadcast in Resend's dashboard); primary signals stay
		// meetings/replies/clients.
		resendBroadcastId: text("resend_broadcast_id"),
		opens: integer("opens").notNull().default(0),
		scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
		publishedAt: timestamp("published_at", { withTimezone: true }),
		publishError: text("publish_error"),
		// token stamped by the publish scheduler at claim time — completion/failure
		// writes only land while this still matches, so a stale-reclaimed or
		// re-scheduled doc can't be overwritten by a dead dispatch (see tick())
		dispatchToken: text("dispatch_token"),
		chatUuid: text("chat_uuid"),
		// set = publicly viewable at /share/<token>
		shareToken: text("share_token").unique(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(table) => [
		// two newsletters can never claim the same issue number
		uniqueIndex("docs_issue_number_key").on(table.issueNumber).where(sql`issue_number is not null`),
	],
);

// Short links: /l/<slug> 302s to target and counts the click. UTMs live in
// target so the link shared on LinkedIn stays clean; clicks = per-post reach.
// doc_id ties a link to the post/newsletter it shipped in — conversion
// attribution per doc. Nullable: many links are standalone (GitHub etc.).
export const shortLinks = pgTable("short_links", {
	slug: text("slug").primaryKey(),
	target: text("target").notNull(),
	// bot/prefetcher hits are never counted, so `clicks` = human clicks only
	clicks: integer("clicks").notNull().default(0),
	docId: uuid("doc_id").references(() => docs.id, { onDelete: "set null" }),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Short ids: 12-char nanoid-style public identifiers mapping to internal
// uuid PKs (lib/short-id.ts). URLs carry the short id; lookups accept both
// short and raw uuid forever. kind namespaces per registry kind — the same
// short string can only exist once globally (pk), a row maps once per kind
// (unique kind+entity). Deleting a row leaves an orphan mapping — harmless,
// resolution requires the row to exist.
export const shortIds = pgTable(
	"short_ids",
	{
		shortId: text("short_id").primaryKey(),
		kind: text("kind").notNull(),
		entityId: uuid("entity_id").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [uniqueIndex("short_ids_kind_entity_uq").on(t.kind, t.entityId)],
);

// Shareable prompt pages: text pasted into /admin/prompts and shared as
// Shareable prompt pages: text pasted into /admin/prompts and shared as
// /p/<slug>. opens counts human page loads (bot-filtered at the page), copies
// counts Copy-button hits — anonymous aggregates, server-owned (never
// tx-writable), same semantics as short_links.clicks.
export const prompts = pgTable("prompts", {
	id: uuid("id").primaryKey().defaultRandom(),
	title: text("title").notNull(),
	body: text("body").notNull(),
	slug: text("slug").notNull().unique(),
	opens: integer("opens").notNull().default(0),
	copies: integer("copies").notNull().default(0),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

// Social clicks stay aggregate on short_links.clicks (anonymous traffic —
// no identity exists). Per-person newsletter events — opens from the seal
// pixel and email clicks from the /l/ redirect (?r={{email}}, Resend's
// per-recipient variable) — land in newsletter_events, the one per-recipient
// newsletter log, so "who opened/clicked" joins against ICP prospects directly.

// OAuth tokens for scheduled publishing targets (LinkedIn). One row per
// provider — access tokens are short-lived (~60d) and refreshed on use.
export const socialAccounts = pgTable("social_accounts", {
	id: uuid("id").primaryKey().defaultRandom(),
	provider: text("provider").notNull().unique(), // "linkedin"
	memberUrn: text("member_urn"), // urn:li:person:xxxx
	accessToken: text("access_token").notNull(),
	refreshToken: text("refresh_token"),
	expiresAt: timestamp("expires_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

// Change history for any tracked text surface (docs, email drafts, …).
// Coalesced edit sessions — a row per save burst, not per autosave. The Loro
// snapshot on the owning row holds full CRDT history; this table is the
// human-readable timeline feeding the diff panels.
export const textVersions = pgTable(
	"text_versions",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// "doc" | "email_draft" — owner table resolved by the lib layer
		entity: text("entity").notNull(),
		entityId: uuid("entity_id").notNull(),
		version: integer("version").notNull(),
		author: text("author").notNull().default("human"), // "human" | "agent"
		// full content snapshot at this version — diff computed on read
		content: text("content").notNull().default(""),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [uniqueIndex("text_versions_entity_ver_idx").on(t.entity, t.entityId, t.version)],
);

// ── Brain (gbrain-style distilled knowledge, native tables) ────────
// Ported from garrytan/gbrain's Postgres model: pages hold distilled
// knowledge, chunks make it retrievable, facts are atomic claims with
// supersession chains (never deleted — audit trail), takes are consolidated
// conclusions, open_loops track commitments. Tight coupling: provenance
// columns (source_table/source_id) point INTO workspace tables instead of
// gbrain's sources; company_id ties pages/loops to real clients.

export const brainEntityKind = pgEnum("brain_entity_kind", ["company", "person", "project", "topic", "prospect"]);
export const brainFactKind = pgEnum("brain_fact_kind", ["event", "preference", "commitment", "belief", "fact", "idea", "lesson"]);

// ── Voice lint (machine-checkable rules; prose lessons live in brain_facts) ──

export const voicePatterns = pgTable("voice_patterns", {
	id: uuid("id").primaryKey().defaultRandom(),
	rule: text("rule").notNull(),
	pattern: text("pattern").notNull(),
	patternType: text("pattern_type").notNull().default("literal"), // "literal" | "regex"
	direction: text("direction").notNull().default("avoid"), // "avoid" | "prefer"
	category: text("category").notNull().default("style"),
	beforeText: text("before_text"),
	afterText: text("after_text"),
	lessonText: text("lesson_text"), // originating lesson, for traceability
	// scope this pattern lints: null surface = global; "email" | "docs" | "post" |
	// "newsletter" … — pattern applies iff (surface null or matches) AND (genre null or matches)
	surface: text("surface"),
	genre: text("genre"),
	confidence: real("confidence").notNull().default(1),
	enabled: boolean("enabled").notNull().default(true),
	overrideCount: integer("override_count").notNull().default(0),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// lessons gate: one row per agent chat that fetched the voice lessons —
// doc writes are rejected without a review fresher than 1h
export const voiceLessonReviews = pgTable("voice_lesson_reviews", {
	chatUuid: text("chat_uuid").primaryKey(),
	reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull().defaultNow(),
});

// a human sending a draft despite its violations = signal the pattern is too
// strict; recorded per pattern so lessons can be adapted over time
export const voiceLintOverrides = pgTable("voice_lint_overrides", {
	id: uuid("id").primaryKey().defaultRandom(),
	patternId: uuid("pattern_id")
		.notNull()
		.references(() => voicePatterns.id, { onDelete: "cascade" }),
	outboxId: uuid("outbox_id"),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const brainVisibility = pgEnum("brain_visibility", ["private", "world"]);
export const brainNotability = pgEnum("brain_notability", ["high", "medium", "low"]);
export const brainLoopType = pgEnum("brain_loop_type", [
	"commitment_owed_by_me",
	"commitment_owed_to_me",
	"unanswered_inbound",
	"unanswered_outbound",
	"decision_pending",
]);
export const brainLoopStatus = pgEnum("brain_loop_status", ["open", "done", "dropped", "stale"]);
export const brainLoopDetector = pgEnum("brain_loop_detector", ["deterministic_thread", "llm_extract", "manual"]);
export const brainTakeKind = pgEnum("brain_take_kind", ["fact", "take", "bet", "hypothesis"]);
export const brainJobStatus = pgEnum("brain_job_status", ["pending", "running", "done", "failed"]);

export const brainPages = pgTable(
	"brain_pages",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// unique citation key, kebab-case — [source:slug] style
		slug: text("slug").notNull().unique(),
		// 'entity' (company/person/project/topic card) | 'take' | 'summary' | 'note'
		type: text("type").notNull().default("entity"),
		entityKind: brainEntityKind("entity_kind"),
		// tight coupling: entity pages for clients/people point at the CRM row
		companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
		contactId: uuid("contact_id").references(() => clientMembers.id, { onDelete: "set null" }),
		title: text("title").notNull(),
		// distilled body — synthesized from facts/takes by the enrich phase
		compiledTruth: text("compiled_truth").notNull().default(""),
		timelineText: text("timeline_text").notNull().default(""),
		frontmatter: jsonb("frontmatter").notNull().default({}),
		contentHash: text("content_hash"),
		// deterministic 0..1 salience (recency + loop pressure + notability),
		// recomputed by the cycle — ranks search results
		emotionalWeight: real("emotional_weight").notNull().default(0),
		deletedAt: timestamp("deleted_at", { withTimezone: true }),
		lastRetrievedAt: timestamp("last_retrieved_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_brain_pages_company").on(t.companyId), index("idx_brain_pages_contact").on(t.contactId), index("idx_brain_pages_type").on(t.type)],
);

export const brainChunks = pgTable(
	"brain_chunks",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		pageId: uuid("page_id")
			.notNull()
			.references(() => brainPages.id, { onDelete: "cascade" }),
		chunkIndex: integer("chunk_index").notNull(),
		chunkText: text("chunk_text").notNull(),
		tokenCount: integer("token_count"),
		// v1 searches via to_tsvector expression index (see migration 0015);
		// embedding vector(1536) lands later on Supabase pgvector
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_brain_chunks_page").on(t.pageId)],
);

export const brainFacts = pgTable(
	"brain_facts",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		entitySlug: text("entity_slug").notNull(),
		fact: text("fact").notNull(),
		kind: brainFactKind("kind").notNull().default("fact"),
		visibility: brainVisibility("visibility").notNull().default("private"),
		notability: brainNotability("notability").notNull().default("medium"),
		context: text("context"),
		validFrom: timestamp("valid_from", { withTimezone: true }).notNull().defaultNow(),
		validUntil: timestamp("valid_until", { withTimezone: true }),
		expiredAt: timestamp("expired_at", { withTimezone: true }),
		// supersession chain: newer fact points at the one it replaces
		supersededBy: uuid("superseded_by"),
		consolidatedAt: timestamp("consolidated_at", { withTimezone: true }),
		consolidatedInto: uuid("consolidated_into"),
		// surface this fact's rules apply to: 'docs' | 'email' | 'transcript' |
		// 'contract' | … — lessons are scoped per surface, global ones derive
		// from all of them during consolidation
		surface: text("surface"),
		// freeform genre within the surface ("marketing" vs "informational" …);
		// null = applies to every genre on that surface
		genre: text("genre"),
		// optional learning tag: 'subject' | 'cta' — what the lesson is about
		// (email subjects vs calls-to-action). Null = general lesson.
		topic: text("topic"),
		// provenance INTO workspace tables: 'email_messages' | 'text_versions' |
		// 'documents' | 'manual'
		sourceTable: text("source_table").notNull(),
		sourceId: uuid("source_id"),
		confidence: real("confidence").notNull().default(1),
		// md5(lower(trim(fact))) — deterministic dedup key per entity
		factHash: text("fact_hash").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		index("idx_brain_facts_entity").on(t.entitySlug),
		uniqueIndex("brain_facts_entity_hash_uq").on(t.entitySlug, t.factHash),
	],
);

export const brainTakes = pgTable(
	"brain_takes",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		pageId: uuid("page_id")
			.notNull()
			.references(() => brainPages.id, { onDelete: "cascade" }),
		rowNum: integer("row_num").notNull(),
		claim: text("claim").notNull(),
		kind: brainTakeKind("kind").notNull().default("take"),
		holder: text("holder").notNull().default("madcactus"),
		// 0..1 conviction
		weight: real("weight").notNull().default(0.5),
		active: boolean("active").notNull().default(true),
		supersededBy: uuid("superseded_by"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [uniqueIndex("brain_takes_page_row_uq").on(t.pageId, t.rowNum)],
);

export const brainLinks = pgTable(
	"brain_links",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		fromPageId: uuid("from_page_id")
			.notNull()
			.references(() => brainPages.id, { onDelete: "cascade" }),
		toPageId: uuid("to_page_id")
			.notNull()
			.references(() => brainPages.id, { onDelete: "cascade" }),
		linkType: text("link_type").notNull().default(""),
		context: text("context").notNull().default(""),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [uniqueIndex("brain_links_from_to_type_uq").on(t.fromPageId, t.toPageId, t.linkType)],
);

export const brainTimeline = pgTable(
	"brain_timeline",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		pageId: uuid("page_id")
			.notNull()
			.references(() => brainPages.id, { onDelete: "cascade" }),
		date: date("date").notNull(),
		source: text("source").notNull().default(""),
		summary: text("summary").notNull(),
		detail: text("detail").notNull().default(""),
		// provenance: 'email_threads' | 'email_messages' | 'documents' | 'text_versions'
		sourceTable: text("source_table"),
		sourceId: uuid("source_id"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_brain_timeline_page").on(t.pageId, t.date)],
);

export const brainOpenLoops = pgTable(
	"brain_open_loops",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		dedupKey: text("dedup_key").notNull().unique(),
		loopType: brainLoopType("loop_type").notNull(),
		companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
		counterpartySlug: text("counterparty_slug"),
		counterpartyEmail: text("counterparty_email"),
		summary: text("summary").notNull(),
		evidence: jsonb("evidence").notNull().default([]),
		threadId: uuid("thread_id").references(() => emailThreads.id, { onDelete: "set null" }),
		pageSlug: text("page_slug"),
		dueAt: timestamp("due_at", { withTimezone: true }),
		status: brainLoopStatus("status").notNull().default("open"),
		detector: brainLoopDetector("detector").notNull().default("deterministic_thread"),
		confidence: real("confidence").notNull().default(1),
		openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
		lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
		closedAt: timestamp("closed_at", { withTimezone: true }),
		closedBy: text("closed_by"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
);

export const brainJobs = pgTable(
	"brain_jobs",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// 'extract_facts' | 'consolidate' | 'enrich' | 'detect_loops' | 'sync_entities'
		phase: text("phase").notNull(),
		scope: text("scope"),
		status: brainJobStatus("status").notNull().default("pending"),
		payload: jsonb("payload").notNull().default({}),
		attempts: integer("attempts").notNull().default(0),
		error: text("error"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [
		index("idx_brain_jobs_phase_status").on(t.phase, t.status),
		// one running brain cycle at a time — a second startCycle insert hits this
		// and returns the existing job's id instead (idempotent start)
		uniqueIndex("brain_jobs_one_running_cycle").on(t.phase).where(sql`phase = 'cycle' and status = 'running'`),
	],
);

// cycle cursors + key/value state (mirrors gbrain's config + ingest_log)
export const brainState = pgTable("brain_state", {
	key: text("key").primaryKey(),
	value: jsonb("value").notNull().default({}),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => new Date()),
});

// ── Email (Gmail-backed inbox) ────────────────────

// One inbound message attachment's metadata (bytes stay in Gmail; fetched on
// demand via get_email_attachment — never stored locally).
export type EmailAttachment = {
	filename: string;
	mimeType: string;
	size: number;
	attachmentId: string;
};

export const emailAccounts = pgTable("email_accounts", {
	id: uuid("id").primaryKey().defaultRandom(),
	email: text("email").notNull().unique(),
	// Google OAuth refresh token. ponytail: plaintext in the single-tenant DB —
	// the same DB already holds the Supabase service key via Fly secrets. Move
	// to encrypted-at-rest if this ever goes multi-tenant.
	refreshToken: text("refresh_token").notNull(),
	scopes: text("scopes"),
	// Gmail history API cursor for incremental sync
	syncHistoryId: text("sync_history_id"),
	lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
	createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const emailThreads = pgTable(
	"email_threads",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		accountId: uuid("account_id")
			.notNull()
			.references(() => emailAccounts.id, { onDelete: "cascade" }),
		gmailThreadId: text("gmail_thread_id").notNull().unique(),
		subject: text("subject").notNull().default("(no subject)"),
		snippet: text("snippet"),
		// last-message sender display ("Eric Brownell", "me")
		fromName: text("from_name"),
		fromEmail: text("from_email"),
		unread: boolean("unread").notNull().default(false),
		// macro's "e" = mark done — archived threads leave the inbox
		archived: boolean("archived").notNull().default(false),
		lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_email_threads_inbox").on(t.accountId, t.archived, t.lastMessageAt)],
);

export const emailMessages = pgTable(
	"email_messages",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		threadId: uuid("thread_id")
			.notNull()
			.references(() => emailThreads.id, { onDelete: "cascade" }),
		gmailId: text("gmail_id").notNull().unique(),
		fromName: text("from_name"),
		fromEmail: text("from_email"),
		toEmails: text("to_emails"),
		bodyText: text("body_text").notNull().default(""),
		// raw text/html part; NULL = never checked (pre-column rows), '' = text-only
		// raw text/html part; NULL = never checked (pre-column rows), '' = text-only
		bodyHtml: text("body_html"),
		// metadata only (filename/mimeType/size/attachmentId) — bytes stay in
		// Gmail and are fetched on demand via get_email_attachment (no storage cost)
		attachments: jsonb("attachments").$type<EmailAttachment[]>().notNull().default([]),
		date: timestamp("date", { withTimezone: true }).notNull(),
		isSent: boolean("is_sent").notNull().default(false),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_email_messages_thread").on(t.threadId)],
);

export const emailOutbox = pgTable(
	"email_outbox",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		threadId: uuid("thread_id"), // set = reply, null = new thread
		toEmail: text("to_email").notNull(),
		ccEmail: text("cc_email"),
		bccEmail: text("bcc_email"),
		subject: text("subject").notNull(),
		body: text("body").notNull(),
		// CRDT merge layer for the draft body — same pattern as docs.loroSnapshot
		loroSnapshot: text("loro_snapshot").notNull().default(""),
		version: integer("version").notNull().default(0),
		chatUuid: text("chat_uuid"),
		status: text("status").notNull().default("draft"), // draft|sending|sent|failed (sending = scheduler claimed)
		// set + status=draft = scheduled send — ticker fires via sendOutboxDraft
		sendAt: timestamp("send_at", { withTimezone: true }),
		gmailMessageId: text("gmail_message_id"),
		// token stamped by sendOutboxInner's atomic claim — the sent/failed
		// writes only land while it still matches, so a stale-reclaimed send
		// can never settle over a newer claim (same pattern as docs)
		dispatchToken: text("dispatch_token"),
		error: text("error"),
		// campaign linkage: every campaign send is a real outbox row pointing at
		// its campaign_companies row — stats and reply detection join through here
		campaignCompanyId: uuid("campaign_company_id").references(() => campaignCompanies.id, {
			onDelete: "set null",
		}),
		campaignStep: integer("campaign_step"),
		// outbound signature choice: 'full' | 'plain' | 'none'; NULL = auto
		// (campaign draft → plain, otherwise full). Resolved at send time.
		signature: text("signature"),
		// per-draft footer override the human saw/edited in the composer; NULL or
		// empty = the branded variant for `signature`. Sent verbatim (plain part =
		// text, html part = escaped text).
		signatureText: text("signature_text"),
		// outbound attachments: bytes in portal-docs storage under
		// email-attachments/<draftId>/, metadata only here so list queries stay light
		attachments: jsonb("attachments").$type<OutboxAttachment[]>().notNull().default([]),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_email_outbox_status").on(t.status)],
);

// ── Slack (raw mirror — brain source, like email) ──────────────────

export const slackUsers = pgTable("slack_users", {
	id: uuid("id").primaryKey().defaultRandom(),
	slackId: text("slack_id").notNull().unique(),
	name: text("name").notNull().default(""),
	realName: text("real_name").notNull().default(""),
	email: text("email"),
	isBot: boolean("is_bot").notNull().default(false),
	deleted: boolean("deleted").notNull().default(false),
	syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
});

export const slackChannels = pgTable("slack_channels", {
	id: uuid("id").primaryKey().defaultRandom(),
	slackId: text("slack_id").notNull().unique(),
	name: text("name").notNull(),
	purpose: text("purpose").notNull().default(""),
	isArchived: boolean("is_archived").notNull().default(false),
	// null = never synced
	lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
});

export const slackMessages = pgTable(
	"slack_messages",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		channelId: uuid("channel_id")
			.notNull()
			.references(() => slackChannels.id, { onDelete: "cascade" }),
		// slack message ts — unique per channel, the natural message id
		ts: text("ts").notNull(),
		threadTs: text("thread_ts"),
		userId: text("user_id"),
		userName: text("user_name").notNull().default(""),
		text: text("text").notNull().default(""),
		isBot: boolean("is_bot").notNull().default(false),
		// slack timestamp → real time
		messageAt: timestamp("message_at", { withTimezone: true }).notNull(),
		syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("slack_messages_channel_ts_uq").on(t.channelId, t.ts),
		index("idx_slack_messages_date").on(t.messageAt),
	],
);

// ── Brain lead magnet — /brain form submissions (one funnel: everything
// points here). You build the brain from the answers + public data; the
// delivered brain URL doubles as outreach pipeline entry (prospectId).
export const brainRequestStatus = pgEnum("brain_request_status", [
	"new",
	"building",
	"delivered",
	"declined",
]);

export const brainRequests = pgTable(
	"brain_requests",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// every form answer, verbatim — the extracted columns below are the
		// queryable subset for the pipeline views
		answers: jsonb("answers").notNull().default({}),
		company: text("company").notNull(),
		contactEmail: text("contact_email").notNull(),
		jobTitle: text("job_title"),
		headcount: text("headcount"),
		status: brainRequestStatus("status").notNull().default("new"),
		// which issue drove the request (utm on the /brain link) — attribution
		sourceDocId: uuid("source_doc_id").references(() => docs.id, { onDelete: "set null" }),
		// set when the shipped brain becomes an outreach prospect
		prospectId: uuid("prospect_id").references(() => outreachProspects.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_brain_requests_status").on(t.status, t.createdAt)],
);

// Per-recipient newsletter event log — opens (seal pixel, /api/track/open)
// and email clicks (/l/ redirect). One row per doc+recipient for opens (the
// unique event id doubles as the dedup key, so prefetches and repeats never
// inflate); one row per human click. Not Resend webhooks — no webhook in the
// loop.
export const newsletterEvents = pgTable(
	"newsletter_events",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		eventId: text("event_id").notNull().unique(), // dedup key: `pixel:<docId>:<recipient>` / `click:<slug>:<recipient>:<ts>`
		type: text("type").notNull(), // "open" | "click" — pre-2026-09 open rows say "pixel.open"; nothing filters on type
		// who fired it ({{email}} substitution) — matches opens/clicks against ICP prospects
		recipient: text("recipient"),
		docId: uuid("doc_id").references(() => docs.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
);

// ── Cross-references between first-class components ────────────────
// Registry (src/registry) is the source of truth for what a `kind` is;
// this table stores only references — mentions (@[kind:id]) and ad-hoc
// links. Ownership stays in real FKs on component tables (cascade
// deletes); entity_links rows persist when a target is deleted (the card
// renders a "deleted" state) — that's the ownership-vs-reference split.
// ponytail: ids are text, not uuid — short-link ids are slugs; every other
// kind's uuid stores fine in text.
export const entityLinks = pgTable(
	"entity_links",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		fromKind: text("from_kind").notNull(),
		fromId: text("from_id").notNull(),
		toKind: text("to_kind").notNull(),
		toId: text("to_id").notNull(),
		// "mentions" (synced from doc @[kind:id] syntax) | freeform agent/human links
		linkType: text("link_type").notNull().default("mentions"),
		context: text("context"),
		createdBy: text("created_by").notNull().default("human"), // "human" | "agent"
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		uniqueIndex("entity_links_uq").on(t.fromKind, t.fromId, t.toKind, t.toId, t.linkType),
		index("idx_entity_links_from").on(t.fromKind, t.fromId),
		index("idx_entity_links_to").on(t.toKind, t.toId),
	],
);

// ── Outreach videos (first-class — not prospect columns) ──────────
// One row per outreach Loom/recording. Telemetry lives here (watch pages
// /v/:id beacon into it); the prospect link is ownership (set null when
// the prospect is deleted, so the video and its history survive).
export const VIDEO_STATUSES = ["unwatched", "watching", "watched", "completed"] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export const videos = pgTable(
	"videos",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		title: text("title").notNull(),
		description: text("description"),
		// cap.so share link, direct .mp4 URL, or Supabase videos bucket URL
		url: text("url").notNull(),
		// bucket path when the file was uploaded through /api/upload-video
		storagePath: text("storage_path"),
		// derived from telemetry by the beacon handlers: unwatched → watching
		// (opened) → watched (real playback) → completed
		status: text("status").notNull().default("unwatched"),
		viewCount: integer("view_count").notNull().default(0),
		firstViewedAt: timestamp("first_viewed_at", { withTimezone: true }),
		lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
		watchSeconds: integer("watch_seconds").notNull().default(0),
		maxPosition: integer("max_position").notNull().default(0),
		durationSeconds: integer("duration_seconds"),
		completed: boolean("completed").notNull().default(false),
		// the prospect this video was recorded for (ownership; nullable so a
		// video can exist before its prospect does, and survives deletion)
		prospectId: uuid("prospect_id").references(() => outreachProspects.id, { onDelete: "set null" }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [
		check("video_status_check", sql`${t.status} in ${sql.raw(`(${VIDEO_STATUSES.map((s) => `'${s}'`).join(", ")})`)}`),
		index("idx_videos_prospect").on(t.prospectId),
	],
);

// ── Change events (live admin feed) ───────────────────────────────
// Written by the basalt_notify_change() trigger (attached at boot by
// lib/live-server.ts — triggers aren't representable in drizzle schema).
// One row per INSERT/UPDATE/DELETE on any registry component table;
// the admin polls /api/changes?since=<id> and revalidates.
export const changeEvents = pgTable(
	"change_events",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		table: text("table").notNull(),
		op: text("op").notNull(),
		rowId: text("row_id"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_change_events_created").on(t.createdAt)],
);

// ── Secure shares (guest upload links for secrets) ────────────────

// A drop link Collin sends to clients: anyone with /drop/<token> can upload
// (no login — client-login gating is tracked in ASPTR-218). Every item is
// AES-256-GCM encrypted; the per-share DEK lives only wrapped under
// SECURE_SHARE_MASTER_KEY, so a DB dump alone reveals nothing. Contents
// are admin-viewable only; guests can never read a drop back.
export const secureShares = pgTable(
	"secure_shares",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		title: text("title").notNull(),
		token: text("token").notNull().unique(),
		// instructions shown on the guest upload page
		note: text("note"),
		// open = accepting uploads; closed = frozen (items stay admin-viewable)
		status: text("status").notNull().default("open"),
		// base64(iv ‖ AES-GCM(KEK, raw DEK)) — see lib/secure-share.ts
		wrappedDek: text("wrapped_dek").notNull(),
		projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
		// uploads rejected past this; admin viewing is unaffected
		expiresAt: timestamp("expires_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("idx_secure_shares_project").on(t.projectId)],
);

// One upload in a secure share. Text items keep base64(iv ‖ ciphertext)
// inline; file items keep ciphertext in the private `secure-shares` bucket.
export const secureShareItems = pgTable(
	"secure_share_items",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		shareId: uuid("share_id")
			.notNull()
			.references(() => secureShares.id, { onDelete: "cascade" }),
		kind: text("kind").notNull(), // "text" | "file"
		label: text("label").notNull(), // filename or "Pasted text"
		mimeType: text("mime_type"),
		sizeBytes: integer("size_bytes"),
		contentCipher: text("content_cipher"), // text items: base64(iv ‖ ciphertext)
		storagePath: text("storage_path"), // file items: ciphertext in storage
		storageIv: text("storage_iv"), // file items: base64 12-byte GCM iv
		uploaderLabel: text("uploader_label"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index("idx_secure_share_items_share").on(t.shareId)],
);



// ── Weekly security reports (this repo's weekly-security-report workflow) ─

// One row per company per scan week. The GitHub Actions workflow in this
// repo (.github/workflows/weekly-security-report.yml) uploads
// report.html/report.pdf to the private `security-reports` bucket and
// upserts these rows with the service role. Portal clients read their own
// company's rows at /portal/security; scoping is app-level
// (clientCompanyMembers) like every other portal table.
export const securityReports = pgTable(
	"security_reports",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		companyId: uuid("company_id")
			.notNull()
			.references(() => companies.id, { onDelete: "cascade" }),
		// Monday of the report week (YYYY-MM-DD)
		weekOf: date("week_of").notNull(),
		title: text("title").notNull(),
		verdict: text("verdict").notNull().default(""),
		// { open, new, fixed, accepted, kev } counts for the portal card
		summary: jsonb("summary").notNull().default({}),
		htmlPath: text("html_path").notNull(),
		pdfPath: text("pdf_path").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [uniqueIndex("uq_security_reports_company_week").on(t.companyId, t.weekOf)],
);

// ── Impersonation audit (admin “view portal as client”) ──────────

// One row per impersonation start. Operational log, deliberately NOT a
// registered component (same call as the brain subsystem): it exists for
// accountability, not as a business object. The session itself rides the
// normal mc-client-session cookie — see lib/impersonation.ts.
export const impersonationEvents = pgTable("impersonation_events", {
	id: uuid("id").primaryKey().defaultRandom(),
	adminEmail: text("admin_email").notNull(),
	memberId: uuid("member_id").references(() => clientMembers.id, { onDelete: "set null" }),
	companyId: uuid("company_id").references(() => companies.id, { onDelete: "set null" }),
	startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
});
// ── Inferred types (replaces hand-maintained interfaces) ───────────

export type Company = typeof companies.$inferSelect;
export type ClientMember = typeof clientMembers.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type TimeEntry = typeof timeEntries.$inferSelect;
export type Document = typeof documents.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;
export type Deliverable = typeof deliverables.$inferSelect;
export type DeliverableUpdate = typeof deliverableUpdates.$inferSelect;
export type Issue = typeof issues.$inferSelect;
export type IssueComment = typeof issueComments.$inferSelect;
export type User = typeof users.$inferSelect;
export type Timer = typeof timer.$inferSelect;
export type Quote = typeof quotes.$inferSelect;
export type QuoteItem = typeof quoteItems.$inferSelect;
export type QuoteVersion = typeof quoteVersions.$inferSelect;
export type QuoteSignature = typeof quoteSignatures.$inferSelect;
export type SecurityReport = typeof securityReports.$inferSelect;
export type ImpersonationEvent = typeof impersonationEvents.$inferSelect;

// Type aliases for UI code (badge maps, selects, etc.)
export type EngagementType = Project["engagementType"];
export type ProjectStatus = Project["status"];
export type DeliverableStatus = Deliverable["status"];
export type IssueStatus = Issue["status"];
export type DocumentType = Document["type"];
export type DocumentVisibility = Document["visibility"];
export type InvoiceStatus = Invoice["status"];
export type OutreachProspect = typeof outreachProspects.$inferSelect;
export type Funnel = typeof funnels.$inferSelect;
export type FunnelRun = typeof funnelRuns.$inferSelect;
export type FunnelItem = typeof funnelItems.$inferSelect;
export type FunnelStageResult = typeof funnelStageResults.$inferSelect;
export type Video = typeof videos.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Prompt = typeof prompts.$inferSelect;
export type CampaignCompany = typeof campaignCompanies.$inferSelect;
export type Doc = typeof docs.$inferSelect;
export type QuoteStatus = Quote["status"];
export type TextVersion = typeof textVersions.$inferSelect;
export type EmailAccount = typeof emailAccounts.$inferSelect;
export type EmailThread = typeof emailThreads.$inferSelect;
// one outbound attachment on an outbox draft — metadata only; bytes live in
// portal-docs storage at `path`
export type OutboxAttachment = { path: string; filename: string; mimeType: string; size: number };

export type EmailMessage = typeof emailMessages.$inferSelect;
export type EmailOutbox = typeof emailOutbox.$inferSelect;
export type BrainRequest = typeof brainRequests.$inferSelect;
export type NewsletterEvent = typeof newsletterEvents.$inferSelect;
export type SecureShare = typeof secureShares.$inferSelect;
export type SecureShareItem = typeof secureShareItems.$inferSelect;
export type SecurityFinding = typeof securityFindings.$inferSelect;
export type FixRequest = typeof fixRequests.$inferSelect;
