import { query, formAction, revalidate } from "@solidjs/router";
import { redirect } from "@solidjs/web";
import { eq, and, desc, asc, inArray, isNull, isNotNull, ilike, gt, gte, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { getTableColumns } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { acceptanceImportNote, importQuoteDeliverables } from "~/lib/quote-import";
import { ensureSavedSearches } from "~/lib/saved-searches";
import { dateOrNull } from "./queries";
import { validateParentLink } from "./issue-parents";
import { UUID_RE } from "~/lib/uuid";
import { resolveId, shortIdsFor } from "~/lib/short-id";
import { getAuthedClient, getCurrentUser } from "./session";
import { requireAdmin } from "./admin-session";
import { exchangeGithubCode, verifyGithubAuthState } from "./github-prs";
import { supabaseService } from "./supabase";
import { db } from "~/db";
import {
	companies,
	clientMembers,
	clientCompanyMembers,
	clientMemberEmails,
	projects,
	documents,
	invoices,
	deliverables,
	deliverableUpdates,
	issues,
	issueComments,
	issueEvents,
	users,
	projectUpdates,
	timeEntries,
	tools,
	apiKeys,
	outreachProspects,
	sequenceTemplates,
	savedSearches,
	prospectTouches,
	videos,
	campaigns,
	campaignCompanies,
	emailMessages,
	brainRequests,
	docs,
	OUTREACH_STAGES,
	quotes,
	quoteItems,
	quoteVersions,
	quoteSignatures,
	entityLinks,
	pullRequests,
	githubUsers,
	githubInstallations,
	reviewerInstallations,
	reviewerReviews,
	securityFindings,
	techAssets,
	securityReports,
	fixRequests,
	reviewerFindings,
	REVIEWER_FINDING_STATUSES,
	SECURITY_FINDING_STATUSES,
} from "~/db/schema";
import type {
	DocumentType,
	InvoiceStatus,
	DeliverableStatus,
	IssueStatus,
	OutreachStage,
	OutreachProspect,
	CampaignTouch,
} from "~/db/schema";
import { getPersonDossier } from "~/lib/people";
import { grossSavedForCompany, billedAmount } from "~/lib/value";
import { generateApiKey, hashKey, keyPrefix } from "~/lib/crypto";
import { normalizeBrainTools } from "~/lib/brain-activity";
import { contactSuggestionsFor, latestThreadFor } from "~/lib/outreach-email";
import { triggerSyncIfStale } from "~/lib/email-queries";
import { lintVoiceText, recordLintOverrides } from "~/lib/voice-lint-db";
import { DEFAULT_TEMPLATE_DESCRIPTION, DEFAULT_TEMPLATE_NAME, DEFAULT_TEMPLATE_STEPS } from "~/lib/sequence";
import { sendStatusUpdateEmail, sendQuoteReadyEmail } from "~/lib/notify";
import { campaignStats } from "~/lib/campaign-stats";
import { setProspectVideo } from "~/lib/videos";
import { createDoc } from "~/lib/docs";
import { computeQuoteTotals } from "~/lib/quotes";
import { getProjectQuery, getProjectsQuery } from "~/lib/queries";
import { getProjectActuals } from "~/lib/quote-actuals";
import { logIssueEvents } from "~/lib/issue-events";
import type { Video } from "~/db/schema";
import type { QuoteStatus } from "~/db/schema";

// ── Auth guard ────────────────────────────────────────────────────

export { requireAdmin };

// ── Companies ─────────────────────────────────────────────────────

export const getCompaniesQuery = query(async () => {
	"use server";
	await requireAdmin();
	const companyRows = await db.select().from(companies).orderBy(desc(companies.createdAt));
	const companySidMap = await shortIdsFor("company", companyRows.map((c) => c.id));
	return companyRows.map((c) => ({ ...c, shortId: companySidMap.get(c.id) ?? c.id }));
}, "admin-companies");

export const createCompanyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.insert(companies).values({
		name: String(formData.get("name")),
	});
	throw redirect("/admin/companies");
}, "createCompany");

/** Pseudonyms the meeting publisher matches against Anarlog titles.
 *  Input: comma-separated; stored as a JSON array of strings. */
export const updateCompanyAliasesAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const aliases = String(formData.get("aliases") || "")
		.split(",")
		.map((a) => a.trim())
		.filter(Boolean);
	await db
		.update(companies)
		.set({ aliases: aliases.length ? JSON.stringify(aliases) : null })
		.where(eq(companies.id, id));
	return { success: "Aliases saved." };
}, "updateCompanyAliases");

// ── Members ───────────────────────────────────────────────────────

export const getMembersQuery = query(async () => {
	"use server";
	await requireAdmin();
	return db.select().from(clientMembers).orderBy(desc(clientMembers.createdAt));
}, "admin-members");

export const getCompanyMembersQuery = query(async (companyId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("company", companyId);
	if (!rid) return [];
	return db
		.select({
			...getTableColumns(clientMembers),
		})
		.from(clientCompanyMembers)
		.innerJoin(
			clientMembers,
			eq(clientMembers.id, clientCompanyMembers.memberId),
		)
		.where(eq(clientCompanyMembers.companyId, rid));
}, "admin-company-members");

export const createMemberAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const companyId = String(formData.get("company_id"));
	const email = String(formData.get("email")).toLowerCase();
	const name = String(formData.get("name"));

	const [member] = await db.insert(clientMembers).values({ name, email }).returning();

	// Link member to the company first so the row is fully usable regardless of
	// whether the invite email sends on the first try.
	await db
		.insert(clientCompanyMembers)
		.values({ memberId: member.id, companyId })
		.onConflictDoNothing();

	// Supabase sends the invite email; the client sets their own password.
	const redirectTo = inviteRedirect();
	const { error } = await supabaseService().auth.admin.inviteUserByEmail(email, {
		data: { name },
		...(redirectTo ? { redirectTo } : {}),
	});
	if (error)
		return { error: `Member created, but the invite email failed: ${error.message}` };

	return { success: `Member created. Invite sent to ${email}.` };
}, "createMember");

export const linkMemberAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const memberId = String(formData.get("member_id"));
	const companyId = String(formData.get("company_id"));
	await db
		.insert(clientCompanyMembers)
		.values({ memberId, companyId })
		.onConflictDoNothing();
	throw redirect(`/admin/companies/${companyId}`);
}, "linkMember");

// Full removal: deletes the auth user, the member row, and (via FK cascade)
// every company link + API key. Deliberately NOT an "unlink from one company" —
// if a member belongs to multiple companies, removing them here removes them
// everywhere. Re-create via "Add Member" if that's ever wrong.
export const removeMemberAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const memberId = String(formData.get("member_id"));
	const [member] = await db
		.select({ email: clientMembers.email })
		.from(clientMembers)
		.where(eq(clientMembers.id, memberId))
		.limit(1);
	if (!member) return { error: "Member not found" };

	// Find the auth user by email (admin API has no email filter; a handful of
	// users, one page covers it).
	const svc = supabaseService();
	const { data: users } = await svc.auth.admin.listUsers({ perPage: 1000 });
	const authUser = users?.users?.find((u) => u.email === member.email);
	if (authUser) {
		const { error: delError } = await svc.auth.admin.deleteUser(authUser.id);
		if (delError) return { error: `Could not delete login: ${delError.message}` };
	}

	await db.delete(clientMembers).where(eq(clientMembers.id, memberId));
	return { success: `${member.email} removed.` };
}, "removeMember");

/** Redirect URL for Supabase invite/reset links (must be allowlisted in Supabase Auth settings). */
function inviteRedirect(): string | null {
	const site = process.env.PUBLIC_SITE_URL;
	return site ? `${site.replace(/\/$/, "")}/portal/login` : null;
}

export const resendInviteAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const [member] = await db
		.select({ email: clientMembers.email })
		.from(clientMembers)
		.where(eq(clientMembers.id, id))
		.limit(1);
	if (!member) return { error: "Member not found" };

	const redirectTo = inviteRedirect();
	const { error } = await supabaseService().auth.admin.inviteUserByEmail(
		member.email,
		{ ...(redirectTo ? { redirectTo } : {}) },
	);
	if (error) return { error: error.message };
	return { success: "Invite re-sent." };
}, "resendInvite");

// Emails of auth users who have signed in at least once. A member whose email
// is NOT in this list has a pending invite (never accepted, expired, or the
// auth user was never created) — that's who the "Resend Invite" button is for.
export const getSignedInEmailsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const { data } = await supabaseService().auth.admin.listUsers({
		perPage: 1000,
	});
	return (data?.users ?? [])
		.filter((u) => u.last_sign_in_at)
		.map((u) => u.email!);
}, "admin-signed-in-emails");

export const toggleMemberActiveAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const isActive = formData.get("is_active") === "true";
	await db
		.update(clientMembers)
		.set({ isActive: !isActive })
		.where(eq(clientMembers.id, id));
	throw redirect("/admin/companies");
}, "toggleMemberActive");

// ── Projects (for select dropdowns) ───────────────────────────────

export const getProjectsForSelectQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			id: projects.id,
			name: projects.name,
			companyId: projects.companyId,
			companyName: companies.name,
		})
		.from(projects)
		.innerJoin(companies, eq(companies.id, projects.companyId))
		.orderBy(projects.name);
	const sidMap = await shortIdsFor("project", rows.map((r) => r.id));
	return rows.map((r) => ({ ...r, shortId: sidMap.get(r.id) ?? r.id }));
}, "admin-projects-select");

export const getCompaniesForSelectQuery = query(async () => {
	"use server";
	await requireAdmin();
	return db.select().from(companies).orderBy(companies.name);
}, "admin-companies-select");

// ── Documents ─────────────────────────────────────────────────────

export const getDocumentsQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	return db
		.select()
		.from(documents)
		.where(eq(documents.projectId, rid))
		.orderBy(desc(documents.createdAt));
}, "admin-documents");

export const createDocumentLinkAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.insert(documents).values({
		projectId: String(formData.get("project_id")),
		type: String(formData.get("type") || "link") as DocumentType,
		title: String(formData.get("title")),
		url: String(formData.get("url")),
		description: String(formData.get("description") || ""),
		content: String(formData.get("content") || "") || null,
		visibility: "client",
	});
	const ref = formData.get("_referer");
	throw redirect(ref ? String(ref) : "/admin/companies");
}, "createDocumentLink");

export const deleteDocumentAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const storagePath = String(formData.get("storage_path") || "");
	const audioPath = String(formData.get("audio_path") || "");
	const paths = [storagePath, audioPath].filter(Boolean);
	try {
		if (paths.length) {
			const svc = supabaseService();
			await svc.storage.from("portal-docs").remove(paths);
		}
		await db.delete(documents).where(eq(documents.id, id));
		return { success: "Document deleted." };
	} catch (e) {
		return { error: e instanceof Error ? e.message : "Failed to delete document." };
	}
}, "deleteDocument");

// ── Invoices ──────────────────────────────────────────────────────

export const getInvoicesQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	return db
		.select()
		.from(invoices)
		.where(eq(invoices.projectId, rid))
		.orderBy(desc(invoices.createdAt));
}, "admin-invoices");

export const createInvoiceAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.insert(invoices).values({
		projectId: String(formData.get("project_id")),
		number: String(formData.get("number")),
		amount: Number(formData.get("amount")),
		status: String(formData.get("status") || "draft") as InvoiceStatus,
		issueDate: new Date(String(formData.get("issue_date"))),
		dueDate: formData.get("due_date")
			? new Date(String(formData.get("due_date")))
			: null,
		paymentUrl: formData.get("payment_url")
			? String(formData.get("payment_url"))
			: null,
		notes: String(formData.get("notes") || ""),
	});
	const ref = formData.get("_referer");
	throw redirect(ref ? String(ref) : "/admin/companies");
}, "createInvoice");

export const deleteInvoiceAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const storagePath = String(formData.get("storage_path") || "");
	try {
		if (storagePath) {
			const svc = supabaseService();
			await svc.storage.from("portal-docs").remove([storagePath]);
		}
		await db.delete(invoices).where(eq(invoices.id, id));
		return { success: "Invoice deleted." };
	} catch (e) {
		return { error: e instanceof Error ? e.message : "Failed to delete invoice." };
	}
}, "deleteInvoice");

// ── Replaced SaaS tools (savings ledger) ─────────────────────────

export const getCompanyToolsQuery = query(async (companyId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("company", companyId);
	if (!rid) return [];
	return db
		.select()
		.from(tools)
		.where(eq(tools.companyId, rid))
		.orderBy(desc(tools.createdAt));
}, "admin-company-tools");

export const createToolAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.insert(tools).values({
		companyId: String(formData.get("company_id")),
		name: String(formData.get("name")),
		monthlyCost: Number(formData.get("monthly_cost") || 0),
		cutoverDate: formData.get("cutover_date") ? new Date(String(formData.get("cutover_date"))) : null,
		notes: String(formData.get("notes") || "") || null,
		// unchecked checkbox = field absent; only the admin UI calls these actions
		clientVisible: formData.get("client_visible") !== null,
	});
	await revalidate(getCompanyValueQuery.key);
	throw redirect(String(formData.get("_referer") || "/admin/companies"));
}, "createTool");

