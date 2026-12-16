import { query, formAction, revalidate } from "@solidjs/router";
import { redirect } from "@solidjs/web";
import { eq, and, gte, lte, desc, sql } from "drizzle-orm";
import { getTableColumns } from "drizzle-orm";
import { getCurrentUser, signIn } from "./session";
import { requireAdmin } from "./admin-session";
import { supabaseAdmin, supabaseService } from "./supabase";
import { db } from "~/db";
import {
	projects,
	companies,
	timeEntries,
	deliverables,
	deliverableUpdates,
	timer,
	quotes,
	quoteItems,
} from "~/db/schema";
import type { Project, EngagementType, ProjectStatus } from "~/db/schema";
import { resolveId, shortIdsFor } from "~/lib/short-id";

// ── Auth ──────────────────────────────────────────────────────────

export const getUserQuery = query(async () => {
	"use server";
	return getCurrentUser();
}, "user");

export const loginAction = formAction(async (formData: FormData) => {
	"use server";
	const email = String(formData.get("email"));
	const password = String(formData.get("password"));
	const result = await signIn(email, password);
	if (result.error) return { error: result.error };
	throw redirect("/admin");
}, "login");

// Password reset origin for Supabase recovery redirect_to (must be on the
// dashboard's Redirect Allow-list or GoTrue falls back to the Site URL).
const SITE_URL = process.env.PUBLIC_SITE_URL?.replace(/\/$/, "") ?? "https://basalt.ac";

export const adminForgotPasswordAction = formAction(async (formData: FormData) => {
	"use server";
	const email = String(formData.get("email") || "").trim().toLowerCase();
	// Always claim success — the response must not reveal whether the account exists.
	try {
		await supabaseAdmin().auth.resetPasswordForEmail(email, {
			redirectTo: `${SITE_URL}/admin/reset-password`,
		});
	} catch {
		// A timed-out send must not leak infra detail into the UI.
	}
	return { error: null };
}, "admin-forgot-password");

export const adminResetPasswordAction = formAction(async (formData: FormData) => {
	"use server";
	// Two recovery-token shapes: implicit-flow access_token (fragment) or
	// PKCE token_hash (query param). No token = change-password while logged in.
	const accessToken = String(formData.get("access_token") || "");
	const tokenHash = String(formData.get("token_hash") || "");
	const password = String(formData.get("password") || "");
	if (password.length < 6) return { error: "Password must be at least 6 characters." };

	let user: { id: string; email?: string } | null = null;
	try {
		if (accessToken) {
			const { data, error } = await supabaseAdmin().auth.getUser(accessToken);
			if (!error) user = data.user;
		} else if (tokenHash) {
			const { data, error } = await supabaseAdmin().auth.verifyOtp({
				token_hash: tokenHash,
				type: "recovery",
			});
			if (!error) user = data.user;
		} else {
			const current = await getCurrentUser();
			if (current) user = { id: current.id, email: current.email };
		}
	} catch {
		// Supabase timeout → treated as an invalid link below.
	}
	if (!user?.email)
		return { error: "This reset link is invalid or has expired. Request a new one." };

	const { error } = await supabaseService().auth.admin.updateUserById(user.id, { password });
	if (error) return { error: `Could not update password: ${error.message}` };

	// Fresh sign-in with the new password instead of reusing recovery-session
	// tokens — password changes can revoke refresh tokens, and this refreshes
	// the mc-* cookies either way.
	const result = await signIn(user.email, password);
	if (result.error) return { error: result.error };
	throw redirect("/admin");
}, "admin-reset-password");

// ── Auth guard (shared; role-based — see lib/admin-session.ts) ─────────

// ── Projects ──────────────────────────────────────────────────────

export const getProjectsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const rows = await db
		.select({
			...getTableColumns(projects),
			companyName: companies.name,
		})
		.from(projects)
		.innerJoin(companies, eq(companies.id, projects.companyId))
		.orderBy(desc(projects.createdAt));
	const sidMap = await shortIdsFor("project", rows.map((p) => p.id));
	return rows.map((p) => ({ ...p, shortId: sidMap.get(p.id) ?? p.id }));
}, "projects");

export const getProjectQuery = query(async (id: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", id);
	if (!rid) throw redirect("/admin/projects");
	const [row] = await db
		.select({
			...getTableColumns(projects),
			companyName: companies.name,
		})
		.from(projects)
		.innerJoin(companies, eq(companies.id, projects.companyId))
		.where(eq(projects.id, rid))
		.limit(1);
	if (!row) throw redirect("/admin/projects");
	const sidMap = await shortIdsFor("project", [row.id]);
	return { ...row, shortId: sidMap.get(row.id) ?? row.id };
}, "project");

