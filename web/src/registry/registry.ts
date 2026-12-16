// The component registry — the single map of the business.
//
// Every first-class business object (email, campaign, video, meeting,
// contact, company, …) is a component: registered here, addressable as
// { kind, id }, linked via entity_links, surfaced through generic MCP tools
// and hover cards. Adding a business object = defineComponent() + own table
// + admin route + registration here. Never bolt columns onto another
// component's table; never invent a new linking scheme.
//
// Server-only (imports ~/db). Client code reaches it through "use server"
// libs or /api/components/* routes.
import { and, eq, getTableColumns, ilike, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db } from "~/db";
import { getRunStages } from "~/lib/funnels";
import { issueNumber } from "~/lib/issue-key";
import { looksLikeUuid, resolveId, toShortId } from "~/lib/short-id";
import {
	companies,
	clientMembers,
	projects,
	docs,
	documents,
	emailThreads,
	emailOutbox,
	campaigns,
	funnelRuns,
	funnelItems,
	funnelStageResults,
	outreachProspects,
	OUTREACH_STAGES,
	OUTREACH_STAGE_LABELS,
	videos,
	shortLinks,
	prompts,
	invoices,
	deliverables,
	agentRuns,
	issues,
	ISSUE_STATUSES,
	issueComments,
	projectUpdates,
	projectProofs,
	pullRequests,
	securityFindings,
	techAssets,
	reviewerInstallations,
	reviewerReviews,
	quotes,
	quoteItems,
	quoteSignatures,
	secureShares,
	sequenceTemplates,
	tools,
	users,
	type User,
} from "~/db/schema";
import { computeQuoteTotals, type QuoteTotals } from "~/lib/quotes";
import {
	defineComponent,
	type AnyComponentDefinition,
	type ComponentCard,
	type ComponentSearchHit,
	type ComponentTypeSummary,
	type EntityRef,
} from "./types";
import { usd } from "~/lib/value";


// ── Registrations ──────────────────────────────────────────────────

const company = defineComponent({
	kind: "company",
	label: "Company",
	description:
		"A client company (the org). Owns projects, invoices, and deliverables; brain entity pages attach to it.",
	table: companies,
	title: (r) => r.name,
	subtitle: (r) => (r.aliases ? `aka ${r.aliases}` : null),
	adminPath: (r, sid) => `/admin/companies/${sid}`,
	search: { columns: [companies.name, companies.aliases] },
});

const contact = defineComponent({
	kind: "contact",
	label: "Contact",
	description:
		"A person — one profile per human (outreach targets and client-side people). Member of one or more companies; dossier at /admin/contacts/:id.",
	table: clientMembers,
	title: (r) => r.name,
	subtitle: (r) => r.email,
	status: { get: (r) => (r.isActive ? "active" : "inactive") },
	adminPath: (r, sid) => `/admin/contacts/${sid}`,
	search: { columns: [clientMembers.name, clientMembers.email] },
});

const project = defineComponent({
	kind: "project",
	label: "Project",
	description: "An engagement for one company (retainer/hourly/project) — the container for time, invoices, deliverables, documents.",
	table: projects,
	title: (r) => r.name,
	subtitle: (r) => `${r.engagementType} engagement`,
	status: { get: (r) => r.status },
	adminPath: (r, sid) => `/admin/projects/${sid}`,
	search: { columns: [projects.name, projects.notes] },
	ownerLinks: [{ key: "companyId", column: projects.companyId, kind: "company" }],
});

const doc = defineComponent({
	kind: "doc",
	label: "Doc",
	description:
		"CRDT markdown document — plain doc, LinkedIn post, or Basalt Dispatch issue. Agent writes land as versions for human review.",
	table: docs,
	title: (r) => r.title,
	subtitle: (r) => [r.kind ?? "doc", r.genre].filter(Boolean).join(" · "),
	status: {
		get: (r) => r.status,
		all: ["draft", "final", "scheduled", "publishing", "published", "failed"],
		labels: { draft: "draft — awaiting human review" },
	},
	adminPath: (r, sid) => `/admin/docs/${sid}`,
	publicPath: (r) => (r.shareToken ? `/share/${r.shareToken}` : null),
	search: { columns: [docs.title] },
});

const emailThread = defineComponent({
	kind: "email-thread",
	label: "Email thread",
	description: "A Gmail-backed inbox thread — synced raw material the brain distills from.",
	table: emailThreads,
	title: (r) => r.subject,
	subtitle: (r) => r.fromEmail,
	status: {
		get: (r) => (r.archived ? "archived" : r.unread ? "unread" : "inbox"),
		all: ["inbox", "unread", "archived"],
	},
	adminPath: () => `/admin/email`,
	search: { columns: [emailThreads.subject, emailThreads.snippet] },
});

const emailDraft = defineComponent({
	kind: "email-draft",
	label: "Email draft",
	description:
		"An outbox draft — agent-written email awaiting Collin's review (or scheduled auto-send). Campaign sends are real outbox rows.",
	table: emailOutbox,
	title: (r) => r.subject,
	subtitle: (r) => `to ${r.toEmail}`,
	status: {
		get: (r) => r.status,
		all: ["draft", "sending", "sent", "failed"],
	},
	adminPath: () => `/admin/email`,
	search: { columns: [emailOutbox.subject, emailOutbox.toEmail] },
});

const campaign = defineComponent({
	kind: "campaign",
	label: "Campaign",
	description:
		"A named outreach email sequence. Frozen template copy lives on the campaign; target companies progress through touch cadences.",
	table: campaigns,
	title: (r) => r.name,
	subtitle: (r) => r.description,
	adminPath: () => `/admin/campaigns`,
	search: { columns: [campaigns.name, campaigns.description] },
});

const prospect = defineComponent({
	kind: "prospect",
	label: "Prospect",
	description:
		"An outreach pipeline company on the CRM board (candidate → … → won). Brain wiring, ICP fit, and its outreach video link here.",
	table: outreachProspects,
	title: (r) => r.company,
	subtitle: (r) => r.contactName ?? r.email,
	status: {
		get: (r) => r.stage,
		all: [...OUTREACH_STAGES],
		labels: OUTREACH_STAGE_LABELS,
	},
	adminPath: () => `/admin/outreach`,
	search: {
		columns: [outreachProspects.company, outreachProspects.contactName, outreachProspects.email, outreachProspects.notes],
	},
	ownerLinks: [
		{ key: "campaignId", column: outreachProspects.campaignId, kind: "campaign" },
		{ key: "contactId", column: outreachProspects.contactId, kind: "contact" },
		{ key: "companyId", column: outreachProspects.companyId, kind: "company" },
	],
});