export const updateToolAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db
		.update(tools)
		.set({
			name: String(formData.get("name")),
			monthlyCost: Number(formData.get("monthly_cost") || 0),
			cutoverDate: formData.get("cutover_date") ? new Date(String(formData.get("cutover_date"))) : null,
			notes: String(formData.get("notes") || "") || null,
			clientVisible: formData.get("client_visible") !== null,
		})
		.where(eq(tools.id, String(formData.get("id"))));
	await revalidate(getCompanyValueQuery.key);
	throw redirect(String(formData.get("_referer") || "/admin/companies"));
}, "updateTool");

export const deleteToolAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.delete(tools).where(eq(tools.id, String(formData.get("id"))));
	await revalidate(getCompanyValueQuery.key);
	return { success: "Tool removed." };
}, "deleteTool");

/** Gross saved, billable fees, and net ROI for one company (admin-only view). */
export const getCompanyValueQuery = query(async (companyId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("company", companyId);
	if (!rid) return { grossSaved: 0, fees: 0, net: 0 };
	const [toolRows, billed] = await Promise.all([
		db.select().from(tools).where(eq(tools.companyId, rid)),
		db
			.select({ hours: timeEntries.hours, billable: timeEntries.billable, hourlyRate: projects.hourlyRate })
			.from(timeEntries)
			.innerJoin(projects, eq(projects.id, timeEntries.projectId))
				.where(eq(projects.companyId, rid)),
	]);
	const grossSaved = grossSavedForCompany(
		toolRows.map((t) => ({ name: t.name, monthlyCost: t.monthlyCost, cutoverDate: t.cutoverDate })),
	);
	const fees = billedAmount(billed);
	return { grossSaved, fees, net: grossSaved - fees };
}, "admin-company-value");

// ── Deliverables ──────────────────────────────────────────────────

// ── Deliverables ──────────────────────────────────────────────────

export const getDeliverablesQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	const delvs = await db
		.select()
		.from(deliverables)
		.where(eq(deliverables.projectId, rid))
		.orderBy(deliverables.sortOrder);

	if (delvs.length === 0) return [];

	const allUpdates = await db
		.select()
		.from(deliverableUpdates)
		.where(
			inArray(
				deliverableUpdates.deliverableId,
				delvs.map((d) => d.id),
			),
		);

	const updatesByDeliverable = new Map<
		string,
		typeof deliverableUpdates.$inferSelect[]
	>();
	for (const u of allUpdates) {
		const arr = updatesByDeliverable.get(u.deliverableId) ?? [];
		arr.push(u);
		updatesByDeliverable.set(u.deliverableId, arr);
	}


	const allPrLinks = await db
		.select({
			fromId: entityLinks.fromId,
			repo: pullRequests.repo,
			number: pullRequests.number,
			title: pullRequests.title,
			state: pullRequests.state,
			merged: pullRequests.merged,
			url: pullRequests.url,
		})
		.from(entityLinks)
		.innerJoin(pullRequests, sql`${entityLinks.toId} = ${pullRequests.id}::text`)
		.where(
			and(
				eq(entityLinks.fromKind, "deliverable"),
				eq(entityLinks.toKind, "pull_request"),
				eq(entityLinks.linkType, "pr"),
				inArray(entityLinks.fromId, delvs.map((d) => d.id)),
			),
		);
	const prsByDeliverable = new Map<string, typeof allPrLinks>();
	for (const l of allPrLinks) {
		const arr = prsByDeliverable.get(l.fromId) ?? [];
		arr.push(l);
		prsByDeliverable.set(l.fromId, arr);
	}

	return delvs.map((d) => ({
		...d,
		updates: updatesByDeliverable.get(d.id) ?? [],
		prs: prsByDeliverable.get(d.id) ?? [],
	}));
}, "admin-deliverables");

export const createDeliverableAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const projectId = String(formData.get("project_id"));
	const [last] = await db
		.select({ sortOrder: deliverables.sortOrder })
		.from(deliverables)
		.where(eq(deliverables.projectId, projectId))
		.orderBy(desc(deliverables.sortOrder))
		.limit(1);
	const nextOrder = (last?.sortOrder ?? -1) + 1;
	await db.insert(deliverables).values({
		projectId,
		title: String(formData.get("title")),
		description: String(formData.get("description") || ""),
		sortOrder: nextOrder,
	});
	await revalidate(getDeliverablesQuery.key);
	return { success: "Deliverable created." };
}, "createDeliverable");

export const updateDeliverableStatusAction = formAction(
	async (formData: FormData) => {
		"use server";
		await requireAdmin();
		const id = String(formData.get("id"));
		const status = String(formData.get("status")) as DeliverableStatus;
		await db
			.update(deliverables)
			.set({ status, updatedAt: new Date() })
			.where(eq(deliverables.id, id));
		const ref = formData.get("_referer");
		throw redirect(ref ? String(ref) : "/admin/projects");
	},
	"updateDeliverableStatus",
);

export const addDeliverableUpdateAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const deliverableId = String(formData.get("deliverable_id"));
	const body = String(formData.get("body"));
	if (!body.trim()) return { error: "Update cannot be empty" };
	await db.insert(deliverableUpdates).values({ deliverableId, body });
	await db
		.update(deliverables)
		.set({ updatedAt: new Date() })
		.where(eq(deliverables.id, deliverableId));
	const ref = formData.get("_referer");
	throw redirect(ref ? String(ref) : "/admin/projects");
}, "addDeliverableUpdate");

export const deleteDeliverableAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	try {
		await db.delete(deliverables).where(eq(deliverables.id, id));
		return { success: "Deliverable deleted." };
	} catch (e) {
		return { error: e instanceof Error ? e.message : "Failed to delete deliverable." };
	}
}, "deleteDeliverable");

// ── Issues (internal tracker) ─────────────────────────────────────

// All issues across projects with comment + PR counts for the board list.
// Rows feed the sync pool; field edits ride transact({kind:"issue"}).
export const getIssuesQuery = query(async () => {
	"use server";
	await requireAdmin();
	const parentIssue = alias(issues, "parent_issue");
	const rows = await db
		.select({ ...getTableColumns(issues), projectName: projects.name, parentNumber: parentIssue.number })
		.from(issues)
		.leftJoin(projects, eq(projects.id, issues.projectId))
		.leftJoin(parentIssue, eq(parentIssue.id, issues.parentIssueId))
		.orderBy(desc(issues.updatedAt));
	if (rows.length === 0) return [];
	const issueSidMap = await shortIdsFor("issue", rows.map((r) => r.id));
	const commentCounts = await db
		.select({ issueId: issueComments.issueId, n: sql<number>`count(*)`.mapWith(Number) })
		.from(issueComments)
		.where(inArray(issueComments.issueId, rows.map((r) => r.id)))
		.groupBy(issueComments.issueId);
	const prCounts = await db
		.select({ issueId: entityLinks.fromId, n: sql<number>`count(*)`.mapWith(Number) })
		.from(entityLinks)
		.where(
			and(
				eq(entityLinks.fromKind, "issue"),
				eq(entityLinks.toKind, "pull_request"),
				eq(entityLinks.linkType, "pr"),
				inArray(entityLinks.fromId, rows.map((r) => r.id)),
			),
		)
		.groupBy(entityLinks.fromId);
	const comments = new Map(commentCounts.map((c) => [c.issueId, c.n]));
	const prs = new Map(prCounts.map((p) => [p.issueId, p.n]));
	return rows.map((r) => ({ ...r, shortId: issueSidMap.get(r.id) ?? r.id, commentCount: comments.get(r.id) ?? 0, prCount: prs.get(r.id) ?? 0 }));
}, "admin-issues");

// One issue with its comment thread and linked PRs (detail page).
export const getIssueQuery = query(async (issueId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("issue", issueId);
	if (!rid) return null;
	const parentIssue = alias(issues, "parent_issue");
	const [issue] = await db
		.select({ ...getTableColumns(issues), projectName: projects.name, parentId: parentIssue.id, parentNumber: parentIssue.number, parentTitle: parentIssue.title })
		.from(issues)
		.leftJoin(projects, eq(projects.id, issues.projectId))
		.leftJoin(parentIssue, eq(parentIssue.id, issues.parentIssueId))
		.where(eq(issues.id, rid))
		.limit(1);
	if (!issue) return null;
	const [comments, prs, events, children] = await Promise.all([
		db.select().from(issueComments).where(eq(issueComments.issueId, rid)).orderBy(asc(issueComments.createdAt)),
		db
			.select({
				repo: pullRequests.repo,
				number: pullRequests.number,
				title: pullRequests.title,
				state: pullRequests.state,
				merged: pullRequests.merged,
				url: pullRequests.url,
			})
			.from(entityLinks)
				.innerJoin(pullRequests, sql`${entityLinks.toId} = ${pullRequests.id}::text`)
			.where(
				and(
					eq(entityLinks.fromKind, "issue"),
					eq(entityLinks.toKind, "pull_request"),
					eq(entityLinks.linkType, "pr"),
					eq(entityLinks.fromId, rid),
				),
			),
		db.select().from(issueEvents).where(eq(issueEvents.issueId, rid)).orderBy(asc(issueEvents.createdAt)),
		// sub-issues (ISS-187) — the parent's rollup rides the same query
		db
			.select({ id: issues.id, number: issues.number, title: issues.title, status: issues.status, priority: issues.priority })
			.from(issues)
			.where(eq(issues.parentIssueId, rid))
			.orderBy(asc(issues.number)),
	]);
	const issueSidMap = await shortIdsFor("issue", [issue.id, ...children.map((c) => c.id), ...(issue.parentId ? [issue.parentId] : [])]);
	return {
		...issue,
		shortId: issueSidMap.get(issue.id) ?? issue.id,
		parent: issue.parentId ? { id: issue.parentId, number: issue.parentNumber, title: issue.parentTitle, shortId: issueSidMap.get(issue.parentId) ?? issue.parentId } : null,
		comments,
		prs,
		events,
		children: children.map((c) => ({ ...c, shortId: issueSidMap.get(c.id) ?? c.id })),
	};
}, "admin-issue");

// Attach-existing candidates for the sub-issue picker (ISS-187): standalone
// issues only (depth 1), excluding the one being viewed.
export const getSubIssueCandidatesQuery = query(async (excludeId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("issue", excludeId);
	if (!rid) return [];
	return db
		.select({ id: issues.id, number: issues.number, title: issues.title, status: issues.status })
		.from(issues)
		.where(and(
			isNull(issues.parentIssueId),
			ne(issues.id, rid),
			// depth-1 both halves: an issue that already has children can't become
			// a sub-issue either (its children would nest at depth 2)
			sql`not exists (select 1 from issues sub where sub.parent_issue_id = ${issues.id})`,
		))
		.orderBy(desc(issues.number))
		.limit(200);
}, "sub-issue-candidates");

export const createIssueAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const title = String(formData.get("title") || "").trim();
	if (!title) return { error: "Title is required" };
	const projectId = String(formData.get("project_id") || "");
	// sub-issues (ISS-187): validate the parent BEFORE insert — depth-1 rule
	// lives in validateParentLink (parent exists, isn't itself a sub-issue)
	const parentIssueId = String(formData.get("parent_issue_id") || "");
	let parentRid: string | null = null;
	if (parentIssueId) {
		// uuid or short id before the db sees it — a malformed value would otherwise
		// surface as an unhandled Postgres error (500) instead of a validation message
		parentRid = await resolveId("issue", parentIssueId);
		if (!parentRid) return { error: "parent_issue_id must be a valid issue id" };
		const error = await validateParentLink(crypto.randomUUID(), parentRid);
		if (error) return { error };
	}
	const projectRid = projectId ? await resolveId("project", projectId) : null;
	if (projectId && !projectRid) return { error: "project_id must be a valid project id" };
	const status = String(formData.get("status") || "backlog") as IssueStatus;
	const user = await getCurrentUser();
	const [row] = await db
		.insert(issues)
		.values({
			title,
			description: String(formData.get("description") || ""),
			status,
			priority: Number(formData.get("priority") ?? 0) || 0,
			assignee: String(formData.get("assignee") || "") || null,
			...(projectRid ? { projectId: projectRid } : {}),
			...(parentRid ? { parentIssueId: parentRid } : {}),
			createdBy: user?.email ?? null,
		})
		.returning({ id: issues.id });
	await logIssueEvents([{ issueId: row.id, type: "created" }]);
	await revalidate(getIssuesQuery.key);
	return { success: "Issue created." };
}, "createIssue");

// Inline "＋ New project…" from the New Issue dialog: bare-minimum hourly
// active project (full editing lives on /admin/projects). Returns the id so
// createIssueAction can claim it in the same submit.
export const createProjectForIssueAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const name = String(formData.get("new_project_name") || "").trim();
	const companyId = String(formData.get("new_project_company") || "");
	if (!name) return { error: "Project name is required." };
	if (!companyId) return { error: "Company is required." };
	const [row] = await db.insert(projects).values({ name, companyId }).returning({ id: projects.id });
	await revalidate(getProjectsForSelectQuery.key);
	return { projectId: row.id };
}, "createProjectForIssue");