export const createProjectAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const name = String(formData.get("name") || "").trim();
	if (!name) return { error: "Project name is required." };
	const companyId = String(formData.get("company_id") || "");
	if (!companyId) return { error: "Company is required." };
	const type = String(formData.get("engagement_type")) as EngagementType;
	await db.insert(projects).values({
		name,
		companyId,
		engagementType: type,
		hourlyRate: Number(formData.get("hourly_rate") || 0),
		fixedPrice: type === "project" ? Number(formData.get("fixed_price") || 0) : null,
		monthlyCapHours:
			type === "retainer" && formData.get("monthly_cap_hours")
				? Number(formData.get("monthly_cap_hours"))
				: null,
		status: "active",
		startDate: dateOrNull(formData.get("start_date")),
		endDate: dateOrNull(formData.get("end_date")),
		notes: String(formData.get("notes") || ""),
	});
	throw redirect("/admin/projects");
}, "createProject");

// "" or missing → null; keeps nullable date inputs clearing cleanly
export function dateOrNull(v: FormDataEntryValue | null): string | null {
	const s = String(v || "").trim();
	return s || null;
}

export const updateProjectAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id") || "");
	if (!id) return { error: "Project id is required." };
	const rid = await resolveId("project", id);
	if (!rid) return { error: "Project id is required." };
	// Partial update: only FormData-present fields change, so the header
	// status select (id+status) and the full edit dialog share this action.
	const values: Partial<typeof projects.$inferInsert> = {};
	if (formData.has("name")) {
		const name = String(formData.get("name") || "").trim();
		if (!name) return { error: "Project name is required." };
		values.name = name;
	}
	if (formData.has("company_id")) {
		const companyId = String(formData.get("company_id") || "");
		if (!companyId) return { error: "Company is required." };
		values.companyId = companyId;
	}
	if (formData.has("engagement_type")) values.engagementType = String(formData.get("engagement_type")) as EngagementType;
	if (formData.has("hourly_rate")) values.hourlyRate = Number(formData.get("hourly_rate") || 0);
	if (formData.has("fixed_price")) values.fixedPrice = Number(formData.get("fixed_price") || 0);
	if (formData.has("monthly_cap_hours")) {
		const cap = String(formData.get("monthly_cap_hours") || "").trim();
		values.monthlyCapHours = cap ? Number(cap) : null;
	}
	if (formData.has("status")) values.status = String(formData.get("status")) as ProjectStatus;
	if (formData.has("start_date")) values.startDate = dateOrNull(formData.get("start_date"));
	if (formData.has("end_date")) values.endDate = dateOrNull(formData.get("end_date"));
	if (formData.has("notes")) values.notes = String(formData.get("notes") || "");
	if (values.startDate && values.endDate && values.endDate < values.startDate) {
		return { error: "End date must be after start date." };
	}
	await db.update(projects).set(values).where(eq(projects.id, rid));
	await revalidate([getProjectQuery.key, getProjectsQuery.key]);
	return { success: "Saved." };
}, "updateProject");

// ── Time entries ──────────────────────────────────────────────────

function monthRange() {
	const now = new Date();
	return {
		start: new Date(now.getFullYear(), now.getMonth(), 1),
		end: now,
	};
}

function weekRange() {
	const now = new Date();
	const day = now.getDay();
	const monday = new Date(now);
	monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
	return { start: monday, end: now };
}

export const getDashboardQuery = query(async () => {
	"use server";
	await requireAdmin();

	const week = weekRange();
	const month = monthRange();

	const [activeProjects, recentRows, weekRows, monthRows] = await Promise.all([
		db
			.select({ ...getTableColumns(projects), companyName: companies.name })
			.from(projects)
			.innerJoin(companies, eq(companies.id, projects.companyId))
			.where(eq(projects.status, "active"))
			.orderBy(desc(projects.createdAt)),
		db
			.select({
				...getTableColumns(timeEntries),
				projectName: projects.name,
				companyName: companies.name,
			})
			.from(timeEntries)
			.innerJoin(projects, eq(projects.id, timeEntries.projectId))
			.innerJoin(companies, eq(companies.id, projects.companyId))
			.orderBy(desc(timeEntries.entryDate))
			.limit(10),
		db
			.select({ hours: timeEntries.hours })
			.from(timeEntries)
			.where(and(gte(timeEntries.entryDate, week.start), lte(timeEntries.entryDate, week.end))),
		db
			.select({ hours: timeEntries.hours })
			.from(timeEntries)
			.where(and(gte(timeEntries.entryDate, month.start), lte(timeEntries.entryDate, month.end))),
	]);

	// Short ids for the recent-entries project links.
	const entrySidMap = await shortIdsFor("project", recentRows.map((e) => e.projectId));
	const weekTotal = weekRows.reduce((s, e) => s + e.hours, 0);
	const monthTotal = monthRows.reduce((s, e) => s + e.hours, 0);

	// Retainer cap usage for this month
	const retainerProjects = activeProjects.filter(
		(p) => p.engagementType === "retainer" && p.monthlyCapHours,
	);
	const caps = await Promise.all(
		retainerProjects.map(async (p) => {
			const rows = await db
				.select({ hours: timeEntries.hours })
				.from(timeEntries)
				.where(
					and(
						eq(timeEntries.projectId, p.id),
						gte(timeEntries.entryDate, month.start),
						lte(timeEntries.entryDate, month.end),
					),
				);
			return {
				project_id: p.id,
				project_name: p.name,
				cap: p.monthlyCapHours!,
				used: rows.reduce((s, e) => s + e.hours, 0),
			};
		}),
	);

	return {
		projects: activeProjects,
		weekTotal,
		monthTotal,
	entries: recentRows.map((e) => ({ ...e, shortId: entrySidMap.get(e.projectId) ?? e.projectId })),
		caps,
	};
}, "dashboard");