const sequenceTemplate = defineComponent({
	kind: "sequence-template",
	label: "Sequence template",
	description:
		"A multi-touch outreach cadence — ordered touches (channel, day offset, subject/note stub). Applying one to a prospect row schedules its next actions; completing a touch advances the row to the next step.",
	table: sequenceTemplates,
	title: (r) => r.name,
	subtitle: (r) => r.description,
	adminPath: () => `/admin/sequences`,
	search: { columns: [sequenceTemplates.name, sequenceTemplates.description] },
});

const video = defineComponent({
	kind: "video",
	label: "Video",
	description: "An outreach Loom/recording with watch telemetry; linked from campaign emails via /v/:id.",
	table: videos,
	title: (r) => r.title,
	subtitle: (r) => r.url,
	status: {
		get: (r) => r.status,
		all: ["unwatched", "watching", "watched", "completed"],
	},
	adminPath: () => `/admin/videos`,
	publicPath: (r, sid) => `/v/${sid}`,
	search: { columns: [videos.title, videos.description, videos.url] },
	ownerLinks: [{ key: "prospectId", column: videos.prospectId, kind: "prospect" }],
});

// meetings are documents rows with a transcript — same table, narrower view.
// where (not a separate table) is what keeps their cards/search consistent.
const meeting = defineComponent({
	kind: "meeting",
	label: "Meeting",
	description: "A meeting transcript (documents row with speaker blocks) — publishable to the client portal from /admin/meetings.",
	table: documents,
	where: isNotNull(documents.transcriptJson),
	title: (r) => r.title,
	subtitle: (r) => r.audioFileName ?? null,
	status: {
		get: (r) => r.visibility,
		all: ["client", "draft"],
		labels: { client: "published", draft: "draft (unpublished)" },
	},
	adminPath: (r, sid) => `/admin/meetings/${sid}`,
	search: { columns: [documents.title] },
	ownerLinks: [{ key: "projectId", column: documents.projectId, kind: "project" }],
});

const shortLink = defineComponent({
	kind: "short-link",
	label: "Short link",
	description: "A tracked /l/<slug> redirect with human-only click counts — used in posts, newsletters, outreach.",
	table: shortLinks,
	// slug-keyed, not uuid — needs the custom loader
	load: async (id) => {
		const [row] = await db.select().from(shortLinks).where(eq(shortLinks.slug, id)).limit(1);
		return row ?? null;
	},
	title: (r) => `/l/${r.slug}`,
	subtitle: (r) => r.target,
	adminPath: () => `/admin/links`,
	publicPath: (r) => `/l/${r.slug}`,
	search: { columns: [shortLinks.slug, shortLinks.target] },
});
const prompt = defineComponent({
	kind: "prompt",
	label: "Prompt",
	description:
		"A shareable piece of text (e.g. a tool-builder prompt) hosted at /p/<slug> — human opens and Copy-button hits counted anonymously on the public page.",
	table: prompts,
	title: (r) => r.title,
	subtitle: (r) => `${r.opens} opens · ${r.copies} copies`,
	adminPath: () => `/admin/prompts`,
	publicPath: (r) => `/p/${r.slug}`,
	search: { columns: [prompts.title, prompts.body] },
});

const secureShare = defineComponent({
	kind: "secure-share",
	label: "Secure share",
	description:
		"A guest upload link for secrets (.env files, API keys) — AES-256-GCM encrypted at rest, admin-viewable only. Clients upload via /drop/<token> with no login; the link never exposes contents.",
	table: secureShares,
	title: (r) => r.title,
	subtitle: (r) => (r.note ? r.note : null),
	status: {
		get: (r) => (r.expiresAt && r.expiresAt.getTime() < Date.now() ? "expired" : r.status),
		all: ["open", "closed", "expired"],
		labels: { open: "open — accepting uploads", closed: "closed" },
	},
	adminPath: (r, sid) => `/admin/secure-shares/${sid}`,
	publicPath: (r) => `/drop/${r.token}`,
	search: { columns: [secureShares.title] },
	ownerLinks: [{ key: "projectId", column: secureShares.projectId, kind: "project" }],
});

const invoice = defineComponent({
	kind: "invoice",
	label: "Invoice",
	description: "A project invoice (draft → sent → paid).",
	table: invoices,
	title: (r) => `Invoice ${r.number}`,
	subtitle: (r) => `$${r.amount}`,
	status: {
		get: (r) => r.status,
		all: ["draft", "sent", "paid"],
	},
	adminPath: async (r) => (r.projectId ? `/admin/projects/${await toShortId("project", r.projectId)}` : null),
	search: { columns: [invoices.number, invoices.notes] },
	ownerLinks: [{ key: "projectId", column: invoices.projectId, kind: "project" }],
});

const deliverable = defineComponent({
	kind: "deliverable",
	label: "Deliverable",
	description: "A unit of work on a project (planned → in_progress → review → completed).",
	table: deliverables,
	title: (r) => r.title,
	subtitle: (r) => r.description || null,
	status: {
		get: (r) => r.status,
		all: ["planned", "in_progress", "review", "completed"],
		labels: { in_progress: "in progress" },
	},
	adminPath: async (r) => (r.projectId ? `/admin/projects/${await toShortId("project", r.projectId)}` : null),
	search: { columns: [deliverables.title, deliverables.description] },
	ownerLinks: [{ key: "projectId", column: deliverables.projectId, kind: "project" }],
});

const agentRun = defineComponent({
	kind: "agent-run",
	label: "Agent run",
	description: "One settled Pi task, with per-model usage, API-equivalent cost, wall runtime, and a human-confirmed deliverable/project reference.",
	table: agentRuns,
	title: (r) => r.title,
	subtitle: (r) => `${r.workspace ?? "Pi"} · ${(r.elapsedMs / 60_000).toFixed(1)} min agent elapsed`,
	status: { get: (r) => r.status, all: ["proposed", "confirmed", "dismissed"] },
	adminPath: () => "/admin/agent-runs",
	search: { columns: [agentRuns.title, agentRuns.workspace] },
});