export const createIssueCommentAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const issueId = String(formData.get("issue_id"));
	const rid = await resolveId("issue", issueId);
	if (!rid) return { error: "Issue not found." };
	const body = String(formData.get("body") || "").trim();
	if (!body) return { error: "Comment cannot be empty" };
	await db.insert(issueComments).values({ issueId: rid, author: "collin", body });
	await db.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, rid));
	await revalidate(getIssueQuery.key);
	await revalidate(getIssuesQuery.key);
	const ref = formData.get("_referer");
	throw redirect(ref ? String(ref) : `/admin/issues/${issueId}`);
}, "createIssueComment");

export const deleteIssueAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const rid = await resolveId("issue", id);
	if (!rid) return { error: "Issue not found." };
	try {
		await db.delete(issues).where(eq(issues.id, rid));
		await revalidate(getIssuesQuery.key);
		return { success: "Issue deleted." };
	} catch (e) {
		return { error: e instanceof Error ? e.message : "Failed to delete issue." };
	}
}, "deleteIssue");

// ── Users (issue-assignee vocabulary) ─────────────────────────────

export const getUsersQuery = query(async () => {
	"use server";
	await requireAdmin();
	return db.select().from(users).orderBy(asc(users.name));
}, "admin-users");

export const createUserAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const name = String(formData.get("name") || "").trim();
	if (!name) return { error: "Name is required" };
	const kind = String(formData.get("kind") || "human") === "agent" ? "agent" : "human";
	try {
		await db.insert(users).values({ name, kind });
	} catch {
		return { error: `A user named "${name}" already exists.` };
	}
	await revalidate(getUsersQuery.key);
	return { success: `User ${name} added.` };
}, "createUser");

export const toggleUserActiveAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const [row] = await db.select({ active: users.active }).from(users).where(eq(users.id, id)).limit(1);
	if (!row) return { error: "User not found" };
	await db.update(users).set({ active: !row.active }).where(eq(users.id, id));
	await revalidate(getUsersQuery.key);
	return { success: row.active ? "User deactivated." : "User reactivated." };
}, "toggleUserActive");

// ── Meeting drafts (Anarlog publisher) ─────────────────────────────

export interface TranscriptBlock {
	speaker: string;
	start_ms: number;
	end_ms: number;
	text: string;
}

function parseBlocks(raw: string): TranscriptBlock[] {
	const arr: unknown = JSON.parse(raw);
	if (!Array.isArray(arr)) throw new Error("blocks must be a JSON array");
	return arr.map((b: any) => ({
		speaker: String(b.speaker ?? "Speaker"),
		start_ms: Number(b.start_ms) || 0,
		end_ms: Number(b.end_ms) || 0,
		text: String(b.text ?? "").trim(),
	}));
}

export function renderTranscript(blocks: TranscriptBlock[]): string {
	return blocks
		.filter((b) => b.text)
		.map((b) => `${b.speaker}: ${b.text}`)
		.join("\n\n");
}

export const getMeetingDraftsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			id: documents.id,
			title: documents.title,
			description: documents.description,
			createdAt: documents.createdAt,
			hasAudio: documents.audioPath,
			projectId: documents.projectId,
		})
		.from(documents)
		.where(eq(documents.visibility, "draft"))
		.orderBy(desc(documents.createdAt));
	const sidMap = await shortIdsFor("meeting", rows.map((r) => r.id));
	return rows.map((r) => ({ ...r, shortId: sidMap.get(r.id) ?? r.id }));
}, "admin-meeting-drafts");

export const getMeetingDraftQuery = query(async (id: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("meeting", id);
	if (!rid) return null;
	const [doc] = await db.select().from(documents).where(eq(documents.id, rid)).limit(1);
	return doc ?? null;
}, "admin-meeting-draft");

/** Persist in-editor changes (title, block text) without publishing. */
export const saveMeetingDraftAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const rid = await resolveId("meeting", id);
	if (!rid) return { error: "Draft not found." };
	const title = String(formData.get("title") || "Untitled Transcript");
	const blocks = parseBlocks(String(formData.get("blocks_json")));
	await db
		.update(documents)
		.set({ title, transcriptJson: JSON.stringify(blocks) })
		.where(eq(documents.id, rid));
	return { success: "Draft saved." };
}, "saveMeetingDraft");

/** Pad kept ranges ±300ms and merge overlaps/tiny gaps so cuts don't clip words. */
function mergeKeptRanges(blocks: TranscriptBlock[]): Array<[number, number]> {
	const PAD = 300;
	const sorted = blocks
		.filter((b) => b.end_ms > b.start_ms)
		.sort((a, b) => a.start_ms - b.start_ms)
		.map((b) => [Math.max(0, b.start_ms - PAD), b.end_ms + PAD] as [number, number]);
	const merged: Array<[number, number]> = [];
	for (const r of sorted) {
		const last = merged[merged.length - 1];
		if (last && r[0] <= last[1] + 500) {
			last[1] = Math.max(last[1], r[1]);
		} else {
			merged.push([...r] as [number, number]);
		}
	}
	return merged;
}

/** Publish a meeting draft: cut audio to the kept ranges, rewrite content,
 *  assign the project, flip visibility to client. */
export const publishMeetingAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const rid = await resolveId("meeting", id);
	if (!rid) return { error: "Draft not found." };
	const projectId = String(formData.get("project_id") || "");
	const projectRid = await resolveId("project", projectId);
	if (!projectRid) return { error: "Pick a project before publishing." };
	const blocks = parseBlocks(String(formData.get("blocks_json")));
	if (blocks.length === 0) return { error: "Nothing left to publish — all blocks cut." };

	const [doc] = await db.select().from(documents).where(eq(documents.id, rid)).limit(1);
	if (!doc) return { error: "Draft not found." };

	const svc = supabaseService();
	let audioPath = doc.audioPath;
	let audioFileName = doc.audioFileName;

	// Audio must (a) reflect the cuts and (b) live under `${projectRid}/` —
	// /api/download authorizes client access by path prefix.
	const needsRelocate = !!doc.audioPath && !doc.audioPath.startsWith(`${projectRid}/`);
	const needsSplice = !!doc.audioPath;
	if (doc.audioPath && (needsRelocate || needsSplice)) {
		const { data: blob, error: dlErr } = await svc.storage
			.from("portal-docs")
			.download(doc.audioPath);
		if (dlErr || !blob) {
			return { error: `Could not fetch audio: ${dlErr?.message ?? "empty"}` };
		}

		let bytes: Uint8Array = new Uint8Array(await blob.arrayBuffer());
		if (needsSplice) {
			const ranges = mergeKeptRanges(blocks);
			const spliced = await spliceAudio(bytes, ranges);
			if (spliced.error) return spliced;
			bytes = spliced.bytes!;
		}

		// splice output is always mp3 — force the extension to match, whatever
		// the draft was uploaded as (m4a re-encoded by the upload route, etc.)
		const base = (audioFileName || "audio").replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9._-]/g, "_");
		const newPath = `${projectRid}/${Date.now()}-${base}.mp3`;
		const { error: upErr } = await svc.storage.from("portal-docs").upload(newPath, bytes, {
			contentType: "audio/mpeg",
		});
		if (upErr) return { error: `Audio re-upload failed: ${upErr.message}` };
		// Remove the original draft upload (old project-scoped paths stay if same project)
		if (doc.audioPath !== newPath) {
			await svc.storage.from("portal-docs").remove([doc.audioPath]);
		}
		audioPath = newPath;
	}

	await db
		.update(documents)
		.set({
			projectId: projectRid,
			content: renderTranscript(blocks),
			transcriptJson: JSON.stringify(blocks),
			audioPath,
			audioFileName,
			visibility: "client",
		})
		.where(eq(documents.id, rid));
	return { success: "Published." };
}, "publishMeeting");

/** ffmpeg keep-list splice: atrim each range, concat. Returns re-encoded mp3. */
async function spliceAudio(
	input: Uint8Array,
	ranges: Array<[number, number]>,
): Promise<{ bytes?: Uint8Array; error?: string }> {
	const dir = `${process.env.TMPDIR ?? "/tmp"}/mc-splice-${Date.now()}-${crypto.randomUUID()}`;
	const inPath = `${dir}/in.audio`;
	const outPath = `${dir}/out.mp3`;
	await Bun.write(inPath, input);
	const run = async (cmd: string[]) => {
		const proc = Bun.spawn({ cmd, stdout: "ignore", stderr: "pipe", timeout: 300_000, maxBuffer: 10 * 1024 * 1024 });
		const code = await proc.exited;
		return { ok: code === 0, stderr: code === 0 ? "" : await new Response(proc.stderr).text() };
	};

	// Supabase Free caps every object at 50MB — size the bitrate from the
	// output duration so any meeting length fits (same math as the upload
	// route's reencodeAudio; 96k ceiling, 16k floor).
	const durationSec = ranges.reduce((sum, [s, e]) => sum + (e - s) / 1000, 0);
	const TARGET_BYTES = 45 * 1024 * 1024;
	const kbps = Math.min(96, Math.max(16, Math.floor((TARGET_BYTES * 8) / durationSec / 1000)));

	const parts = ranges.map(
		([s, e], i) =>
			`[0:a]atrim=start=${(s / 1000).toFixed(3)}:end=${(e / 1000).toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`,
	);
	const filter =
		parts.join(";") + `;${ranges.map((_, i) => `[a${i}]`).join("")}concat=n=${ranges.length}:v=0:a=1[out]`;
	const res = await run([
		"ffmpeg", "-hide_banner", "-loglevel", "error",
		"-i", inPath,
		"-filter_complex", filter,
		"-map", "[out]",
		"-b:a", `${kbps}k`,
		outPath,
	]);
	if (!res.ok) {
		return { error: `ffmpeg failed (is it installed?): ${res.stderr.slice(0, 300)}` };
	}
	const out = await Bun.file(outPath).bytes();
	await Bun.$`rm -rf ${dir}`.nothrow().quiet();
	return { bytes: out };
}

// ── Admin API keys (memberless — server-to-server, e.g. meeting publisher) ──

export const getAdminApiKeysQuery = query(async () => {
	"use server";
	await requireAdmin();
	return db
		.select({
			id: apiKeys.id,
			label: apiKeys.label,
			keyPrefix: apiKeys.keyPrefix,
			lastUsedAt: apiKeys.lastUsedAt,
			revokedAt: apiKeys.revokedAt,
			createdAt: apiKeys.createdAt,
		})
		.from(apiKeys)
		.where(isNull(apiKeys.memberId))
		.orderBy(desc(apiKeys.createdAt));
}, "admin-api-keys");

export const createAdminApiKeyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const label = String(formData.get("label") || "Default");
	const rawKey = generateApiKey();
	try {
		await db.insert(apiKeys).values({
			memberId: null,
			label,
			keyHash: hashKey(rawKey),
			keyPrefix: keyPrefix(rawKey),
		});
	} catch (err) {
		return { error: err instanceof Error ? err.message : "Failed to create API key." };
	}
	await revalidate(getAdminApiKeysQuery.key);
	return { key: rawKey }; // shown once — only the hash is stored
}, "createAdminApiKey");

export const revokeAdminApiKeyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	try {
		await db
			.update(apiKeys)
			.set({ revokedAt: new Date() })
			.where(and(eq(apiKeys.id, id), isNull(apiKeys.memberId)));
		return { success: "Key revoked." };
	} catch (e) {
		return { error: e instanceof Error ? e.message : "Failed to revoke key." };
	}
}, "revokeAdminApiKey");

// ── Outreach pipeline ───────────────────────────────────────────

export type ProspectEmailStatus = {
	lastSentAt: Date | null;
	repliedAt: Date | null;
	replySnippet: string | null;
};

/** Email status for one prospect address, read straight from the synced
 *  corpus: last outbound to that address + the newest inbound from it AFTER
 *  that send (a random old email from the same address is not a reply).
 *  ponytail: ILIKE + per-prospect queries — a handful of prospects over a
 *  one-mailbox corpus; index if the pipeline ever grows past that. */
async function prospectEmailStatus(email: string): Promise<ProspectEmailStatus> {
	const [lastSent] = await db
		.select({ date: emailMessages.date })
		.from(emailMessages)
		.where(and(eq(emailMessages.isSent, true), ilike(emailMessages.toEmails, `%${email}%`)))
		.orderBy(desc(emailMessages.date))
		.limit(1);
	const replyCond = lastSent
		? and(eq(emailMessages.isSent, false), eq(emailMessages.fromEmail, email), gt(emailMessages.date, lastSent.date))
		: and(eq(emailMessages.isSent, false), eq(emailMessages.fromEmail, email));
	const [reply] = await db
		.select({ date: emailMessages.date, bodyText: emailMessages.bodyText })
		.from(emailMessages)
		.where(replyCond)
		.orderBy(desc(emailMessages.date))
		.limit(1);
	return {
		lastSentAt: lastSent?.date ?? null,
		repliedAt: reply?.date ?? null,
		replySnippet: reply?.bodyText?.slice(0, 120) ?? null,
	};
}