export const getProjectEntriesQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rid = await resolveId("project", projectId);
	if (!rid) return [];
	return db
		.select()
		.from(timeEntries)
		.where(eq(timeEntries.projectId, rid))
		.orderBy(desc(timeEntries.entryDate));
}, "project-entries");

function refererFromFormData(formData: FormData) {
	const ref = formData.get("_referer");
	if (ref) return String(ref);
	return "/";
}

/** A crafted quote_item_id must not attribute hours to another project's part */
async function resolveQuoteItemId(projectId: string, formData: FormData): Promise<string | null> {
	const id = String(formData.get("quote_item_id") || "") || null;
	// a crafted non-UUID string would make the id comparison throw a Postgres
	// syntax error — treat it as unlinked before it reaches the query
	if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
	const [owned] = await db
		.select({ id: quoteItems.id })
		.from(quoteItems)
		.innerJoin(quotes, eq(quotes.id, quoteItems.quoteId))
		.where(and(eq(quoteItems.id, id), eq(quotes.projectId, projectId)))
		.limit(1);
	return owned ? id : null;
}

export const createTimeEntryAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const projectId = String(formData.get("project_id"));
	await db.insert(timeEntries).values({
		projectId,
		// optional deliverable link — empty select → unlinked hours
		deliverableId: String(formData.get("deliverable_id") || "") || null,
		// optional quote line item link ("part" of the quote) — empty select → unlinked
		quoteItemId: await resolveQuoteItemId(projectId, formData),
		entryDate: new Date(String(formData.get("entry_date"))),
		hours: Number(formData.get("hours")),
		description: String(formData.get("description")),
		billable: formData.get("billable") === "on",
	});
	throw redirect(refererFromFormData(formData));
}, "createTimeEntry");

export const deleteTimeEntryAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(formData.get("id"));
	try {
		await db.delete(timeEntries).where(eq(timeEntries.id, id));
		return { success: "Entry deleted." };
	} catch (e) {
		return { error: e instanceof Error ? e.message : "Failed to delete entry." };
	}
}, "deleteTimeEntry");

// ── Timer ─────────────────────────────────────────────────────────

export const getTimerQuery = query(async () => {
	"use server";
	await requireAdmin();
	const [row] = await db
		.select({
			...getTableColumns(timer),
			projectName: projects.name,
			companyName: companies.name,
		})
		.from(timer)
		.innerJoin(projects, eq(projects.id, timer.projectId))
		.innerJoin(companies, eq(companies.id, projects.companyId))
		.limit(1);
	return row ?? null;
}, "timer");

export const startTimerAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const projectId = String(formData.get("project_id"));
	if (!projectId) return { error: "Pick a project first." };
	try {
		await db.insert(timer).values({
			id: 1,
			projectId,
			description: String(formData.get("description") || ""),
		});
	} catch {
		// singleton PK collision = a timer is already running; never clobber it
		return { error: "A timer is already running." };
	}
	revalidate(getTimerQuery.key);
	throw redirect(refererFromFormData(formData));
}, "startTimer");

export const stopTimerAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	const [t] = await db.select().from(timer).limit(1);
	if (!t) return { error: "No timer running." };
	const hours =
		Math.round(((Date.now() - t.startedAt.getTime()) / 3_600_000) * 100) / 100;
	await db.transaction(async (tx) => {
		await tx.insert(timeEntries).values({
			projectId: t.projectId,
			entryDate: t.startedAt,
			hours,
			description: t.description,
			billable: true,
		});
		await tx.delete(timer);
	});
	revalidate(getTimerQuery.key);
	revalidate(getDashboardQuery.key);
	throw redirect(refererFromFormData(formData));
}, "stopTimer");

export const discardTimerAction = formAction(async (formData: FormData) => {
	"use server";
	await requireAdmin();
	await db.delete(timer);
	revalidate(getTimerQuery.key);
	throw redirect(refererFromFormData(formData));
}, "discardTimer");