// Issues — the internal Linear-lite tracker (Collin + agents). Distinct from
// deliverables: deliverables are client-visible contract work shown in the
// portal; issues are internal and never exposed there. projectId is a
// reference (SET NULL on delete), so an issue survives its project. PRs link
// via entity_links (ISS-<n> key, lib/github-prs.ts); the issue read attaches
// the comment thread as issue extras (same pattern as quote items).
const issue = defineComponent({
	kind: "issue",
	label: "Issue",
	description:
		"An internal work item in the Linear-lite tracker (backlog → todo → in_progress → in_review → blocked/done). Agents and Collin create/move/comment via MCP + /admin/issues. NOT client-visible (that's a deliverable). ISS-<n> in a branch/PR title links the GitHub PR and moves status; optionally references a project. Issues nest one level: parent_issue_id makes an issue a sub-issue of another (a sub-issue can't itself be a parent).",
	table: issues,
	title: (r) => r.title,
	subtitle: (r) =>
		[`ISS-${r.number}`, r.assignee, r.description ? r.description.slice(0, 60) : null]
			.filter(Boolean)
			.join(" · ") || null,
	status: {
		get: (r) => r.status,
		all: [...ISSUE_STATUSES],
		labels: {
			in_progress: "in progress",
			in_review: "in review",
		},
	},
	adminPath: (r, sid) => `/admin/issues/${sid}`,
	search: { columns: [issues.title, issues.description, issues.assignee] },
	// parentIssueId is a self-FK: linksFor surfaces it as the sub-issue's owner
	// AND as the parent's children (the "parent card rolls up its children" rule).
	ownerLinks: [
		{ key: "projectId", column: issues.projectId, kind: "project" },
		{ key: "parentIssueId", column: issues.parentIssueId, kind: "issue" },
	],
});

// Internal dashboard users — the issue-assignee vocabulary (Collin + agents).
const user = defineComponent({
	kind: "user",
	label: "User",
	description:
		"An internal dashboard user (human or agent) — the vocabulary for issue assignment. issues.assignee stores the name string, so renaming a user orphans past assignments — names are stable.",
	table: users,
	title: (r) => r.name,
	subtitle: (r) => (r.kind === "agent" ? "agent" : null),
	status: { get: (r) => (r.active ? "active" : "inactive") },
	adminPath: () => `/admin/users`,
	search: { columns: [users.name] },
});


// Project status updates: Collin's client-facing broadcast posts. Emailing
// the company's stakeholders goes through lib/notify.ts (Resend); emailedAt
// marks the broadcast as sent.
const projectUpdate = defineComponent({
	kind: "project-update",
	label: "Project update",
	description:
		"A client-facing status update posted on a project and broadcast by email to the company's portal members — the weekly-update record. Post from the admin project page; the email carries a preview + this week's deliverables digest.",
	table: projectUpdates,
	title: (r) => r.title ?? r.body.slice(0, 60),
	subtitle: (r) => (r.emailedAt ? "emailed to stakeholders" : "posted — not emailed"),
	status: {
		get: (r) => (r.emailedAt ? "emailed" : "posted"),
		all: ["posted", "emailed"],
		labels: { posted: "posted — not emailed", emailed: "emailed to stakeholders" },
	},
	adminPath: async (r) => (r.projectId ? `/admin/projects/${await toShortId("project", r.projectId)}` : null),
	search: { columns: [projectUpdates.title, projectUpdates.body] },
	ownerLinks: [{ key: "projectId", column: projectUpdates.projectId, kind: "project" }],
});

// Pull requests mirror GitHub via the App webhook (lib/github-prs.ts).
// External objects — never owned by basalt; linked to deliverables via
// entity_links so a PR card survives a deleted deliverable and vice versa.
const pullRequest = defineComponent({
	kind: "pull_request",
	label: "Pull request",
	description:
		"A GitHub PR mirrored from the webhook. Matched to deliverables by the DEL-<n> key in branch name, title, or body; a merged PR moves linked deliverables to review.",
	table: pullRequests,
	title: (r) => `#${r.number} ${r.title}`,
	subtitle: (r) => `${r.repo} · ${r.author}`,
	status: {
		get: (r) => (r.merged ? "merged" : r.state),
		all: ["open", "merged", "closed"],
		labels: { open: "open", merged: "merged", closed: "closed" },
	},
	search: { columns: [pullRequests.title, pullRequests.repo, pullRequests.headBranch] },
});

// Automated Basalt code+security reviews, written by the basalt-reviewer
// GitHub App service into reviewer_reviews. One row per (PR, commit, lane);
// deep reviews carry test results. Linked to the PR mirror via entity_links.
const prReview = defineComponent({
	kind: "pr_review",
	label: "PR review",
	description:
		"An automated Basalt review of one PR at one commit — code findings + a security pass, posted on the PR by the Basalt Reviewer GitHub App. Deep reviews also ran the repo's tests in a sandbox. Status tracks delivery (posted/failed/skipped_reason); requests counts OpenCode Go usage.",
	table: reviewerReviews,
	title: (r) => `${r.repo}#${r.prNumber}`,
	subtitle: (r) => [
		r.lane,
		r.model,
		r.securityCount > 0 ? `${r.securityCount} security finding${r.securityCount === 1 ? "" : "s"}` : null,
	]
		.filter(Boolean)
		.join(" · "),
	status: {
		get: (r) => r.status,
		all: ["posted", "failed", "skipped_draft", "skipped_bot", "skipped_unapproved", "skipped_budget", "skipped_too_large", "failed_ledger"],
		labels: {
			posted: "posted",
			failed: "failed",
			skipped_draft: "skipped — draft",
			skipped_bot: "skipped — bot PR",
			skipped_unapproved: "skipped — unapproved install",
			skipped_budget: "skipped — budget",
			skipped_too_large: "skipped — diff too large",
			failed_ledger: "posted; ledger write failed",
		},
	},
	adminPath: () => `/admin/github/reviews`,
	search: { columns: [reviewerReviews.repo] },
});