// Both lists in one pass: filtering by `now()` on the server keeps the
// due-now list identical between SSR and hydration. Each prospect also gets
// its email status; a detected reply auto-advances a `sent` card to `replied`
// (idempotent — the stage flip stops it re-firing).
export const getOutreachQuery = query(async () => {
	"use server";
	await requireAdmin();
	// poke Gmail sync so the board is self-refreshing: reply detection reads
	// synced rows, and fresh rows land on the next board load (sync is
	// fire-and-forget — never block the board on Gmail round-trips)
	await triggerSyncIfStale().catch(() => {});
	await ensureDefaultSequenceTemplate();
	const rows = await db
		.select()
		.from(outreachProspects)
		.orderBy(desc(outreachProspects.createdAt));
	// latest video per prospect (videos own the link now — one pass, newest wins)
	const videoRows = await db.select().from(videos).orderBy(desc(videos.createdAt));
	const videoByProspect = new Map<string, Video>();
	for (const v of videoRows) if (v.prospectId && !videoByProspect.has(v.prospectId)) videoByProspect.set(v.prospectId, v);
	const all = [] as (typeof rows[number] & { emailStatus: ProspectEmailStatus | null; video: Video | null })[];
	for (const p of rows) {
		const status = p.email ? await prospectEmailStatus(p.email) : null;
		if (status?.repliedAt && ["proposed", "sent", "watching"].includes(p.stage)) {
			await db.update(outreachProspects).set({ stage: "replied" }).where(eq(outreachProspects.id, p.id));
			p.stage = "replied";
		}
		all.push({ ...p, emailStatus: status, video: p.id ? (videoByProspect.get(p.id) ?? null) : null });
	}
	// due list is computed client-side from pooled rows (local-day boundary),
	// so the query only ships the corpus
	const campaignList = await db
		.select({ id: campaigns.id, name: campaigns.name })
		.from(campaigns)
		.orderBy(asc(campaigns.name));
	// sequence templates for apply/advance UIs (read-only here — seeded, rarely edited)
	const templates = await db
		.select({ id: sequenceTemplates.id, name: sequenceTemplates.name, steps: sequenceTemplates.steps })
		.from(sequenceTemplates)
		.orderBy(asc(sequenceTemplates.name));
	return { all, campaigns: campaignList, templates };
}, "admin-outreach");

export const createOutreachAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const company = String(formData.get("company") || "").trim();
	if (!company) return { error: "Company is required." };
	const rawNext = String(formData.get("next_action_at") || "");
	const [created] = await db
		.insert(outreachProspects)
		.values({
			company,
			contactName: String(formData.get("contact_name") || "").trim() || null,
			email: String(formData.get("email") || "").trim() || null,
			brainUrl: String(formData.get("brain_url") || "").trim() || null,
			brainActivityKey: String(formData.get("brain_activity_key") || "").trim() || null,
			stage: String(formData.get("stage") || "proposed") as OutreachStage,
			// Client converts datetime-local to ISO+Z in the browser's tz before
			// submitting, so this parses to the intended instant regardless of
			// the server's TZ (prod runs UTC).
			nextActionAt: rawNext ? new Date(rawNext) : new Date(Date.now() + 5 * 86_400_000),
		})
		.returning({ id: outreachProspects.id });
	// optional video at creation — lands on the videos table
	const videoUrl = String(formData.get("video_url") || "").trim();
	if (videoUrl) {
		await setProspectVideo(created.id, {
			url: videoUrl,
			description: String(formData.get("video_description") || "").trim() || null,
		});
	}
	await revalidate(getOutreachQuery.key);
	await revalidate(getVideosQuery.key);
	return { success: `${company} added.` };
}, "createOutreach");

// next-action interval implied by each stage ADVANCE (plan: invite→+3d,
// follow-up→+4d, reply→+1d). Manual date edits always win — presets only
// apply when the advance button sends preset_next=1.
export const STAGE_NEXT_DAYS: Partial<Record<OutreachStage, number>> = {
	sent: 3,
	watching: 4,
	replied: 1,
	meeting: 1,
};

export const setOutreachStageAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const stage = String(formData.get("stage")) as OutreachStage;
	if (!OUTREACH_STAGES.includes(stage)) return { error: "Unknown stage." };
	const presetNext = String(formData.get("preset_next") || "") === "1";
	const days = STAGE_NEXT_DAYS[stage];
	await db
		.update(outreachProspects)
		.set({
			stage,
			...(presetNext && days
				? { nextActionAt: new Date(Date.now() + days * 86_400_000) }
				: {}),
		})
		.where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	return { success: `Stage → ${stage}.` };
}, "setOutreachStage");

// ICP qualification — researched by Collin (or the sourcing automation), never
// asked of the lead. icpApproved=yes is the gate that lets the connect
// automation send an invite.
export const setOutreachIcpAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const one = (k: string, allowed: string[]) => {
		const v = String(formData.get(k) || "");
		return allowed.includes(v) ? v : undefined;
	};
	await db
		.update(outreachProspects)
		.set({
			...(one("region", ["unknown", "Midwest", "other"]) ? { region: one("region", ["unknown", "Midwest", "other"]) } : {}),
			...(one("revenue_band", ["unknown", "low", "mid", "high"]) ? { revenueBand: one("revenue_band", ["unknown", "low", "mid", "high"]) } : {}),
			...(one("tech_team", ["unknown", "none", "small", "large"]) ? { techTeam: one("tech_team", ["unknown", "none", "small", "large"]) } : {}),
			...(one("ai_interest", ["unknown", "none", "some", "high"]) ? { aiInterest: one("ai_interest", ["unknown", "none", "some", "high"]) } : {}),
			...(formData.has("icp_approved")
				? { icpApproved: String(formData.get("icp_approved")) === "1" }
				: {}),
		})
		.where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	return { success: "ICP fields saved." };
}, "setOutreachIcp");

// ── Sequence templates (multi-touch cadences) ─────────────────────

/** Lazily seed the default cadence (ensureIcpFunnel pattern): the schema
 *  migration ships no rows, so first admin load inserts the template.
 *  Idempotent — a no-op once the row exists (collin can edit it freely after).
 *  ponytail: NOT exported — Solid Start compiles exported functions of
 *  route-imported modules into the client bundle, and this touches ~/db
 *  ("import bun" unresolvable in the client build; ssr-probe/docker CI). */
async function ensureDefaultSequenceTemplate() {
	const [row] = await db
		.select({ id: sequenceTemplates.id })
		.from(sequenceTemplates)
		.where(eq(sequenceTemplates.name, DEFAULT_TEMPLATE_NAME))
		.limit(1);
	if (row) return;
	await db
		.insert(sequenceTemplates)
		.values({
			name: DEFAULT_TEMPLATE_NAME,
			description: DEFAULT_TEMPLATE_DESCRIPTION,
			steps: DEFAULT_TEMPLATE_STEPS,
		})
		.onConflictDoNothing({ target: sequenceTemplates.name });
}

export const getSequenceTemplatesQuery = query(async () => {
	"use server";
	await requireAdmin();
	await ensureDefaultSequenceTemplate();
	return db.select().from(sequenceTemplates).orderBy(asc(sequenceTemplates.name));
}, "admin-sequences");

// Sidebar badge: prospects whose next action is due now (excludes terminal stages).
export const getDueOutreachCountQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({ id: outreachProspects.id })
		.from(outreachProspects)
		.where(
			and(
				isNotNull(outreachProspects.nextActionAt),
				lte(outreachProspects.nextActionAt, new Date()),
				notInArray(outreachProspects.stage, ["won", "shutdown"]),
			),
		);
	return rows.length;
}, "due-outreach-count");

// Brain URL + activity key for an existing prospect (formerly a Fly env secret).
export const setOutreachBrainAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	await db
		.update(outreachProspects)
		.set({
			brainUrl: String(formData.get("brain_url") || "").trim() || null,
			brainActivityKey: String(formData.get("brain_activity_key") || "").trim() || null,
		})
		.where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	return { success: "Brain settings saved." };
}, "setOutreachBrain");

// Videos list for /admin/videos — the videos table joined to its prospect.
export const getVideosQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			video: videos,
			company: outreachProspects.company,
			stage: outreachProspects.stage,
		})
		.from(videos)
		.leftJoin(outreachProspects, eq(videos.prospectId, outreachProspects.id))
		.orderBy(desc(videos.createdAt));
	const sidMap = await shortIdsFor("video", rows.map((r) => r.video.id));
	return rows.map((r) => ({ ...r, video: { ...r.video, shortId: sidMap.get(r.video.id) ?? r.video.id } }));
}, "admin-videos");

// Video link + description for a prospect, on the videos table. Empty
// video_url removes the video ("empty clears, absent leaves unchanged" via
// has(): card + videos-page forms always submit both fields).
export const setOutreachVideoAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	if (!id) return { error: "id is required" };
	await setProspectVideo(id, {
		url: String(formData.get("video_url") || "").trim(),
		description: formData.has("video_description")
			? String(formData.get("video_description") || "").trim() || null
			: undefined,
	});
	await revalidate(getOutreachQuery.key);
	await revalidate(getVideosQuery.key);
	return { success: "Video saved." };
}, "setOutreachVideo");

export const setOutreachContactAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	if (!id) return { error: "id is required" };
	await db
		.update(outreachProspects)
		.set({
			contactName: String(formData.get("contact_name") || "").trim() || null,
			email: String(formData.get("email") || "").trim() || null,
		})
		.where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	await revalidate(getProspectEmailCardQuery.key);
	return { success: "Contact saved." };
}, "setOutreachContact");

export const setOutreachNextActionAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const raw = String(formData.get("next_action_at") || "");
	await db
		.update(outreachProspects)
		.set({
			nextActionAt: raw ? new Date(raw) : null,
			nextActionNote: String(formData.get("next_action_note") || "").trim() || null,
		})
		.where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	return { success: "Next action saved." };
}, "setOutreachNextAction");

// ── Outreach campaigns (sequences; the board tracks people, these track sends) ──

export const getCampaignsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db.select().from(campaigns).orderBy(desc(campaigns.createdAt));
	const cos = await db
		.select()
		.from(campaignCompanies)
		.orderBy(asc(campaignCompanies.sequenceStep), asc(campaignCompanies.companyName));
	// board linkage: which prospects came from each campaign (matched by FK)
	const linked = await db
		.select({
			id: outreachProspects.id,
			company: outreachProspects.company,
			stage: outreachProspects.stage,
			campaignId: outreachProspects.campaignId,
		})
		.from(outreachProspects);
	// Gmail-grounded send/reply state per company — same computation as the
	// campaign_stats MCP tool and the brain's campaign facts
	const stats = await campaignStats();
	const statsByCompany = new Map(stats.flatMap((s) => s.companies.map((c) => [c.id, c] as const)));
	return rows.map((c) => ({
		...c,
		companies: cos
			.filter((x) => x.campaignId === c.id)
			.map((x) => ({ ...x, sendStats: statsByCompany.get(x.id) ?? null })),
		prospects: linked.filter((p) => p.campaignId === c.id),
	}));
}, "admin-campaigns");

export type CampaignTemplatesResult = { success: string } | { error: string };

/** Admin campaigns editor write path: structural checks only (positive
 *  step, subject+body on non-blank touches, blank block = removed touch).
 *  Voice lint here is advisory client-side — saves always persist and the
 *  live LintedTextarea panel shows violations while editing. The MCP
 *  set_campaign_templates tool keeps its hard lint gate; agents write
 *  through a different path. */
export const setCampaignTemplatesAction = formAction(async (formData: FormData): Promise<CampaignTemplatesResult> => {
	"use server";
	await requireAdmin();
	const campaignId = String(formData.get("campaign_id") || "");
	if (!campaignId) return { error: "Campaign id is required." };
	const count = Number(formData.get("touch_count") || 0);
	const touches: CampaignTouch[] = [];
	for (let i = 0; i < count; i++) {
		const step = Number(formData.get(`touch_${i}_step`) || 0);
		const subject = String(formData.get(`touch_${i}_subject`) || "").trim();
		const body = String(formData.get(`touch_${i}_body`) || "");
		if (!subject && !body.trim()) continue; // blank block = removed touch
		if (!Number.isInteger(step) || step < 1) return { error: `Touch ${i + 1}: step must be a positive whole number.` };
		if (!subject || !body.trim()) return { error: `Touch ${step}: subject and body are required.` };
		touches.push({ step, subject, body });
	}
	await db.update(campaigns).set({ templates: touches }).where(eq(campaigns.id, campaignId));
	await revalidate(getCampaignsQuery.key);
	return { success: `Templates saved — ${touches.length} touch${touches.length === 1 ? "" : "es"}.` };
}, "setCampaignTemplates");

export const createCampaignAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const name = String(formData.get("name") || "").trim();
	if (!name) return { error: "Campaign name is required." };
	const description = String(formData.get("description") || "").trim() || null;
	await db.insert(campaigns).values({ name, description });
	await revalidate(getCampaignsQuery.key);
	return { success: `Campaign "${name}" created.` };
}, "createCampaign");

export const updateCampaignAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id") || "");
	if (!id) return { error: "Campaign id is required." };
	const name = String(formData.get("name") || "").trim();
	if (!name) return { error: "Campaign name is required." };
	const description = String(formData.get("description") || "").trim() || null;
	await db.update(campaigns).set({ name, description }).where(eq(campaigns.id, id));
	await revalidate(getCampaignsQuery.key);
	return { success: "Saved." };
}, "updateCampaign");

