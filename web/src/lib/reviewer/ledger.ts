// The ledger: reviewer_* tables in basalt's Postgres. Upserts everywhere —
// webhook redelivery and /review re-runs hit the same unique keys.
// Ported from BasaltandCompany/reviewer src/ledger.ts — now uses basalt's
// drizzle schema/singleton directly (the separate service's db.ts is gone).
import { and, eq, gte, notLike, sql } from "drizzle-orm";
import { db } from "~/db";
import { companies, entityLinks, pullRequests, reviewerInstallations, reviewerReviews } from "~/db/schema";
import type { Lane } from "./caps";

export type ReviewRow = typeof reviewerReviews.$inferInsert;

export async function upsertInstallation(installationId: number, accountLogin: string) {
	await db
		.insert(reviewerInstallations)
		.values({ installationId, accountLogin })
		.onConflictDoUpdate({ target: reviewerInstallations.installationId, set: { accountLogin } });
}

export async function deleteInstallation(installationId: number) {
	await db.delete(reviewerInstallations).where(eq(reviewerInstallations.installationId, installationId));
}

export async function getInstallation(installationId: number) {
	const [row] = await db.select().from(reviewerInstallations).where(eq(reviewerInstallations.installationId, installationId)).limit(1);
	return row ?? null;
}

/** Resolve an installation by repo owner (org-level webhook payloads omit
 *  the installation block). Approved installations only. */
export async function findInstallationIdByOwner(owner: string): Promise<number | null> {
	const [row] = await db
		.select({ installationId: reviewerInstallations.installationId })
		.from(reviewerInstallations)
		.where(and(eq(reviewerInstallations.accountLogin, owner), eq(reviewerInstallations.approved, true), eq(reviewerInstallations.enabled, true)))
		.limit(1);
	return row?.installationId ?? null;
}

export async function setApproved(installationId: number, approved: boolean) {
	await db.update(reviewerInstallations).set({ approved }).where(eq(reviewerInstallations.installationId, installationId));
}

export async function setEnabled(installationId: number, enabled: boolean) {
	await db.update(reviewerInstallations).set({ enabled }).where(eq(reviewerInstallations.installationId, installationId));
}

export async function setSteward(installationId: number, steward: boolean) {
	await db.update(reviewerInstallations).set({ steward }).where(eq(reviewerInstallations.installationId, installationId));
}

export async function setApprovalsMode(installationId: number, mode: string) {
	await db.update(reviewerInstallations).set({ approvalsMode: mode }).where(eq(reviewerInstallations.installationId, installationId));
}

export async function setCompany(installationId: number, companyId: string | null) {
	await db.update(reviewerInstallations).set({ companyId }).where(eq(reviewerInstallations.installationId, installationId));
}

export async function listInstallations() {
	return db.select().from(reviewerInstallations).orderBy(reviewerInstallations.createdAt);
}

/** Sandbox callbacks survive service restarts: the in-memory pending map is
 *  wiped whenever the auto-stop machine wakes a fresh process, so a job
 *  spawned by the previous process reports to one that never knew it.
 *  The 'spawned' ledger row is the durable record — atomically claim it
 *  (spawned → processing) so a retry and a live process can't both win.
 *  Returns the spawn context, or null when the row is missing/claimed.
 *  (sandboxTaskId doubles as the jobId for deep/fix/audit rows.) */
export async function claimSpawnedJob(jobId: string): Promise<ReviewRow | null> {
	const [claimed] = await db
		.update(reviewerReviews)
		.set({ status: "processing" })
		.where(and(eq(reviewerReviews.sandboxTaskId, jobId), eq(reviewerReviews.status, "spawned")))
		.returning();
	return claimed ?? null;
}

export async function listCompanies() {
	return db.select({ id: companies.id, name: companies.name }).from(companies).orderBy(companies.name);
}

export async function recordReview(row: ReviewRow) {
	const { installationId, prGithubId, commitSha, lane, ...rest } = row;
	const [upserted] = await db
		.insert(reviewerReviews)
		.values({ installationId, prGithubId, commitSha, lane, ...rest })
		.onConflictDoUpdate({
			target: [reviewerReviews.prGithubId, reviewerReviews.commitSha, reviewerReviews.lane],
			set: rest,
		})
		.returning();
	return upserted;
}