// Weekly security audit findings, upserted by the scan workflow's findings
// POST. One row per deduped finding per company; statuses feed the deltas
// (new/open/fixed) and human decisions (accepted/false_positive) are sticky.
// Repo-scoped findings can open a fix PR from /admin/security.
const securityFinding = defineComponent({
	kind: "security_finding",
	label: "Security finding",
	description:
		"One deduplicated finding from the weekly Basalt security audit — dependency CVEs, leaked secrets, SAST hits, RLS gaps, website issues, infra CVEs (KEV items flagged). Status drives the week-over-week deltas; a fix PR can be opened with one click.",
	table: securityFindings,
	title: (r) => r.title,
	subtitle: (r) => `${r.tool} · ${r.severity}${r.where ? ` · ${r.where}` : ""}`,
	status: {
		get: (r) => r.status,
		all: ["new", "open", "fixed", "accepted", "false_positive"],
		labels: { new: "new this week", open: "still open", fixed: "fixed", accepted: "accepted risk", false_positive: "false positive" },
	},
	adminPath: () => `/admin/security`,
	search: { columns: [securityFindings.title, securityFindings.where, securityFindings.fingerprint] },
});

const techAsset = defineComponent({
	kind: "tech_asset",
	label: "Tech asset",
	description:
		"One piece of a client's declared tech footprint — a git repo, a public-facing site, or a hosted system with its CPE. Drives the weekly security scan's targets (GET /api/security/targets) and what the client's report covers. Managed on /admin/tech.",
	table: techAssets,
	title: (r) => r.name,
	subtitle: (r) => `${r.kind}${r.kind === "site" ? (r.activeScan ? " · active scan" : " · passive") : r.kind === "host" && r.cpe ? ` · ${r.cpe}` : ""}`,
	status: {
		get: (r) => (r.activeScan ? "active" : "in_roster"),
		all: ["in_roster", "active"],
		labels: { in_roster: "in roster", active: "active-scanned" },
	},
	adminPath: () => `/admin/tech`,
	search: { columns: [techAssets.name, techAssets.notes] },
});

// Quote = fixed-price proposal that becomes the contract once accepted and
// signed in the client portal. Narrative body lives in a docs row; the priced
// structure is quote_line_items in two groups (required / optional). Totals
// are computed on read, never stored — the math can't drift from the items.
type QuoteRow = typeof quotes.$inferSelect & {
	items: (typeof quoteItems.$inferSelect)[];
	totals: QuoteTotals;
	bodyDoc: { id: string; title: string; status: string } | null;
	signature: { signerName: string; signedAt: Date } | null;
};
const quote = defineComponent({
	kind: "quote",
	label: "Quote",
	description:
		"A fixed-price engagement proposal; accepted+signed in the portal it IS the contract. Narrative body is a docs row (edit prose in the doc editor); priced line items split required/optional with per-group subtotals. Structure mirrors the BCW Forms quote. Agents draft via MCP (drafts only); Collin sends, clients sign. Calibrate with project_actuals before drafting.",
	table: quotes,
	load: async (id): Promise<QuoteRow | null> => {
		const [row] = await db.select().from(quotes).where(eq(quotes.id, id)).limit(1);
		if (!row) return null;
		const [items, bodyDoc, sig] = await Promise.all([
			db.select().from(quoteItems).where(eq(quoteItems.quoteId, id)).orderBy(quoteItems.sortOrder),
			db.select({ id: docs.id, title: docs.title, status: docs.status }).from(docs).where(eq(docs.id, row.bodyDocId)).limit(1),
			db
				.select({ signerName: quoteSignatures.signerName, signedAt: quoteSignatures.createdAt })
				.from(quoteSignatures)
				.where(eq(quoteSignatures.quoteId, id))
				.orderBy(sql`created_at desc`)
				.limit(1),
		]);
		return { ...row, items, totals: computeQuoteTotals(items), bodyDoc: bodyDoc[0] ?? null, signature: sig[0] ?? null } satisfies QuoteRow;
	},
	title: (r) => r.title,
	subtitle: (r: typeof quotes.$inferSelect & { totals?: QuoteTotals }) => {
		// searchAll passes raw table rows (no embedded totals) — degrade gracefully
		if (!r.totals) return null;
		const lines = r.totals.optional.count > 0 ? `${r.totals.required.count}+${r.totals.optional.count} lines` : `${r.totals.required.count} lines`;
		return `$${Math.round(r.totals.total).toLocaleString("en-US")} · ${lines}`;
	},
	status: {
		get: (r) => r.status,
		all: ["draft", "sent", "accepted", "rejected"],
		labels: { sent: "sent — awaiting client", accepted: "accepted (signed)", rejected: "rejected" },
	},
	adminPath: (r, sid) => `/admin/quotes/${sid}`,
	search: { columns: [quotes.title] },
	ownerLinks: [
		{ key: "companyId", column: quotes.companyId, kind: "company" },
		{ key: "projectId", column: quotes.projectId, kind: "project" },
	],
});