export const deleteCampaignAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	await db.delete(campaigns).where(eq(campaigns.id, id));
	await revalidate(getCampaignsQuery.key);
	await revalidate(getOutreachQuery.key);
	return { success: "Campaign deleted. Prospects keep their board stages." };
}, "deleteCampaign");

export const addCampaignCompanyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const campaignId = String(formData.get("campaign_id"));
	const companyName = String(formData.get("company_name") || "").trim();
	if (!companyName) return { error: "Company name is required." };
	const rawSend = String(formData.get("next_send_at") || "");
	try {
		await db.insert(campaignCompanies).values({
			campaignId,
			companyName,
			contactEmail: String(formData.get("contact_email") || "").trim() || null,
			nextSendAt: rawSend ? new Date(rawSend) : null,
			nextEmailNote: String(formData.get("next_email_note") || "").trim() || null,
		});
	} catch {
		return { error: `${companyName} is already in this campaign.` };
	}
	await revalidate(getCampaignsQuery.key);
	return { success: `${companyName} added.` };
}, "addCampaignCompany");

export const updateCampaignCompanyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const step = Number(formData.get("sequence_step") || 1);
	const rawSend = String(formData.get("next_send_at") || "");
	await db
		.update(campaignCompanies)
		.set({
			sequenceStep: Number.isFinite(step) && step > 0 ? Math.floor(step) : 1,
			nextSendAt: rawSend ? new Date(rawSend) : null,
			nextEmailNote: String(formData.get("next_email_note") || "").trim() || null,
			contactEmail: String(formData.get("contact_email") || "").trim() || null,
		})
		.where(eq(campaignCompanies.id, id));
	await revalidate(getCampaignsQuery.key);
	return { success: "Saved." };
}, "updateCampaignCompany");

export const deleteCampaignCompanyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.delete(campaignCompanies).where(eq(campaignCompanies.id, String(formData.get("id"))));
	await revalidate(getCampaignsQuery.key);
	return { success: "Removed." };
}, "deleteCampaignCompany");

export const setProspectCampaignAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const campaignId = String(formData.get("campaign_id") || "").trim();
	await db
		.update(outreachProspects)
		.set({ campaignId: campaignId || null })
		.where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	await revalidate(getCampaignsQuery.key);
	return { success: campaignId ? "Campaign linked." : "Campaign unlinked." };
}, "setProspectCampaign");

export interface BrainDigestItem {
	kind: string;
	headline: string;
	occurredOn?: string;
	citationUrl?: string;
}

// ponytail: fail-soft by design — the digest only drafts manual email
// content, so any failure (network, non-200, slow, bad JSON) degrades
// to "brain unreachable" and never blocks the page. Timeout via
// AbortSignal.timeout (Node 18+). 15s: Fly machines auto-stop; cold start ≫ warm latency.
export const getBrainDigestQuery = query(async (brainUrl: string) => {
	"use server";
	await requireAdmin();
	try {
		const res = await fetch(`${brainUrl.replace(/\/+$/, "")}/digest`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(15_000),
		});
		if (!res.ok) return { error: "brain unreachable" as const };
		const json: unknown = await res.json();
		const raw = Array.isArray(json)
			? json
			: ((json as { items?: unknown[] })?.items ?? []);
		const items = (raw as Record<string, unknown>[])
			.slice(0, 3)
			.map(
				(i): BrainDigestItem => ({
					kind: String(i.kind ?? "item"),
					headline: String(i.headline ?? ""),
					occurredOn: i.occurredOn ? String(i.occurredOn) : undefined,
					citationUrl: i.citationUrl ? String(i.citationUrl) : undefined,
				}),
			)
			.filter((i) => i.headline);
		return { items };
	} catch {
		return { error: "brain unreachable" as const };
	}
}, "brain-digest");

export interface BrainActivity {
	visits: number;
	visitDays: number;
	lastVisit: string | null;
	toolCalls: number;
	lastToolAt: string | null;
	// max scroll depth reached, 0–100 (% of page height)
	maxDepth: number;
	clicks: number;
	// longest single-visit dwell, seconds
	maxDwell: number;
	tools: string[];
	// last connected agent client name, if any brain reported one
	agent?: string;
	// daily counts for the last 14 days (dd = YYYY-MM-DD, v = visits, t = mcp tool calls)
	days: { dd: string; v: number; t: number }[];
}

// Activity key lives on the prospect row (brain_activity_key column) —
// no more comma-separated env secret.
export const getBrainActivityQuery = query(async (prospectId: string) => {
	"use server";
	await requireAdmin();
	const [row] = await db
		.select({ brainUrl: outreachProspects.brainUrl, key: outreachProspects.brainActivityKey })
		.from(outreachProspects)
		.where(eq(outreachProspects.id, prospectId))
		.limit(1);
	if (!row?.brainUrl) return { error: "no key" as const };
	const key = row.key ?? "";
	if (!key) return { error: "no key" as const };
	const brainUrl = row.brainUrl;

	// Same fail-soft contract as the digest: engagement stats must never block
	// the board. No key for this prospect is "no data", not an error.
	try {
		const res = await fetch(`${brainUrl.replace(/\/+$/, "")}/activity`, {
			headers: { accept: "application/json", "x-activity-key": key },
			signal: AbortSignal.timeout(15_000),
		});
		if (!res.ok) return { error: "brain unreachable" as const };
		const j = (await res.json()) as Partial<BrainActivity>;
		return {
			activity: {
				visits: j.visits ?? 0,
				visitDays: j.visitDays ?? 0,
				lastVisit: j.lastVisit ?? null,
				toolCalls: j.toolCalls ?? 0,
				lastToolAt: j.lastToolAt ?? null,
				maxDepth: j.maxDepth ?? 0,
				clicks: j.clicks ?? 0,
				maxDwell: j.maxDwell ?? 0,
				tools: normalizeBrainTools(j.tools),
				agent: typeof j.agent === "string" && j.agent ? j.agent : undefined,
				days: Array.isArray(j.days)
					? j.days.map((d) => ({ dd: String(d.dd), v: Number(d.v) || 0, t: Number(d.t) || 0 }))
					: [],
			} satisfies BrainActivity,
		};
	} catch {
		return { error: "brain unreachable" as const };
	}
}, "brain-activity");

// Email preview + address suggestions for one prospect, from synced threads.
// DB-only (no Gmail round-trip) so the dialog can render it inline.
export const getProspectEmailCardQuery = query(async (prospectId: string) => {
	"use server";
	await requireAdmin();
	const [p] = await db
		.select({ email: outreachProspects.email })
		.from(outreachProspects)
		.where(eq(outreachProspects.id, prospectId))
		.limit(1);
	if (!p?.email) return null;
	const [card, suggestions] = await Promise.all([
		latestThreadFor(p.email),
		contactSuggestionsFor(p.email),
	]);
	return {
		email: p.email,
		card,
		suggestions: suggestions
			.filter((s) => s.email !== p.email!.toLowerCase())
			.slice(0, 4),
	};
}, "prospect-email-card");

// Wipes the brain's activity_events rows via POST /activity/reset (gated by
// the same x-activity-key as GET /activity). Fails soft — an old brain
// without the route surfaces "brain rejected the reset".
export const resetBrainActivityAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const [row] = await db
		.select({ brainUrl: outreachProspects.brainUrl, key: outreachProspects.brainActivityKey })
		.from(outreachProspects)
		.where(eq(outreachProspects.id, id))
		.limit(1);
	if (!row?.brainUrl || !row.key) return { error: "No brain activity key configured." };
	try {
		const res = await fetch(`${row.brainUrl.replace(/\/+$/, "")}/activity/reset`, {
			method: "POST",
			headers: { "x-activity-key": row.key },
			signal: AbortSignal.timeout(15_000),
		});
		if (!res.ok) return { error: "Brain rejected the reset — brain needs /activity/reset deployed." };
	} catch {
		return { error: "brain unreachable" };
	}
	await revalidate(getBrainActivityQuery.key);
	return { success: "Brain metrics reset." };
}, "resetBrainActivity");

// ── Brain requests (the /brain lead magnet pipeline) ────────────────────────

export const getBrainRequestsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db.select().from(brainRequests).orderBy(desc(brainRequests.createdAt)).limit(200);
	const issues = rows.length
		? await db
				.select({ id: docs.id, title: docs.title })
				.from(docs)
				.where(inArray(docs.id, [...new Set(rows.map((r) => r.sourceDocId).filter((x): x is string => !!x))]))
		: [];
	const titles = new Map(issues.map((i) => [i.id, i.title]));
	return rows.map((r) => ({
		...r,
		answers: (r.answers ?? {}) as Record<string, unknown>,
		sourceTitle: r.sourceDocId ? titles.get(r.sourceDocId) ?? null : null,
	}));
}, "brain-requests");

export const setBrainRequestStatusAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id") || "");
	const status = String(formData.get("status") || "") as "new" | "building" | "delivered" | "declined";
	if (!["new", "building", "delivered", "declined"].includes(status)) return { error: "Unknown status." };
	await db.update(brainRequests).set({ status }).where(eq(brainRequests.id, id));
	await revalidate(getBrainRequestsQuery.key);
	return { success: `Status → ${status}.` };
}, "setBrainRequestStatus");

// Ship the brain → it becomes outreach pipeline entry. Links (or creates) the
// matching prospect row and marks the request delivered.
export const linkBrainRequestToProspectAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id") || "");
	const [req] = await db.select().from(brainRequests).where(eq(brainRequests.id, id)).limit(1);
	if (!req) return { error: "Request not found." };
	const company = String(formData.get("company") || "").trim() || req.company;
	const [existing] = await db
		.select({ id: outreachProspects.id })
		.from(outreachProspects)
		.where(ilike(outreachProspects.company, company))
		.limit(1);
	const prospectId =
		existing?.id ??
		(
			await db
				.insert(outreachProspects)
				.values({ company, sourceNote: `brain-request ${req.createdAt.toISOString().slice(0, 10)}` })
				.returning({ id: outreachProspects.id })
		)[0].id;
	await db.update(brainRequests).set({ prospectId, status: "delivered" }).where(eq(brainRequests.id, id));
	await revalidate(getBrainRequestsQuery.key);
	return { success: `Linked to prospect: ${company}.` };
}, "linkBrainRequestProspect");

// ── Quotes ─────────────────────────────────────────────────────────
// Fixed-price proposals; accepted+signed = the contract. Body prose lives in
// a docs row; priced structure is quote_line_items (required/optional).

export const getQuotesQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			id: quotes.id,
			title: quotes.title,
			status: quotes.status,
			companyId: quotes.companyId,
			companyName: companies.name,
			projectId: quotes.projectId,
			projectName: projects.name,
			bodyDocId: quotes.bodyDocId,
			updatedAt: quotes.updatedAt,
		})
		.from(quotes)
		.leftJoin(companies, eq(companies.id, quotes.companyId))
		.leftJoin(projects, eq(projects.id, quotes.projectId))
		.orderBy(desc(quotes.updatedAt));
	const sidMap = await shortIdsFor("quote", rows.map((q) => q.id));
	const allItems = await db.select().from(quoteItems);
	return rows.map((q) => ({
		...q,
		shortId: sidMap.get(q.id) ?? q.id,
		totals: computeQuoteTotals(allItems.filter((i) => i.quoteId === q.id)),
	}));
}, "admin-quotes");

export const getProjectQuotesQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	const rows = await db
		.select({ id: quotes.id, title: quotes.title, status: quotes.status, updatedAt: quotes.updatedAt, startDate: quotes.startDate, endDate: quotes.endDate })
		.from(quotes)
		.where(eq(quotes.projectId, rid))
		.orderBy(desc(quotes.updatedAt));
	const quoteSidMap = await shortIdsFor("quote", rows.map((q) => q.id));
	const allItems = await db.select().from(quoteItems);
	return rows.map((q) => ({
		...q,
		shortId: quoteSidMap.get(q.id) ?? q.id,
		total: computeQuoteTotals(allItems.filter((i) => i.quoteId === q.id)).total,
	}));
}, "admin-project-quotes");

// Quote line items across this project's quotes — the "parts" hours can be
// attributed to. Feeds the Log Time form and the per-part burn summary.
export const getProjectQuotePartsQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	return db
		.select({
			id: quoteItems.id,
			quoteId: quotes.id,
			quoteTitle: quotes.title,
			quoteStatus: quotes.status,
			name: quoteItems.name,
			group: quoteItems.group,
			quotedHours: quoteItems.hours,
		})
		.from(quoteItems)
		.innerJoin(quotes, eq(quotes.id, quoteItems.quoteId))
		.where(and(eq(quotes.projectId, rid), notInArray(quotes.status, ["rejected"])))
		.orderBy(desc(quotes.updatedAt), asc(quoteItems.sortOrder));
}, "admin-project-quote-parts");

