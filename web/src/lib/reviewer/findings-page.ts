// Public finding result pages (/f/:id?t=<hmac>) — the data layer.
// Un-logged-in by design: the token is derived from the webhook secret
// (HMAC of the finding id), so links are unguessable and revocable only
// by rotation. Pages disclose the finding's own evidence and nothing else.
import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { query } from "@solidjs/router";
import { db } from "~/db";
import { fixRequests, reviewerFindings } from "~/db/schema";
import { reviewerDeps } from "~/lib/reviewer/deps";
import { verifyFindingToken } from "~/lib/reviewer/audit";

export type FindingPageData = {
	finding: typeof reviewerFindings.$inferSelect;
	canRequestFix: boolean;
	fixCap: number;
	fixCapReached: boolean;
	fixRequest: { status: string; prUrl: string | null; error: string | null } | null;
};

function monthStartUtc(): Date {
	const d = new Date();
	d.setUTCDate(1);
	d.setUTCHours(0, 0, 0, 0);
	return d;
}

export const getFindingPageQuery = query(async (id: string, token: string): Promise<FindingPageData | null> => {
	"use server";
	let env;
	try {
		env = reviewerDeps().env;
	} catch {
		return null; // reviewer not configured — no pages
	}
	if (!id || !verifyFindingToken(env.webhookSecret, id, token)) return null;
	const [finding] = await db.select().from(reviewerFindings).where(eq(reviewerFindings.id, id)).limit(1);
	if (!finding) return null;

	const [used] = await db
		.select({ n: sql<number>`count(*)::int` })
		.from(fixRequests)
		.where(and(eq(fixRequests.installationId, finding.installationId), isNotNull(fixRequests.reviewerFindingId), gte(fixRequests.createdAt, monthStartUtc())));
	const fixCap = env.installMonthlyFixRequests;
	const fixCapReached = (used?.n ?? 0) >= fixCap;
	const [latestFix] = await db
		.select({ status: fixRequests.status, prUrl: fixRequests.prUrl, error: fixRequests.error })
		.from(fixRequests)
		.where(eq(fixRequests.reviewerFindingId, finding.id))
		.orderBy(desc(fixRequests.createdAt))
		.limit(1);

	const requestable = finding.status === "open" || finding.status === "proven";
	return {
		finding,
		canRequestFix: requestable && !fixCapReached && !latestFix?.prUrl,
		fixCap,
		fixCapReached,
		fixRequest: latestFix ?? null,
	};
}, "finding-page");