function monthStart(): Date {
	const d = new Date();
	d.setUTCDate(1);
	d.setUTCHours(0, 0, 0, 0);
	return d;
}

export type LaneCounts = { fast: number; deep: number; fix: number; approvals: number; audit: number; requests: number };

/** Per-installation usage this calendar month (UTC). */
export async function installCounts(installationId: number): Promise<LaneCounts> {
	const rows = await db
		.select({ lane: reviewerReviews.lane, reviews: sql<number>`count(*)::int`, requests: sql<number>`coalesce(sum(${reviewerReviews.requests}), 0)::int` })
		.from(reviewerReviews)
		.where(and(eq(reviewerReviews.installationId, installationId), gte(reviewerReviews.createdAt, monthStart())))
		.groupBy(reviewerReviews.lane);
	const c: LaneCounts = { fast: 0, deep: 0, fix: 0, approvals: 0, audit: 0, requests: 0 };
	for (const r of rows) {
		if (r.lane === "deep") c.deep = r.reviews;
		else if (r.lane === "fix") c.fix = r.reviews;
		else if (r.lane === "approvals") c.approvals = r.reviews;
		else if (r.lane === "audit") c.audit = r.reviews;
		else c.fast = r.reviews;
		c.requests += r.requests;
	}
	return c;
}

/** Global request count this month across all installations. */
export async function globalRequests(): Promise<number> {
	const [row] = await db
		.select({ requests: sql<number>`coalesce(sum(${reviewerReviews.requests}), 0)::int` })
		.from(reviewerReviews)
		.where(gte(reviewerReviews.createdAt, monthStart()));
	return row?.requests ?? 0;
}

/** Attach the review to basalt's pull_request component (if the mirror has
 *  the PR — the basalt webhook creates it independently of us). */
export async function linkToPullRequest(reviewId: string, repo: string, prNumber: number) {
	const [pr] = await db
		.select({ id: pullRequests.id })
		.from(pullRequests)
		.where(and(eq(pullRequests.repo, repo), eq(pullRequests.number, prNumber)))
		.limit(1);
	if (!pr) return;
	await db
		.insert(entityLinks)
		.values({
			fromKind: "pr_review",
			fromId: reviewId,
			toKind: "pull_request",
			toId: pr.id,
			linkType: "pr",
			createdBy: "agent",
		})
		.onConflictDoNothing();
}

/** Attach a fix-request PR to any entity card (finding, review, PR mirror). */
export async function linkEntity(fromKind: string, fromId: string, toKind: string, toId: string, context?: string) {
	await db
		.insert(entityLinks)
		.values({ fromKind, fromId, toKind, toId, linkType: "fix", createdBy: "agent", context: context ?? null })
		.onConflictDoNothing();
}

/** Recent reviews for the /admin page. */
export async function recentReviews(limit = 20) {
	return db.select().from(reviewerReviews).orderBy(sql`${reviewerReviews.createdAt} desc`).limit(limit);
}

export type FixAttempts = { in24h: number; atSha: number };

/** Steward attempt accounting for one PR: total fix attempts in the last
 *  24h, and attempts against the same head sha (each attempt upserts with a
 *  key of headSha or headSha-rN). */
export async function fixAttempts(repo: string, prNumber: number, headSha: string): Promise<FixAttempts> {
	const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
	const rows = await db
		.select({ sha: reviewerReviews.commitSha })
		.from(reviewerReviews)
		.where(and(eq(reviewerReviews.repo, repo), eq(reviewerReviews.prNumber, prNumber), eq(reviewerReviews.lane, "fix"), gte(reviewerReviews.createdAt, dayAgo), notLike(reviewerReviews.status, "skipped%")));
	return {
		in24h: rows.length,
		atSha: rows.filter((r) => r.sha === headSha || r.sha.startsWith(`${headSha}-r`)).length,
	};
}

/** Has this PR already recorded a fix-lane row with this status (comment-once dedupe). */
export async function hasFixStatus(repo: string, prNumber: number, status: string): Promise<boolean> {
	const [row] = await db
		.select({ id: reviewerReviews.id })
		.from(reviewerReviews)
		.where(and(eq(reviewerReviews.repo, repo), eq(reviewerReviews.prNumber, prNumber), eq(reviewerReviews.lane, "fix"), eq(reviewerReviews.status, status)))
		.limit(1);
	return !!row;
}

export type { Lane };