// One round-trip for the quick-log form's three lookups — firing them as
// three separate RPCs made the selects lag behind the project pick.
export const getLogTargetsQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const [deliverableRows, partRows, entryRows] = await Promise.all([
		db
			.select({ id: deliverables.id, title: deliverables.title })
			.from(deliverables)
			.where(eq(deliverables.projectId, projectId))
			.orderBy(asc(deliverables.sortOrder)),
		db
			.select({
				id: quoteItems.id,
				quoteId: quotes.id,
				quoteTitle: quotes.title,
				quoteStatus: quotes.status,
				name: quoteItems.name,
				group: quoteItems.group,
				quotedHours: quoteItems.hours,
			})
			.from(quoteItems)
			.innerJoin(quotes, eq(quotes.id, quoteItems.quoteId))
			.where(and(eq(quotes.projectId, projectId), notInArray(quotes.status, ["rejected"])))
			.orderBy(desc(quotes.updatedAt), asc(quoteItems.sortOrder)),
		db
			.select({ id: timeEntries.id, quoteItemId: timeEntries.quoteItemId, hours: timeEntries.hours })
			.from(timeEntries)
			.where(eq(timeEntries.projectId, projectId)),
	]);
	return { deliverables: deliverableRows, parts: partRows, entries: entryRows };
}, "admin-log-targets");

export const getQuoteQuery = query(async (id: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("quote", id);
	if (!rid) return null;
	const [row] = await db
		.select({ quote: quotes, companyName: companies.name, projectName: projects.name })
		.from(quotes)
		.leftJoin(companies, eq(companies.id, quotes.companyId))
		.leftJoin(projects, eq(projects.id, quotes.projectId))
		.where(eq(quotes.id, rid))
		.limit(1);
	if (!row) return null;
	const [items, bodyDoc, versions, signatures] = await Promise.all([
		db.select().from(quoteItems).where(eq(quoteItems.quoteId, rid)).orderBy(asc(quoteItems.sortOrder)),
		db
			.select({ id: docs.id, title: docs.title, markdown: docs.markdown, status: docs.status })
			.from(docs)
			.where(eq(docs.id, row.quote.bodyDocId))
			.limit(1),
		db.select().from(quoteVersions).where(eq(quoteVersions.quoteId, rid)).orderBy(desc(quoteVersions.version)),
		db.select().from(quoteSignatures).where(eq(quoteSignatures.quoteId, rid)).orderBy(desc(quoteSignatures.createdAt)),
	]);
	// logged hours per line item — the estimate-vs-actual calibration loop
	const loggedByItem = new Map(
		items.length
			? (await db
					.select({ quoteItemId: timeEntries.quoteItemId, logged: sql<number>`sum(${timeEntries.hours})` })
					.from(timeEntries)
					.where(inArray(timeEntries.quoteItemId, items.map((i) => i.id)))
					.groupBy(timeEntries.quoteItemId)).map((r) => [r.quoteItemId as string, Number(r.logged)])
			: [] as [string, number][],
	);
	const itemsWithLogged = items.map((i) => ({ ...i, loggedHours: loggedByItem.get(i.id) ?? 0 }));
	const docSidMap = bodyDoc[0] ? await shortIdsFor("doc", [bodyDoc[0].id]) : new Map<string, string>();
	return {
		...row.quote,
		companyName: row.companyName,
		projectName: row.projectName,
		items: itemsWithLogged,
		totals: computeQuoteTotals(items),
		bodyDoc: bodyDoc[0] ? { ...bodyDoc[0], shortId: docSidMap.get(bodyDoc[0].id) ?? bodyDoc[0].id } : null,
		versions,
		signatures,
		actuals: row.quote.projectId ? await getProjectActuals(row.quote.projectId) : null,
	};
}, "admin-quote");

export const createQuoteAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const companyId = String(formData.get("company_id") || "");
	if (!companyId) return { error: "Company is required." };
	const title = String(formData.get("title") || "").trim() || "Untitled quote";
	const doc = await createDoc(title, "", { genre: "quote" });
	const [row] = await db
		.insert(quotes)
		.values({
			companyId,
			projectId: formData.get("project_id") ? String(formData.get("project_id")) : null,
			bodyDocId: doc.id,
			title,
			validDays: Number(formData.get("valid_days")) || 30,
		})
		.returning({ id: quotes.id });
	revalidate(getQuotesQuery.key);
	throw redirect(`/admin/quotes/${row.id}`);
}, "createQuote");

export const updateQuoteMetaAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const rid = await resolveId("quote", id);
	if (!rid) return { error: "Quote not found." };
	// Partial update (drizzle ignores undefined): the quote detail form
	// submits every field; the project page sends only id + project_id.
	const values: Partial<typeof quotes.$inferInsert> = {};
	if (formData.has("title")) {
		const title = String(formData.get("title") || "").trim();
		if (title) values.title = title;
	}
	if (formData.has("project_id")) {
		const projectId = String(formData.get("project_id") || "") || null;
		// empty = clear the project: no lookup, no company check
		const projectRid = projectId ? await resolveId("project", projectId) : null;
		if (projectId && !projectRid) return { error: "Project not found." };
		if (projectRid) {
			const [project] = await db
				.select({ companyId: projects.companyId })
				.from(projects)
				.where(eq(projects.id, projectRid))
				.limit(1);
			const [quote] = await db
				.select({ companyId: quotes.companyId })
				.from(quotes)
				.where(eq(quotes.id, rid))
				.limit(1);
			if (!project || !quote || project.companyId !== quote.companyId) {
				return { error: "Quote belongs to a different company." };
			}
		}
		values.projectId = projectRid;
	}
	if (formData.has("valid_days")) values.validDays = Number(formData.get("valid_days")) || 30;
	if (formData.has("quoted_cap_hours")) {
		values.quotedCapHours = formData.get("quoted_cap_hours") ? Number(formData.get("quoted_cap_hours")) : null;
	}
	if (formData.has("start_date")) values.startDate = dateOrNull(formData.get("start_date"));
	if (formData.has("end_date")) values.endDate = dateOrNull(formData.get("end_date"));
	await db.update(quotes).set(values).where(eq(quotes.id, rid));
	await revalidate([
		getQuoteQuery.keyFor(id),
		getQuotesQuery.key,
		getProjectQuotesQuery.key,
		getProjectQuery.key,
		getProjectsQuery.key,
	]);
	return { success: "Saved." };
}, "updateQuoteMeta");

// Attach a quote to a project = link + contract dates + deliverables in one go.
// Required line items become deliverables, idempotent by title (safe to re-run).
export const importQuoteToProjectAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const quoteId = String(formData.get("quote_id") || "");
	const projectId = String(formData.get("project_id") || "");
	if (!quoteId || !projectId) return { error: "Quote and project are required." };
	const quoteRid = await resolveId("quote", quoteId);
	const projectRid = await resolveId("project", projectId);
	if (!quoteRid || !projectRid) return { error: "Quote or project not found." };
	const [quote] = await db.select().from(quotes).where(eq(quotes.id, quoteRid)).limit(1);
	const [project] = await db.select().from(projects).where(eq(projects.id, projectRid)).limit(1);
	if (!quote || !project) return { error: "Quote or project not found." };
	if (quote.companyId !== project.companyId) return { error: "Quote belongs to a different company." };
	if (quote.projectId && quote.projectId !== projectRid) return { error: "Quote is attached to another project." };

	await db.update(quotes).set({ projectId: projectRid }).where(eq(quotes.id, quoteRid));
	// accepted quote = the contract: its dates win, but never clear the project's
	const projectValues: Partial<typeof projects.$inferInsert> = {};
	if (quote.startDate) projectValues.startDate = quote.startDate;
	if (quote.endDate) projectValues.endDate = quote.endDate;
	if (Object.keys(projectValues).length) {
		await db.update(projects).set(projectValues).where(eq(projects.id, projectRid));
	}

	const imported = await importQuoteDeliverables(db, quoteRid, projectRid);
	await revalidate([
		getQuoteQuery.keyFor(quoteId),
		getQuotesQuery.key,
		getProjectQuotesQuery.key,
		getProjectQuery.key,
		getProjectsQuery.key,
		getDeliverablesQuery.key,
	]);
	return { success: imported ? `Attached — imported ${imported} deliverable(s).` : "Attached." };
}, "importQuoteToProject");

export const upsertQuoteItemAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const quoteId = String(formData.get("quote_id"));
	const rid = await resolveId("quote", quoteId);
	if (!rid) return { error: "Quote not found." };
	const values = {
		quoteId: rid,
		group: (String(formData.get("group") || "required") === "optional" ? "optional" : "required") as "required" | "optional",
		name: String(formData.get("name") || "").trim(),
		detail: String(formData.get("detail") || "") || null,
		hours: Number(formData.get("hours")) || 0,
		unitRate: Number(formData.get("unit_rate")) || 0,
		sortOrder: Number(formData.get("sort_order")) || 0,
	};
	if (!values.name) return { error: "Line item name is required." };
	const itemId = String(formData.get("item_id") || "");
	if (itemId) await db.update(quoteItems).set(values).where(eq(quoteItems.id, itemId));
	else await db.insert(quoteItems).values(values);
	await revalidate([getQuoteQuery.keyFor(quoteId), getQuotesQuery.key]);
	return { success: "Line item saved." };
}, "upsertQuoteItem");

export const deleteQuoteItemAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const quoteId = String(formData.get("quote_id"));
	const rid = await resolveId("quote", quoteId);
	if (!rid) return { error: "Quote not found." };
	await db.delete(quoteItems).where(eq(quoteItems.id, String(formData.get("item_id"))));
	await revalidate([getQuoteQuery.keyFor(quoteId), getQuotesQuery.key]);
	return { success: "Line item removed." };
}, "deleteQuoteItem");

const QUOTE_STATUSES: QuoteStatus[] = ["draft", "sent", "accepted", "rejected"];

// Human-only transitions (agents are drafts-only via MCP). Every transition
// snapshots the items — "what changed between sends".
export const setQuoteStatusAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const rid = await resolveId("quote", id);
	if (!rid) return { error: "Quote not found." };
	const status = String(formData.get("status")) as QuoteStatus;
	if (!QUOTE_STATUSES.includes(status)) return { error: "Invalid status." };
	const [q] = await db.select().from(quotes).where(eq(quotes.id, rid)).limit(1);
	if (!q) return { error: "Quote not found." };
	if (q.status === status) return { success: `Already ${status}.` };
	const items = await db.select().from(quoteItems).where(eq(quoteItems.quoteId, rid));
	const totals = computeQuoteTotals(items);
	const [last] = await db
		.select({ version: quoteVersions.version })
		.from(quoteVersions)
		.where(eq(quoteVersions.quoteId, rid))
		.orderBy(desc(quoteVersions.version))
		.limit(1);
	await db.insert(quoteVersions).values({
		quoteId: rid,
		version: (last?.version ?? 0) + 1,
		status,
		itemsJson: items,
		subtotal: totals.total,
	});
	await db.update(quotes).set({ status }).where(eq(quotes.id, rid));
	// accepted → sync the project's fixed price to the everything-in total,
	// and auto-import its required line items as deliverables (idempotent).
	let importNote = "";
	if (status === "accepted") {
		if (q.projectId) {
			await db.update(projects).set({ fixedPrice: totals.total }).where(eq(projects.id, q.projectId));
			const imported = await importQuoteDeliverables(db, rid, q.projectId);
			importNote = acceptanceImportNote(imported, true);
			if (imported > 0) await revalidate(getDeliverablesQuery.key);
		} else {
			importNote = acceptanceImportNote(0, false);
		}
	}
	await revalidate([getQuoteQuery.keyFor(id), getQuotesQuery.key, getProjectQuotesQuery.key, getProjectQuery.key, getProjectsQuery.key]);
	// draft → sent ("ready for review") notifies the company's portal members.
	// Deliberately re-fires on revise-and-resend — each sent is a new version.
	// Email failure never fails the status change; the send result just shapes
	// the toast.
	let notifyNote = "";
	if (status === "sent" && q.status === "draft" && formData.get("notify") !== "0") {
		try {
			const res = await sendQuoteReadyEmail(rid);
			if (res.ok) {
				if (res.delivered > 0) notifyNote = ` Notified ${res.delivered} stakeholder${res.delivered === 1 ? "" : "s"}.`;
				else if (res.note) notifyNote = ` ${res.note}`;
			} else console.error("[quote-notify]", res.error);
		} catch (e) {
			console.error("[quote-notify]", e);
		}
	}
	return { success: `Status → ${status}.${notifyNote}${importNote}` };
}, "setQuoteStatus");

// Post a client-facing status update on a project; optionally broadcast it
// to the company's active portal members through Resend. The body passes the
// same voice-lint gate as outbox sends — avoid-violations block until the
// human overrides. emailedAt records that the broadcast went out.
export const postProjectUpdateAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const projectId = String(formData.get("project_id") || "");
	const title = String(formData.get("title") || "").trim();
	const body = String(formData.get("body") || "").trim();
	const notify = formData.get("notify") !== null;
	const overrideLint = formData.get("override_lint") !== null;
	if (!body) return { error: "Update cannot be empty." };
	const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
	if (!project) return { error: "Project not found." };

	let emailedAt: Date | null = null;
	let note = "";
	if (notify) {
		const lint = await lintVoiceText(body, { surface: "email" });
		if (lint.avoidCount > 0 && !overrideLint) {
			return { blocked: "voice_lint" as const, violations: lint.violations };
		}
		if (lint.avoidCount > 0 && overrideLint) {
			await recordLintOverrides(lint.violations.map((v) => v.patternId), projectId);
		}
		const res = await sendStatusUpdateEmail({ projectId, title: title || null, body });
		if (!res.ok) return { error: res.error };
		if (res.delivered > 0) emailedAt = new Date();
		note = res.note ?? (res.failed.length ? `Posted, but ${res.failed.length} send(s) failed: ${res.failed.join("; ")}` : `Emailed ${res.delivered} stakeholder${res.delivered === 1 ? "" : "s"}.`);
	}

	await db.insert(projectUpdates).values({ projectId, title: title || null, body, emailedAt });
	await revalidate([getProjectQuery.keyFor(projectId), getProjectUpdatesQuery.keyFor(projectId)]);
	return { success: note || "Update posted." };
}, "postProjectUpdate");

