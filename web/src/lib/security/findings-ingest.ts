// Security findings ingestion — POST /api/security/findings from the weekly
// scan workflow (moved from BasaltandCompany/security-review). Upserts by
// (companyId, fingerprint); week-over-week NEW/STILL-OPEN/FIXED deltas are
// derived here instead of the runner's state file.
import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "~/db";
import { securityFindings, type SecurityFindingStatus } from "~/db/schema";

export type IngestFinding = {
	fingerprint: string;
	source: string; // deps | secrets | sast | rls | web | infra | gh
	severity: string;
	title: string;
	where: string;
	detail: string;
	fix: string;
};

export type FindingsPayload = {
	client: { slug: string; label: string; basaltCompanyId: string | null };
	date: string; // YYYY-MM-DD (the scan's Monday)
	findings: IngestFinding[];
	failures?: string[];
};

const LIVE_STATUSES: SecurityFindingStatus[] = ["new", "open"];

/** Pure status transition for one fingerprint seen again in a scan.
 *  Human decisions (accepted / false_positive) are sticky; fixed flips back
 *  to open (a regression); new/open stay. */
export function nextFindingStatus(existing: SecurityFindingStatus | null): SecurityFindingStatus {
	if (!existing) return "new";
	if (existing === "fixed") return "open";
	return existing;
}

/** Ingest one workflow POST. Missing basaltCompanyId → politely skipped
 *  (same rule deliver.ts uses for portal delivery). */
export async function ingestFindings(payload: FindingsPayload): Promise<{ skipped: boolean; companyId?: string; upserted?: number; resolved?: number }> {
	const companyId = payload.client.basaltCompanyId;
	if (!companyId) return { skipped: true };

	// batchStart = the newest lastSeenAt before this POST; anything still
	// live and older than the batch was absent from this scan → fixed.
	const batchStart = new Date();
	let upserted = 0;
	for (const f of payload.findings) {
		const values = {
			companyId,
			weekOf: payload.date,
			tool: f.source,
			severity: f.severity,
			fingerprint: f.fingerprint,
			title: f.title,
			detail: f.detail ?? "",
			fixText: f.fix ?? "",
			where: f.where ?? "",
			kev: f.title.includes("ACTIVELY EXPLOITED"),
		};
		const [existing] = await db
			.select({ id: securityFindings.id, status: securityFindings.status })
			.from(securityFindings)
			.where(and(eq(securityFindings.companyId, companyId), eq(securityFindings.fingerprint, f.fingerprint)))
			.limit(1);
		if (existing) {
			await db
				.update(securityFindings)
				.set({ ...values, status: nextFindingStatus(existing.status as SecurityFindingStatus), lastSeenAt: batchStart })
				.where(eq(securityFindings.id, existing.id));
		} else {
			await db.insert(securityFindings).values({ ...values, status: "new", firstSeenAt: batchStart, lastSeenAt: batchStart });
		}
		upserted++;
	}

	// findings this company had live but that didn't reappear → fixed
	const resolved = await db
		.update(securityFindings)
		.set({ status: "fixed", resolvedAt: batchStart })
		.where(
			and(
				eq(securityFindings.companyId, companyId),
				inArray(securityFindings.status, LIVE_STATUSES),
				lt(securityFindings.lastSeenAt, batchStart),
			),
		)
		.returning({ id: securityFindings.id });
	return { skipped: false, companyId, upserted, resolved: resolved.length };
}