const tool = defineComponent({
	kind: "tool",
	label: "Tool",
	description:
		"A client SaaS tool replaced (or slated for replacement) with an in-house build — the savings ledger behind /portal/value and admin net ROI.",
	table: tools,
	title: (r) => r.name,
	subtitle: (r) => `${usd(r.monthlyCost)}/mo · ${r.cutoverDate ? `cut over ${new Date(r.cutoverDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : "planned"}`,
	status: {
		get: (r) => (r.cutoverDate ? "replaced" : "planned"),
		all: ["replaced", "planned"],
		labels: { replaced: "replaced — savings accruing", planned: "planned — not yet cut over" },
	},
	adminPath: async (r) => (r.companyId ? `/admin/companies/${await toShortId("company", r.companyId)}` : null),
	search: { columns: [tools.name, tools.notes] },
	ownerLinks: [{ key: "companyId", column: tools.companyId, kind: "company" }],
});

const funnelRun = defineComponent({
	kind: "funnel-run",
	label: "Funnel run",
	description:
		"One pull of companies through a staged ICP funnel — items verify stage by stage; all-stage survivors auto-promote into outreach.",
	table: funnelRuns,
	title: (r) => r.note ?? `Run ${r.id.slice(0, 8)}`,
	subtitle: (r) => `funnel run · ${r.source}`,
	status: { get: (r) => r.status },
	adminPath: (r, sid) => `/admin/funnels/${sid}`,
	search: { columns: [funnelRuns.note, funnelRuns.source] },
	// no ownerLinks: the parent funnel is static config (six stages), not an
	// addressable component — linking to an unregistered kind renders deleted cards
});

// Custom load: generic table load alone would hide the per-stage verdicts —
// a run read without this shows a header and zero companies.
type FunnelItemRow = typeof funnelItems.$inferSelect & {
	stageResults?: { stage: string; verdict: string; note: string | null; method: string; evidenceUrl: string | null; checkedAt: Date }[];
	totalStages?: number | null;
};
const funnelItem = defineComponent({
	kind: "funnel-item",
	label: "Funnel item",
	description:
		"One company in a funnel run — its stage verdicts, evidence notes, and promotion state. Children of a funnel-run.",
	table: funnelItems,
	load: async (id): Promise<FunnelItemRow | null> => {
		const [row] = await db.select().from(funnelItems).where(eq(funnelItems.id, id)).limit(1);
		if (!row) return null;
		const [stageResults, run] = await Promise.all([
			db
				.select({
					stage: funnelStageResults.stage,
					verdict: funnelStageResults.verdict,
					note: funnelStageResults.note,
					method: funnelStageResults.method,
					evidenceUrl: funnelStageResults.evidenceUrl,
					checkedAt: funnelStageResults.checkedAt,
				})
				.from(funnelStageResults)
				.where(eq(funnelStageResults.itemId, id)),
			getRunStages(row.runId),
		]);
		return { ...row, stageResults, totalStages: run?.stages.length ?? null } satisfies FunnelItemRow;
	},
	title: (r) => r.companyName,
	subtitle: (r: FunnelItemRow) => {
		const place = [r.city, r.state].filter(Boolean).join(", ");
		const passed = r.stageResults?.filter((s) => s.verdict === "pass").length ?? 0;
		const gates = r.stageResults?.length ?? 0;
		const score = gates > 0 ? ` · ${passed}/${r.totalStages ?? gates} gates pass` : "";
		return place || score ? `${place}${score}` : null;
	},
	status: {
		get: (r) => (r.prospectId ? "promoted" : "pending"),
		all: ["pending", "promoted"],
		labels: { promoted: "promoted to outreach", pending: "in funnel" },
	},
	adminPath: async (r) => `/admin/funnels/${await toShortId("funnel-run", r.runId)}`,
	search: { columns: [funnelItems.companyName, funnelItems.city, funnelItems.state] },
	ownerLinks: [{ key: "runId", column: funnelItems.runId, kind: "funnel-run" }],
	// a run's roster is the payload — 10 (default) would hide most companies
	ownerQueryLimit: 500,
});

const proof = defineComponent({
	kind: "proof",
	label: "Client proof",
	description: "Project evidence, follow-up, private client feedback, and exact-copy publication consent. Admin captures baseline/results and requests review; only the authenticated client grants permission, then an admin publishes. Editing claims withdraws publication.",
	table: projectProofs,
	title: (r) => r.publicDraft.slice(0, 80) || "Project proof",
	subtitle: (r) => r.followUpOn ? `Follow up ${r.followUpOn}` : null,
	status: { get: (r) => r.publishedAt ? "published" : r.respondedAt ? "reviewed" : r.requestedAt ? "requested" : "collecting" },
	adminPath: (r, sid) => `/admin/proof/${sid}`,
	search: { columns: [projectProofs.baseline, projectProofs.result, projectProofs.publicDraft] },
	ownerLinks: [{ key: "projectId", column: projectProofs.projectId, kind: "project" }],
});

// NOTE: brain tables (brain_pages, brain_facts, …) are deliberately NOT
// registered — distilled knowledge is a separate subsystem with its own
// vocabulary (entity slugs). Unifying the two is a later, deliberate
// decision, not an omission.

/** Every component, keyed by kind. This object IS the map of the business. */
export const COMPONENTS: Record<string, AnyComponentDefinition> = {
	company: company as AnyComponentDefinition,
	contact: contact as AnyComponentDefinition,
	project: project as AnyComponentDefinition,
	doc: doc as AnyComponentDefinition,
	"email-thread": emailThread as AnyComponentDefinition,
	"email-draft": emailDraft as AnyComponentDefinition,
	campaign: campaign as AnyComponentDefinition,
	prospect: prospect as AnyComponentDefinition,
	"sequence-template": sequenceTemplate as AnyComponentDefinition,
	video: video as AnyComponentDefinition,
	meeting: meeting as AnyComponentDefinition,
	"short-link": shortLink as AnyComponentDefinition,
	prompt: prompt as AnyComponentDefinition,
	invoice: invoice as AnyComponentDefinition,
	deliverable: deliverable as AnyComponentDefinition,
	"agent-run": agentRun as AnyComponentDefinition,
	issue: issue as AnyComponentDefinition,
	"project-update": projectUpdate as AnyComponentDefinition,
	proof: proof as AnyComponentDefinition,
	techAsset: techAsset as AnyComponentDefinition,
	"pull_request": pullRequest as AnyComponentDefinition,
	"pr_review": prReview as AnyComponentDefinition,
	"security_finding": securityFinding as AnyComponentDefinition,
	"quote": quote as AnyComponentDefinition,
	tool: tool as AnyComponentDefinition,
	"funnel-run": funnelRun as AnyComponentDefinition,
	"funnel-item": funnelItem as AnyComponentDefinition,
	"secure-share": secureShare as AnyComponentDefinition,
	user: user as AnyComponentDefinition,
};

export function getComponent(kind: string): AnyComponentDefinition | undefined {
	return COMPONENTS[kind];
}

/** Row fields a named read never returns — secrets and oversized blobs. */
export const NAMED_READ_OMIT: Record<string, readonly string[]> = {
	// the token IS the guest upload link (its URL is /drop/<token>) and the
	// wrapped DEK is key material — the row's purpose is metadata, not secrets
	"secure-share": ["token", "wrappedDek"],
	// meetings are documents rows; the transcript is a huge string the
	// scalar projection alone would truncate mid-word — omit it entirely
	meeting: ["transcriptJson"],
};

/** Apply the per-kind omit list to a raw row (no-op for most kinds). */
export function rowForNamedRead(kind: string, row: Record<string, unknown>): Record<string, unknown> {
	const omit = NAMED_READ_OMIT[kind];
	if (!omit?.length) return row;
	return Object.fromEntries(Object.entries(row).filter(([k]) => !omit.includes(k)));
}

export type NamedReadTool = {
	name: string;
	description: string;
	inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
};

const UUID_HINT = "row id (uuid, from search_components)";

/** Per-kind payload notes — what a named read carries beyond the generic card/row/links shape. */
const READ_EXTRAS: Record<string, string> = {
	issue: "Returns the card, the FULL description (never truncated), and the comment thread; accepts an ISS-<n> key or uuid.",
	quote: "Returns the card, the scalar row, the priced line items, and computed totals.",
	"email-draft": "Returns the card, the scalar row, and the full draft body (the payload create_email_draft revisions need).",
	company: "Rides the company brain: distilled brief, top facts, and open loops when a brain page exists — no separate query call needed.",
	contact: "Rides the person's brain page: distilled brief + top facts when one exists.",
	project: "Rides the project's brain page: distilled brief + top facts when one exists.",
	prospect: "Rides the prospect's brain page: distilled brief + top facts when one exists.",
	deliverable: "Rides the parent project's brain page: distilled brief + top facts when one exists.",
};

/** Kinds whose generated get_<kind> would collide with a hand-written tool —
 *  the hand-written one is deeper (get_doc carries the markdown body and
 *  version history a row-read can't) and stays. */
const NAMED_READ_SKIP = new Set(["doc"]);
/** One get_<kind> per registered kind, generated from the registry — adding a
 *  component exposes its named read for free (the registry is the map). */
export function namedReadTools(): NamedReadTool[] {
	return Object.values(COMPONENTS).filter((d) => !NAMED_READ_SKIP.has(d.kind)).map((d) => {
		const idDesc = d.kind === "issue" ? "row id (uuid) or its ISS-<n> key" : d.kind === "short-link" ? "its slug (e.g. promo-2026)" : UUID_HINT;
		const omit = NAMED_READ_OMIT[d.kind]?.length ? ` Omits ${NAMED_READ_OMIT[d.kind]!.join(" and ")}.` : "";
		const extra = READ_EXTRAS[d.kind];
		return {
			name: `get_${d.kind.replaceAll("-", "_")}`,
			description: `One ${d.label} by id — ${d.description.slice(0, 180)}${omit} Payload: card, row (scalar subset, 200-char caps), links in both directions.${extra ? ` ${extra}` : ""} list_component_types maps every kind.`,
			inputSchema: {
				type: "object",
				properties: {
					id: { type: "string", description: idDesc },
					chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
				},
				required: ["id"],
			},
		};
	});
}

/** Named-write policy — which fields create_<kind>/update_<kind> may touch.
 *  A kind absent here has NO agent write path: money (invoices, quotes are
 *  already served by their own draft-only tools), client broadcasts, consent
 *  workflows, externally owned rows (Gmail threads, webhook mirrors, reviewer
 *  records), human decisions (users, secure shares, active scans, savings
 *  ledger, private proof evidence). That absence IS the policy. */
export const NAMED_WRITES: Record<string, { create?: readonly string[]; update?: readonly string[] }> = {
	company: { create: ["name"], update: ["name", "aliases"] },
	contact: { create: ["name", "email", "company_id"], update: ["name", "email", "is_active"] },
	project: { create: ["name", "company_id", "engagement_type", "notes"], update: ["name", "status", "start_date", "end_date", "notes"] },
	deliverable: { create: ["project_id", "title", "description"], update: ["title", "description", "status"] },
	video: { update: ["title", "description"] },
	campaign: { update: ["name", "description"] },
	tech_asset: { create: ["company_id", "kind", "name", "cpe", "notes"], update: ["name", "cpe", "notes"] },
};

const WRITE_NOTES: Record<string, { create?: string; update?: string }> = {
	company: { update: "aliases is comma-separated; empty clears it." },
	contact: { create: "No invite email is sent — portal invites stay human-run.", update: "email must stay unique; is_active=false deactivates instead of deleting." },
	project: { create: "engagement_type is retainer|hourly|project; pricing fields stay human-managed.", update: "status is active|paused|completed; pricing fields stay human-managed." },
	deliverable: { create: "Appends to the project's deliverable list.", update: "status is planned|in_progress|review|completed|blocked." },
	video: { update: "Watch telemetry and the prospect owner are server-owned — not editable here." },
	campaign: { update: "Sequence templates live in set_campaign_templates; name/description only here." },
	tech_asset: { create: "kind is repo|site|host; repos are owner/name, sites are http(s) URLs, cpe is hosts-only. Active scanning stays OFF — enabling it is a human decision on /admin/tech.", update: "name/cpe/notes only — kind, company, and the active-scan toggle are human-managed." },
};

const WRITE_FIELD_DESC: Record<string, string> = {
	name: "display name (required on create)",
	aliases: "comma-separated pseudonyms — empty clears",
	email: "unique address, lowercased",
	company_id: "companies id — search_components has ids",
	project_id: "projects id — search_components has ids",
	engagement_type: "retainer | hourly | project",
	status: "per-kind status value (see the tool description)",
	start_date: "YYYY-MM-DD",
	end_date: "YYYY-MM-DD",
	title: "display title",
	description: "free text",
	notes: "free text",
	kind: "repo | site | host",
	cpe: "CPE string — hosts only",
	is_active: "false deactivates the profile",
};

/** create_<kind>/update_<kind> per NAMED_WRITES, generated from the registry.
 *  Schema names are the policy names verbatim — the whitelist and the
 *  advertised schema must never drift. */
export function namedWriteTools(): NamedReadTool[] {
	const tools: NamedReadTool[] = [];
	for (const d of Object.values(COMPONENTS)) {
		const spec = NAMED_WRITES[d.kind];
		if (!spec) continue;
		const toolName = d.kind.replaceAll("-", "_");
		const notes = WRITE_NOTES[d.kind] ?? {};
		if (spec.create) {
			const required = spec.create.filter((f) => !["description", "notes", "cpe", "engagement_type"].includes(f));
			tools.push({
				name: `create_${toolName}`,
				description: `Create one ${d.label}: ${spec.create.join(", ")}. ${notes.create ?? ""} Read it back with get_${toolName}.`.trim(),
				inputSchema: {
					type: "object",
					properties: Object.fromEntries(spec.create.map((f) => [f, { type: f === "is_active" ? "boolean" : "string", description: WRITE_FIELD_DESC[f] }])),
					required,
				},
			});
		}
		if (spec.update) {
			tools.push({
				name: `update_${toolName}`,
				description: `Update one ${d.label}: ${spec.update.join(", ")} (unspecified fields unchanged). ${notes.update ?? ""} Read-before-write: call get_${toolName} (or search_components) first.`.trim(),
				inputSchema: {
					type: "object",
					properties: {
						id: { type: "string", description: UUID_HINT },
						...Object.fromEntries(spec.update.map((f) => [f, { type: f === "is_active" ? "boolean" : "string", description: WRITE_FIELD_DESC[f] }])),
						chat_uuid: { type: "string", description: "your session id — scopes the read-before-write ledger" },
					},
					required: ["id"],
				},
			});
		}
	}
	return tools;
}

/** Discovery list: kinds, labels, teaching descriptions, status vocab. */
export function listComponentTypes(): ComponentTypeSummary[] {
	return Object.values(COMPONENTS).map((d) => ({
		kind: d.kind,
		label: d.label,
		description: d.description,
		// real state vocabulary when the component declares one — label keys
		// alone hide states like published/sent that agents must discover
		statuses: d.status?.all ?? Object.keys(d.status?.labels ?? {}),
	}));
}

// ── Row loading + cards ────────────────────────────────────────────

export async function loadRow(def: AnyComponentDefinition, id: string): Promise<Record<string, unknown> | null> {
	if (def.load) return def.load(id);
	if (!def.table) return null;
	// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry table
	const tbl = def.table as any;
	const [row] = await db
		.select()
		.from(def.table)
		.where(and(eq(tbl.id, id), def.where ?? sql`true`))
		.limit(1);
	return (row as Record<string, unknown>) ?? null;
}

/** Row-level card projection. Missing rows resolve to deleted cards. */
export async function resolveCard(ref: EntityRef): Promise<ComponentCard> {
	const def = getComponent(ref.kind);
	if (!def) return deletedCard(ref);
	// short ids resolve to uuids at the single generic entry (cards, named reads,
	// mentions) — slug-keyed kinds (short-link) skip: their ids are already short
	let id = ref.id;
	if (def.table && getTableColumns(def.table).id && !looksLikeUuid(id)) {
		id = (await resolveId(def.kind, id)) ?? "";
		if (!id) return deletedCard(ref);
	}
	const row = await loadRow(def, id);
	if (!row) return deletedCard(ref);
	return cardFromRow(def, row);
}

/** Map key for a (kind, id). UUID ids normalize to lowercase — Postgres uuid
 *  comparison is case-insensitive (eq(uuid_col, '3FB8…') matched pre-batch),
 *  so the JS map must not be stricter than the SQL it replaced. Non-uuid ids
 *  (slugs) stay case-sensitive. */
function cardKey(kind: string, id: string): string {
	return `${kind}:${looksLikeUuid(id) ? id.toLowerCase() : id}`;
}

/** Batch card resolve: one db round-trip per distinct table kind (custom
 *  loader kinds fall back to per-id loads, still parallel). Missing rows
 *  resolve to deleted cards; input order preserved. */
export async function resolveCards(refs: EntityRef[]): Promise<ComponentCard[]> {
	const rowsByKind = await loadRowsFor(refs);
	return Promise.all(refs.map(async (ref) => {
		const row = rowsByKind.get(cardKey(ref.kind, ref.id));
		if (!row) return deletedCard(ref);
		return cardFromRow(getComponent(ref.kind)!, row);
	}));
}

/** Batchable = table-backed, no custom loader, and an `id` column to inArray on.
 *  Slug-keyed tables (short_links has no id) route through loadRow per-id instead —
 *  same path as the pre-batch code, so batching is never worse than it was. */
function batchable(def: ReturnType<typeof getComponent>): boolean {
	return !!def && !!def.table && !def.load && !!(def.table as any).id;
}

/** One select per distinct kind for a set of refs. Key: `${kind}:${id}`. */
async function loadRowsFor(refs: EntityRef[]): Promise<Map<string, Record<string, unknown>>> {
	const byKind = new Map<string, Set<string>>();
	for (const ref of refs) {
		// non-batchable (unknown kind, custom loader, slug-keyed table) or non-uuid
		// ids (short-id refs — resolveId lives in the fallback, mirroring resolveCard)
		if (!batchable(getComponent(ref.kind)) || !looksLikeUuid(ref.id)) continue;
		let ids = byKind.get(ref.kind);
		if (!ids) byKind.set(ref.kind, (ids = new Set()));
		ids.add(ref.id);
	}
	const rows = new Map<string, Record<string, unknown>>();
	await Promise.all([
		...[...byKind].map(async ([kind, ids]) => {
			const def = getComponent(kind)!;
			// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry table
			const tbl = def.table as any;
			const batch = await db
				.select()
				.from(def.table!)
				.where(and(inArray(tbl.id, [...ids]), def.where ?? sql`true`));
			for (const row of batch as Record<string, unknown>[]) {
				// biome-ignore lint/suspicious/noExplicitAny: slug-keyed kinds
				rows.set(cardKey(kind, String(row.id ?? (row as any).slug ?? "")), row);
			}
		}),
		// non-batchable kinds (custom loaders, slug-keyed tables) and non-uuid ids
		// (short-id refs) keep their per-id loadRow — the exact path resolveCard
		// uses, just parallel; keyed by the ORIGINAL ref id resolveCards looks up
		...refs.map(async (ref) => {
			if (batchable(getComponent(ref.kind)) && looksLikeUuid(ref.id)) return;
			const def = getComponent(ref.kind);
			if (!def) return;
			let id = ref.id;
			if (def.table && getTableColumns(def.table).id && !looksLikeUuid(id)) {
				id = (await resolveId(def.kind, id)) ?? "";
				if (!id) return; // unresolved short id → missing map entry → deleted card
			}
			const row = await loadRow(def, id);
			if (row) rows.set(cardKey(ref.kind, ref.id), row);
		}),
	]);
	return rows;
}

export function deletedCard(ref: EntityRef): ComponentCard {
	return {
		kind: ref.kind,
		id: ref.id,
		shortId: null,
		title: ref.kind,
		subtitle: null,
		status: null,
		statusLabel: null,
		adminUrl: null,
		publicUrl: null,
		updatedAt: null,
		deleted: true,
	};
}

export async function cardFromRow(def: AnyComponentDefinition, row: Record<string, unknown>): Promise<ComponentCard> {
	const status = def.status?.get(row) ?? null;
	const updatedRaw = (row.updatedAt ?? row.createdAt) as { toISOString?: () => string } | null;
	// the row's own short id — slug-keyed rows (short-link, prompt) are already short
	const rawId = String(row.id ?? "");
	const shortId = looksLikeUuid(rawId) ? await toShortId(def.kind, rawId) : null;
	return {
		kind: def.kind,
		// biome-ignore lint/suspicious/noExplicitAny: registry rows are heterogeneous
		id: String(row.id ?? (row as any).slug ?? ""),
		shortId,
		title: def.title(row as never),
		subtitle: def.subtitle?.(row as never) ?? null,
		status,
		statusLabel: status === null ? null : def.status?.labels?.[status] ?? status,
		adminUrl: (await def.adminPath?.(row as never, shortId)) ?? null,
		publicUrl: (await def.publicPath?.(row as never, shortId)) ?? null,
		updatedAt: updatedRaw?.toISOString?.() ?? null,
		deleted: false,
	};
}

// ── Search ─────────────────────────────────────────────────────────

/** One query across every registered component (registry-driven union). */
export async function searchAll(q: string, limitPerKind = 5): Promise<{ hits: ComponentSearchHit[]; truncated: boolean }> {
	const needle = `%${q.trim()}%`;
	if (!q.trim()) return { hits: [], truncated: false };
	// An issue key identifies one row, even when its title does not mention the key.
	const number = issueNumber(q);
	if (number !== null) {
		const [row] = await db.select().from(issues).where(eq(issues.number, number)).limit(1);
		if (!row) return { hits: [], truncated: false };
		const card = await cardFromRow(issue as AnyComponentDefinition, row);
		return { hits: [{ kind: card.kind, id: card.id, title: card.title, subtitle: card.subtitle, status: card.status, statusLabel: card.statusLabel, shortId: card.shortId }], truncated: false };
	}
	const results = await Promise.all(
		Object.values(COMPONENTS)
			.filter((d) => d.table && d.search?.columns.length)
			.map(async (def) => {
				const conds = def.search!.columns.map((c) => ilike(c, needle));
				// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry table
				const rows = await db
					.select()
					.from(def.table!)
					.where(and(def.where ?? sql`true`, or(...conds)))
					.limit(limitPerKind);
				return Promise.all(rows.map(async (row: Record<string, unknown>) => {
					const status = def.status?.get(row) ?? null;
					const rawId = String(row.id ?? (row as any).slug ?? "");
					const shortId = looksLikeUuid(rawId) ? await toShortId(def.kind, rawId) : null;
					return {
						kind: def.kind,
						id: rawId,
						title: def.title(row as never),
						subtitle: def.subtitle?.(row as never) ?? null,
						status,
						statusLabel: status === null ? null : def.status?.labels?.[status] ?? status,
						shortId,
					} satisfies ComponentSearchHit;
				}));
			}),
	);
	const flat = results.flat();
	// honest truncation: 5/kind then a global 40 slice means later kinds can
	// vanish even when strongly relevant — say so instead of implying completeness (F5)
	return { hits: flat.slice(0, 40), truncated: flat.length > 40 };
}

// ── Links ──────────────────────────────────────────────────────────

export type ResolvedLink = {
	direction: "out" | "in";
	linkType: string;
	context: string | null;
	card: ComponentCard;
};

export type ComponentLinks = {
	/** declared FK owners of this row (project → its company, video → its prospect) */
	owners: { via: string; card: ComponentCard }[];
	/** rows whose declared FKs point at this one (company ← its projects) */
	children: { via: string; card: ComponentCard }[];
	/** entity_links rows, both directions, with resolved cards */
	links: ResolvedLink[];
	/** a backlink cap was hit — the picture may be partial (F5) */
	truncated: boolean;
};

/** Link picture for a component: declared FKs (ownership) both directions +
 *  entity_links (references) both directions. Backlink queries are capped;
 *  `truncated` says when a cap was hit so callers know it may be partial. */
export async function linksFor(
	ref: EntityRef,
	preloadedRow?: Record<string, unknown> | null,
): Promise<ComponentLinks> {
	const def = getComponent(ref.kind);
	if (!def) return { owners: [], children: [], links: [], truncated: false };
	// callers that already loaded the row (named MCP reads) pass it in — skips a duplicate db round-trip
	const row = preloadedRow === undefined ? await loadRow(def, ref.id) : preloadedRow;
	let truncated = false;

	// declared FK out: this row's owner columns → owner cards (batched)
	const owners: ComponentLinks["owners"] = [];
	if (row && def.ownerLinks) {
		const ownerRefs = def.ownerLinks
			.filter((link) => typeof row[link.key] === "string" && row[link.key])
			.map((link) => ({ via: link.key, kind: link.kind, id: row[link.key] as string }));
		const ownerCards = await resolveCards(ownerRefs);
		for (const [i, ref] of ownerRefs.entries()) owners.push({ via: ref.via, card: ownerCards[i]! });
	}

	// declared FK in: other components whose ownerLinks point at this kind
	const children: ComponentLinks["children"] = [];
	await Promise.all(
		Object.values(COMPONENTS)
			.filter((d) => d.table && d.ownerLinks?.some((l) => l.kind === ref.kind)) // self-FKs allowed (issue.parentIssueId)
			.map(async (d) => {
				for (const link of d.ownerLinks!.filter((l) => l.kind === ref.kind)) {
					// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry table
					const rows = await db
						.select()
						.from(d.table!)
						.where(and(eq(link.column, ref.id), d.where ?? sql`true`))
						.limit(d.ownerQueryLimit ?? 10);
					if (rows.length >= (d.ownerQueryLimit ?? 10)) truncated = true;
					for (const r of rows as Record<string, unknown>[]) {
						children.push({ via: `${d.kind}.${link.key}`, card: await cardFromRow(d, r) });
					}
				}
			}),
	);

	// entity_links both directions
	const { entityLinks } = await import("~/db/schema");
	const rows = await db
		.select()
		.from(entityLinks)
		.where(
			or(
				and(eq(entityLinks.fromKind, ref.kind), eq(entityLinks.fromId, ref.id)),
				and(eq(entityLinks.toKind, ref.kind), eq(entityLinks.toId, ref.id)),
			),
		)
		.limit(51);
	if (rows.length > 50) truncated = true;
	const linkRows = rows.slice(0, 50);
	const linkCards = await resolveCards(
		linkRows.map((r) =>
			r.fromKind === ref.kind && r.fromId === ref.id
				? { kind: r.toKind, id: r.toId }
				: { kind: r.fromKind, id: r.fromId },
		),
	);
	const links: ResolvedLink[] = linkRows.map((r, i) => ({
		direction: r.fromKind === ref.kind && r.fromId === ref.id ? "out" : "in",
		linkType: r.linkType,
		context: r.context,
		card: linkCards[i]!,
	}));

	return { owners, children, links, truncated };
}