// Recent status updates for one project — the admin page's posted list.
export const getProjectUpdatesQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	return db
		.select()
		.from(projectUpdates)
		.where(eq(projectUpdates.projectId, rid))
		.orderBy(desc(projectUpdates.createdAt))
		.limit(20);
}, "project-updates");

// ── People (contact profile pages /admin/contacts) ───────────────
// A person = client_members row: one primary (login) email + extras in
// client_member_emails + company memberships. Creating a person here does
// NOT send a portal invite — that stays the company page's explicit flow.

export const getPeopleQuery = query(async () => {
	"use server";
	await requireAdmin();
	const [members, extras, memberships, prosp] = await Promise.all([
		// passwordHash is dead weight (Supabase Auth is the password store) —
			// never select it, so it can't ride a query result to any client
			db.select({ id: clientMembers.id, name: clientMembers.name, email: clientMembers.email, isActive: clientMembers.isActive, createdAt: clientMembers.createdAt, updatedAt: clientMembers.updatedAt }).from(clientMembers).orderBy(desc(clientMembers.createdAt)),
		db.select({ memberId: clientMemberEmails.memberId, email: clientMemberEmails.email }).from(clientMemberEmails),
		db
			.select({ memberId: clientCompanyMembers.memberId, companyId: companies.id, companyName: companies.name })
			.from(clientCompanyMembers)
			.innerJoin(companies, eq(clientCompanyMembers.companyId, companies.id)),
		// this person's outreach pipeline rows (contactId), with the CRM company
		// name when the prospect is linked to one
		db
			.select({
				contactId: outreachProspects.contactId,
				id: outreachProspects.id,
				company: outreachProspects.company,
				companyId: outreachProspects.companyId,
				companyName: companies.name,
				stage: outreachProspects.stage,
			})
			.from(outreachProspects)
			.leftJoin(companies, eq(outreachProspects.companyId, companies.id)),
	]);
	const memberSidMap = await shortIdsFor("contact", members.map((m) => m.id));
	const memberCompanySidMap = await shortIdsFor("company", [...new Set(memberships.map((x) => x.companyId))]);
	const prospectCompanySidMap = await shortIdsFor("company", [...new Set(prosp.flatMap((p) => (p.companyId ? [p.companyId] : [])))]);
	return members.map((m) => ({
		...m,
		shortId: memberSidMap.get(m.id) ?? m.id,
		extraEmails: extras.filter((e) => e.memberId === m.id).map((e) => e.email),
		companies: memberships.filter((x) => x.memberId === m.id).map((x) => ({ id: x.companyId, name: x.companyName, shortId: memberCompanySidMap.get(x.companyId) ?? x.companyId })),
		prospects: prosp
			.filter((pr) => pr.contactId === m.id)
			.map((pr) => ({ id: pr.id, company: pr.company, companyId: pr.companyId ?? null, companyName: pr.companyName ?? null, stage: pr.stage, shortId: pr.companyId ? prospectCompanySidMap.get(pr.companyId) ?? pr.companyId : null })),
	}));
}, "admin-people");

export const getPersonQuery = query(async (id: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("contact", id);
	if (!rid) return null;
	return getPersonDossier(rid);
}, "admin-person");

export const getSavedSearchesQuery = query(async () => {
	"use server";
	await requireAdmin();
	await ensureSavedSearches();
	return db.select().from(savedSearches).orderBy(savedSearches.name);
}, "admin-saved-searches");

/** Touch history for one prospect card (newest first, capped — the full list
 *  is the audit record; the dialog shows the recent tail). */
export const getProspectTouchesQuery = query(async (prospectId: string) => {
	"use server";
	await requireAdmin();
	if (!UUID_RE.test(prospectId)) return [];
	return db
		.select()
		.from(prospectTouches)
		.where(eq(prospectTouches.prospectId, prospectId))
		.orderBy(desc(prospectTouches.completedAt))
		.limit(20);
}, "admin-prospect-touches");

const uniqueEmailError = (e: unknown) =>
	e instanceof Error && "code" in e && (e as { code?: string }).code === "23505"
		? "That email address already belongs to a person."
		: e instanceof Error
			? e.message
			: "Something went wrong.";

export const createPersonAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const name = String(formData.get("name") || "").trim();
	const email = String(formData.get("email") || "").trim().toLowerCase();
	if (!name || !email) return { error: "Name and email are required." };
	const companyId = String(formData.get("company_id") || "");
	try {
		const [member] = await db.insert(clientMembers).values({ name, email }).returning();
		if (companyId) {
			await db.insert(clientCompanyMembers).values({ memberId: member.id, companyId }).onConflictDoNothing();
		}
		await revalidate(getPeopleQuery.key);
		return { success: `${name} created.`, id: member.id };
	} catch (e) {
		return { error: uniqueEmailError(e) };
	}
}, "create-person");

/**
 * One-click bridge from an outreach prospect's inline contact to the People
 * system: creates the person (or reuses an existing profile with the same
 * address), creates/links the CRM company row so company links resolve, and
 * wires the prospect's contactId/companyId. Idempotent — safe to re-click.
 */
export const promoteProspectContactAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	if (!id) return { error: "id is required" };
	const [p] = await db.select().from(outreachProspects).where(eq(outreachProspects.id, id)).limit(1);
	if (!p) return { error: "Prospect not found." };
	if (p.contactId) return { success: "Already a person." };
	const name = (p.contactName ?? "").trim();
	const email = (p.email ?? "").trim().toLowerCase();
	if (!name || !email) return { error: "Add a contact name and email first — people need an email." };

	// person: reuse an existing profile with the same address, else create one
	// (re-select on the unique-email race so promote never duplicates)
	let [member] = await db.select().from(clientMembers).where(eq(clientMembers.email, email)).limit(1);
	if (!member) {
		try {
			[member] = await db.insert(clientMembers).values({ name, email }).returning();
		} catch {
			[member] = await db.select().from(clientMembers).where(eq(clientMembers.email, email)).limit(1);
		}
	}
	if (!member) return { error: "Could not create the person." };

	// company: use the linked org, else match by exact name or alias (same
	// conservative rule as reconcileProspectContacts), else create the row
	let companyId = p.companyId;
	if (!companyId) {
		const [hit] = await db
			.select({ id: companies.id })
			.from(companies)
			.where(
				or(
					sql`${companies.name} ILIKE ${p.company}`,
					sql`coalesce(${companies.aliases}, '') ILIKE ${`%"${p.company}"%`}`,
				),
			)
			.limit(1);
		companyId =
			hit?.id ??
			(
				await db.insert(companies).values({ name: p.company }).returning({ id: companies.id })
			)[0].id;
	}
	await db.insert(clientCompanyMembers).values({ memberId: member.id, companyId }).onConflictDoNothing();
	await db.update(outreachProspects).set({ contactId: member.id, companyId }).where(eq(outreachProspects.id, id));
	await revalidate(getOutreachQuery.key);
	await revalidate(getPeopleQuery.key);
	return { success: `${member.name} is now a person.` };
}, "promote-prospect-contact");

export const addPersonEmailAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const memberId = String(formData.get("member_id"));
	const email = String(formData.get("email") || "").trim().toLowerCase();
	if (!email) return { error: "Email is required." };
	try {
		await db.insert(clientMemberEmails).values({ memberId, email });
		await revalidate([getPersonQuery.keyFor(memberId), getPeopleQuery.key]);
		return { success: `${email} added.` };
	} catch (e) {
		return { error: uniqueEmailError(e) };
	}
}, "add-person-email");

export const removePersonEmailAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	const memberId = String(formData.get("member_id"));
	await db.delete(clientMemberEmails).where(eq(clientMemberEmails.id, id));
	await revalidate([getPersonQuery.keyFor(memberId), getPeopleQuery.key]);
	return { success: "Address removed." };
}, "remove-person-email");

export const linkPersonCompanyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const memberId = String(formData.get("member_id"));
	const companyId = String(formData.get("company_id"));
	await db.insert(clientCompanyMembers).values({ memberId, companyId }).onConflictDoNothing();
	await revalidate([getPersonQuery.keyFor(memberId), getPeopleQuery.key]);
	return { success: "Company linked." };
}, "link-person-company");

export const unlinkPersonCompanyAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const memberId = String(formData.get("member_id"));
	const companyId = String(formData.get("company_id"));
	await db
		.delete(clientCompanyMembers)
		.where(and(eq(clientCompanyMembers.memberId, memberId), eq(clientCompanyMembers.companyId, companyId)));
	await revalidate([getPersonQuery.keyFor(memberId), getPeopleQuery.key]);
	return { success: "Company unlinked." };
}, "unlink-person-company");

// ── GitHub identities (Basalt OAuth-issued sessions ↔ GitHub users) ──

export const getGithubInstallationsQuery = query(async () => {
	"use server";
	await requireAdmin();
	return db.select().from(githubInstallations).orderBy(desc(githubInstallations.createdAt));
}, "github-installations");

export const getGithubIdentitiesQuery = query(async () => {
	"use server";
	await requireAdmin();
	return db.select().from(githubUsers).orderBy(desc(githubUsers.linkedAt));
}, "github-identities");

// ── Basalt Reviewer (PR-review product, written by the reviewer service) ──

/** Recent PR reviews with their installation's company name, for
 *  /admin/github/reviews and the company page. Read-only — the reviewer
 *  service owns writes. */
export const getReviewerReviewsQuery = query(async (companyId?: string) => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			review: reviewerReviews,
			companyName: companies.name,
			accountLogin: reviewerInstallations.accountLogin,
		})
		.from(reviewerReviews)
		.leftJoin(reviewerInstallations, eq(reviewerInstallations.installationId, reviewerReviews.installationId))
		.leftJoin(companies, eq(companies.id, reviewerInstallations.companyId))
		.where(companyId ? eq(reviewerInstallations.companyId, companyId) : undefined)
		.orderBy(desc(reviewerReviews.createdAt))
		.limit(companyId ? 30 : 100);
	return rows;
}, "reviewer-reviews");

/** This month's reviewer usage for one company's installations: fast/deep
 *  counts, security findings total, and install approval state. */
export const getCompanyReviewerUsageQuery = query(async (companyId: string) => {
	"use server";
	await requireAdmin();
	const installs = await db
		.select()
		.from(reviewerInstallations)
		.where(eq(reviewerInstallations.companyId, companyId));
	if (!installs.length) return { installs, counts: [] };
	const monthStart = new Date();
	monthStart.setUTCDate(1);
	monthStart.setUTCHours(0, 0, 0, 0);
	const counts = await db
		.select({
			lane: reviewerReviews.lane,
			reviews: sql<number>`count(*)::int`,
			securityFindings: sql<number>`coalesce(sum(${reviewerReviews.securityCount}), 0)::int`,
		})
		.from(reviewerReviews)
		.where(
			and(
				inArray(
					reviewerReviews.installationId,
					installs.map((i) => i.installationId),
				),
				gte(reviewerReviews.createdAt, monthStart),
			),
		)
		.groupBy(reviewerReviews.lane);
	return { installs, counts };
}, "company-reviewer-usage");

export type GithubLinkPreview =
	| { status: "invalid-state" }
	| { status: "no-code" }
	| { status: "error"; message: string }
	| { status: "ready"; githubId: number; login: string; installationId: string };

/** The GitHub-redirected link page: verify state (if the flow was ours),
 *  exchange the code, and hand back who wants to link. */
export const getGithubLinkPreviewQuery = query(
	async (code: string, state: string, installationId: string): Promise<GithubLinkPreview> => {
		"use server";
		await requireAdmin();
		const secret = process.env.GITHUB_WEBHOOK_SECRET;
		if (state) {
			if (!secret || !verifyGithubAuthState(state, secret)) return { status: "invalid-state" };
		}
		if (!code) return { status: "no-code" };
		try {
			const identity = await exchangeGithubCode(code);
			return { status: "ready", ...identity, installationId };
		} catch (e) {
			return { status: "error", message: e instanceof Error ? e.message : "GitHub link failed" };
		}
	},
	"github-link-preview",
);

export const linkGithubIdentityAction = formAction(async (formData: FormData) => {
	"use server";
	const supabase = await getAuthedClient();
	if (!supabase) throw redirect("/admin/login");
	const user = await getCurrentUser();
	const githubId = Number(formData.get("github_id"));
	const login = String(formData.get("login"));
	if (!user?.id || !githubId || !login) return { error: "Missing user or GitHub identity" };
	await db
		.insert(githubUsers)
		.values({ githubId, login, basaltUserId: user.id })
		.onConflictDoUpdate({
			target: githubUsers.githubId,
			set: { login, basaltUserId: user.id, linkedAt: new Date() },
		});
	await revalidate([getGithubIdentitiesQuery.key]);
	throw redirect("/admin/github");
}, "link-github-identity");

export const unlinkGithubIdentityAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const githubId = Number(formData.get("github_id"));
	if (!githubId) return { error: "Missing github_id" };
	await db.delete(githubUsers).where(eq(githubUsers.githubId, githubId));
	await revalidate([getGithubIdentitiesQuery.key]);
	return { success: "GitHub identity unlinked." };
}, "unlink-github-identity");

// ── Basalt Reviewer (installations + reviews + fix PRs) ────────────

/** Installations with their company mapping — the reviewer service's old
 *  Basic-auth /admin, now a dashboard page. */
export const getReviewerInstallationsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const [installs, companyList] = await Promise.all([
		db.select().from(reviewerInstallations).orderBy(reviewerInstallations.createdAt),
		db.select({ id: companies.id, name: companies.name }).from(companies).orderBy(companies.name),
	]);
	return { installs, companies: companyList };
}, "reviewer-installations");

/** One toggle for the installations page: field picked from a whitelist so
 *  the form can't write arbitrary columns. */
export const updateReviewerInstallationAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const installationId = Number(formData.get("installation_id"));
	const field = String(formData.get("field") || "");
	if (!installationId) return { error: "Missing installation" };
	switch (field) {
		case "approve":
			await db.update(reviewerInstallations).set({ approved: true, enabled: true }).where(eq(reviewerInstallations.installationId, installationId));
			break;
		case "enabled":
			await db.update(reviewerInstallations).set({ enabled: formData.get("value") === "1" }).where(eq(reviewerInstallations.installationId, installationId));
			break;
		case "steward":
			await db.update(reviewerInstallations).set({ steward: formData.get("value") === "1" }).where(eq(reviewerInstallations.installationId, installationId));
			break;
		case "audits":
			await db.update(reviewerInstallations).set({ audits: formData.get("value") === "1" }).where(eq(reviewerInstallations.installationId, installationId));
			break;
		case "companyId": {
			const companyId = String(formData.get("value") || "");
			if (companyId && !(await db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1)).length) {
				return { error: "Unknown company" };
			}
			await db.update(reviewerInstallations).set({ companyId: companyId || null }).where(eq(reviewerInstallations.installationId, installationId));
			break;
		}
		case "approvalsMode": {
			const mode = String(formData.get("value") || "off");
			if (!["off", "observe", "active"].includes(mode)) return { error: "Bad mode" };
			await db.update(reviewerInstallations).set({ approvalsMode: mode }).where(eq(reviewerInstallations.installationId, installationId));
			break;
		}
		default:
			return { error: "Unknown field" };
	}
	await revalidate([getReviewerInstallationsQuery.key]);
	return { success: "Saved." };
}, "update-reviewer-installation");

/** All audit findings (newest scan week first), with company names + the
 *  latest weekly reports + recent fix requests. */
export const getSecurityFindingsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const [rows, reports, jobs] = await Promise.all([
		db
			.select({ finding: securityFindings, companyName: companies.name })
			.from(securityFindings)
			.leftJoin(companies, eq(companies.id, securityFindings.companyId))
			.orderBy(
				desc(securityFindings.weekOf),
				sql`array_position(array['critical','high','medium','low','info']::text[], ${securityFindings.severity}::text)`,
				sql`array_position(array['new','open','fixed','accepted','false_positive']::text[], ${securityFindings.status}::text)`,
			)
			.limit(400),
		db
			.select({ report: securityReports, companyName: companies.name })
			.from(securityReports)
			.innerJoin(companies, eq(companies.id, securityReports.companyId))
			.orderBy(desc(securityReports.weekOf))
			.limit(30),
		db.select().from(fixRequests).orderBy(desc(fixRequests.createdAt)).limit(20),
	]);
	return { findings: rows, reports, fixRequests: jobs, statuses: SECURITY_FINDING_STATUSES };
}, "security-findings");

/** Human decision on a finding — accepted / false_positive are sticky across
 *  future scans; resetting to open puts it back in the live queue. */
export const updateSecurityFindingStatusAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("finding_id") || "");
	const status = String(formData.get("status") || "");
	if (!id || !(SECURITY_FINDING_STATUSES as readonly string[]).includes(status)) return { error: "Bad status" };
	await db
		.update(securityFindings)
		.set({ status: status as (typeof SECURITY_FINDING_STATUSES)[number], resolvedAt: status === "fixed" ? new Date() : null })
		.where(eq(securityFindings.id, id));
	await revalidate([getSecurityFindingsQuery.key]);
	return { success: "Status saved." };
}, "update-security-finding-status");

/** One-click fix PR from an admin page. Spawns the sandbox; the PR URL
 *  lands back on the finding/review row when the runner calls home. */
export const createFixRequestAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const findingId = String(formData.get("finding_id") || "");
	const reviewId = String(formData.get("review_id") || "");
	const reviewerFindingId = String(formData.get("reviewer_finding_id") || "");
	if (!findingId && !reviewId && !reviewerFindingId) return { error: "Nothing to fix" };
	const { createFixRequest } = await import("~/lib/security/finding-fix");
	const { reviewerDeps } = await import("~/lib/reviewer/deps");
	try {
		await createFixRequest(
			reviewerDeps(),
			findingId
				? { kind: "security_finding", findingId }
				: reviewerFindingId
					? { kind: "reviewer_finding", reviewerFindingId }
					: { kind: "pr_review", reviewId: reviewId! },
		);
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
	await revalidate([getSecurityFindingsQuery.key, getReviewerReviewsQuery.key, getReviewerFindingsQuery.key]);
	return { success: "Fix started — the PR link appears on the page when it opens." };
}, "create-fix-request");

// ── Reviewer findings (audit lane lifecycle) ───────────────────────

export const getReviewerFindingsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			finding: reviewerFindings,
			accountLogin: reviewerInstallations.accountLogin,
			companyName: companies.name,
		})
		.from(reviewerFindings)
		.leftJoin(reviewerInstallations, eq(reviewerInstallations.installationId, reviewerFindings.installationId))
		.leftJoin(companies, eq(companies.id, reviewerInstallations.companyId))
		.orderBy(
			desc(reviewerFindings.createdAt),
			sql`array_position(array['critical','high','medium','low']::text[], ${reviewerFindings.severity}::text)`,
		)
		.limit(200);
	return { rows, statuses: REVIEWER_FINDING_STATUSES };
}, "reviewer-findings");

/** Human decision on an audit finding. resolve closes it as fixed;
 *  reject is terminal — the lifecycle never re-opens a rejected finding
 *  and its result page loses the fix button. */
export const updateReviewerFindingStatusAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("finding_id") || "");
	const status = String(formData.get("status") || "");
	if (!id || !(REVIEWER_FINDING_STATUSES as readonly string[]).includes(status)) return { error: "Bad status" };
	if (status === "rejected") {
		await db.update(reviewerFindings).set({ status: "rejected" }).where(eq(reviewerFindings.id, id));
	} else {
		// resolve — forward-only guard lives in the audit lane; admins may
		// resolve from any non-terminal state.
		await db.update(reviewerFindings).set({ status: "resolved" }).where(eq(reviewerFindings.id, id));
	}
	await revalidate([getReviewerFindingsQuery.key]);
	return { success: "Status saved." };
}, "update-reviewer-finding-status");

// ── Tech assets: the per-company tech footprint behind the weekly scan ──

export const getTechAssetsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({ asset: techAssets, companyName: companies.name })
		.from(techAssets)
		.innerJoin(companies, eq(techAssets.companyId, companies.id))
		.orderBy(asc(companies.name), asc(techAssets.kind), asc(techAssets.name));
	const companyList = await db.select({ id: companies.id, name: companies.name }).from(companies).orderBy(asc(companies.name));
	return { assets: rows, companies: companyList };
}, "tech-assets");

const TECH_ASSET_KINDS = ["repo", "site", "host"] as const;

export const createTechAssetAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const companyId = String(formData.get("company_id") || "");
	const kind = String(formData.get("kind") || "");
	const name = String(formData.get("name") || "").trim();
	const cpe = String(formData.get("cpe") || "").trim() || null;
	const notes = String(formData.get("notes") || "").trim() || null;
	const activeScan = formData.get("active_scan") === "on";
	if (!companyId || !name) return { error: "Company and name are required." };
	if (!(TECH_ASSET_KINDS as readonly string[]).includes(kind)) return { error: "Bad kind" };
	if (kind === "repo" && !/^[^/\s]+\/[^/\s]+$/.test(name)) return { error: "Repo must look like owner/name" };
	if (kind === "site" && !/^https?:\/\//.test(name)) return { error: "Site must be an http(s) URL" };
	await db.insert(techAssets).values({ companyId, kind, name, cpe: kind === "host" ? cpe : null, notes, activeScan: kind === "site" ? activeScan : false });
	await revalidate([getTechAssetsQuery.key]);
	return { success: "Asset added." };
}, "create-tech-asset");

export const deleteTechAssetAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("asset_id") || "");
	if (!id) return { error: "Missing asset" };
	await db.delete(techAssets).where(eq(techAssets.id, id));
	await revalidate([getTechAssetsQuery.key]);
	return { success: "Asset removed." };
}, "delete-tech-asset");

export const toggleTechAssetScanAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("asset_id") || "");
	if (!id) return { error: "Missing asset" };
	const [row] = await db.select().from(techAssets).where(eq(techAssets.id, id)).limit(1);
	if (!row || row.kind !== "site") return { error: "Only sites toggle active scan" };
	await db.update(techAssets).set({ activeScan: !row.activeScan }).where(eq(techAssets.id, id));
	await revalidate([getTechAssetsQuery.key]);
	return { success: row.activeScan ? "Switched to passive." : "Switched to active scan." };
}, "toggle-tech-asset-scan");

/** One-time seed: pull the committed clients.json manifest into tech_assets so
 *  the admin page starts populated; the workflow then reads the DB, not the file. */
export const importClientsJsonAction = formAction(async () => {
	"use server";
	await requireAdmin();
	const { readFile } = await import("node:fs/promises");
	const path = await import("node:path");
	const manifest: { clients: Array<{ slug: string; label: string; repos?: string[]; sites?: { url: string; activeScan?: boolean }[]; infra?: { label: string; cpe: string }[]; basaltCompanyId?: string }> } = JSON.parse(
		await readFile(path.join(process.cwd(), "scripts/security/assets/clients.json"), "utf8"),
	);
	let created = 0;
	for (const c of manifest.clients) {
		if (!c.basaltCompanyId) continue;
		const existing = await db.select({ id: techAssets.id }).from(techAssets).where(eq(techAssets.companyId, c.basaltCompanyId)).limit(1);
		if (existing.length) continue;
		const rows = [
			...(c.repos ?? []).map((name) => ({ companyId: c.basaltCompanyId!, kind: "repo", name })),
			...(c.sites ?? []).map((s) => ({ companyId: c.basaltCompanyId!, kind: "site", name: s.url, activeScan: !!s.activeScan })),
			...(c.infra ?? []).map((i) => ({ companyId: c.basaltCompanyId!, kind: "host", name: i.label, cpe: i.cpe })),
		];
		if (rows.length) {
			await db.insert(techAssets).values(rows);
			created += rows.length;
		}
	}
	await revalidate([getTechAssetsQuery.key]);
	return created ? { success: `Imported ${created} assets from clients.json.` } : { success: "Nothing to import (companies already populated)." };
}, "import-clients-json");

/** One click: spawn fix-PR jobs for up to 5 open repo-scoped findings of a
 *  company, most severe first. Each finding gets its own review + PR (the
 *  per-finding caps and sandbox machinery apply unchanged). Site/infra
 *  findings are skipped — they aren't repo-scoped and need a human. */
export const fixAllOpenFindingsAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const companyId = String(formData.get("company_id") || "");
	if (!companyId) return { error: "Missing company" };
	const sevRank = sql`CASE ${securityFindings.severity} WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;
	const rows = await db
		.select({ id: securityFindings.id, title: securityFindings.title })
		.from(securityFindings)
		.where(
			and(
				eq(securityFindings.companyId, companyId),
				inArray(securityFindings.status, ["new", "open"]),
				notInArray(securityFindings.severity, ["info"]),
				sql`${securityFindings.where} NOT LIKE '%://%' AND ${securityFindings.where} NOT LIKE '%.%'`,
			),
		)
		.orderBy(sevRank, asc(securityFindings.firstSeenAt))
		.limit(5);
	if (!rows.length) return { success: "No open repo-scoped findings to fix." };

	const { createFixRequest } = await import("~/lib/security/finding-fix");
	const { reviewerDeps } = await import("~/lib/reviewer/deps");
	let started = 0;
	const errors: string[] = [];
	for (const r of rows) {
		try {
			await createFixRequest(reviewerDeps(), { kind: "security_finding", findingId: r.id });
			started++;
		} catch (err) {
			errors.push(`${r.title}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	await revalidate([getSecurityFindingsQuery.key]);
	const note = errors.length ? ` ${errors.length} failed: ${errors.join("; ")}` : "";
	return { success: `Started ${started} fix review${started === 1 ? "" : "s"} — PR links appear on each finding as they open.${note}` };
}, "fix-all-open-findings");
