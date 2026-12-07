// Saved searches — Prospeo /search-person rails that bypass the funnel stages:
// the filter payload IS the qualification, so every hit lands straight on the
// board as a candidate person row (stage=candidate, icpApproved=false — the
// human fit gate decides; MAPP/KnowledgeNet funnels stay the certain-ICP paths).
// Credits: 1 per 25-result page (Prospeo dedupes identical pages free for 30d).
// Reveal (email/phone) stays a manual per-card action — see prospeoRevealPerson.
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "~/db";
import { outreachProspects, savedSearches, type SavedSearch } from "~/db/schema";
import { cleanName, prospeoConfigured, throttle } from "./enrich-prospeo";

const DAY_MS = 24 * 60 * 60 * 1000;

// ── Seeding (lazy, idempotent) ─────────────────────────────────────
// The three searches mirror Collin's Sales Navigator saved searches:
// Director/VP/CXO/Owner at 51-1,000-employee US manufacturers, one per keyword
// + industry pair. Industry enum values resolve through the FREE
// /search-suggestions endpoint (same rails as the funnel) so drift never 400s.

/** Exact Prospeo location string for the United States, cached per process. */
let usPromise: Promise<string> | null = null;
export function unitedStatesLocation(): Promise<string> {
	usPromise ??= (async () => {
		try {
			const r = await fetch("https://api.prospeo.io/search-suggestions", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-KEY": process.env.PROSPEO_API_KEY! },
				body: JSON.stringify({ location_search: "united states" }),
				signal: AbortSignal.timeout(10_000),
			});
			if (r.ok) {
				const d = (await r.json()) as { location_suggestions?: { name: string; type: string }[] };
				const hit = d.location_suggestions?.find((l) => l.type === "COUNTRY" && /united states/i.test(l.name))?.name;
				if (hit) return hit;
			}
		} catch { /* fall through to the documented pattern */ }
		return "United States";
	})();
	return usPromise;
}

const SENIORITIES = ["Founder/Owner", "C-Suite", "Vice President", "Director"];
const HEADCOUNT = ["51-200", "201-500", "501-1000"];

/** One saved search's filter payload. Exported — the seed builder and
 *  live-filter checks share it. */
export async function searchFilters(keyword: string, industries: string[]): Promise<Record<string, unknown>> {
	return {
		person_job_title: { include: [keyword], match_mode: "CONTAINS" },
		person_seniority: { include: SENIORITIES },
		company_location_search: { include: [await unitedStatesLocation()] },
		company_headcount_range: HEADCOUNT,
		company_industry: { include: industries },
	};
}

const SEEDS: { name: string; keyword: string; industries: string[] }[] = [
	{ name: "Injection Molding", keyword: "injection molding", industries: ["Plastics Manufacturing", "Plastics and Rubber Product Manufacturing"] },
	{ name: "Machine Shop", keyword: "machine shop", industries: ["Manufacturing", "Machinery Manufacturing"] },
	{ name: "Aerospace Supplier", keyword: "aerospace supplier", industries: ["Aviation and Aerospace Component Manufacturing", "Defense and Space Manufacturing", "Manufacturing"] },
];

/** Insert the three seeded searches by name; never touches existing rows. */
export async function ensureSavedSearches(): Promise<void> {
	for (const seed of SEEDS) {
		await db
			.insert(savedSearches)
			.values({ name: seed.name, filters: await searchFilters(seed.keyword, seed.industries) })
			.onConflictDoNothing({ target: savedSearches.name });
	}
}

// ── Hit → person row ────────────────────────────────────────────────

/** Same normalization the funnel uses for pull evidence ("indiana" → "IN"). */
export function normRegion(s: unknown): string {
	const t = (typeof s === "string" ? s : "").trim().toLowerCase();
	if (!t) return "unknown";
	return t === "in" || t === "indiana" ? "IN" : t.toUpperCase().slice(0, 2);
}

/** Prospeo revenue_range → "$10–$70M"; null when absent (band stays "unknown"). */
export function revenueBandLabel(rev: unknown): string | null {
	const r = (rev ?? {}) as { min?: unknown; max?: unknown };
	const min = typeof r.min === "number" ? r.min : null;
	const max = typeof r.max === "number" ? r.max : null;
	if (min === null && max === null) return null;
	const m = 1_000_000;
	const f = (n: number) => `$${Math.round(n / m)}M`;
	if (min !== null && max !== null) return `${f(min)}–${f(max)}`;
	return min !== null ? `${f(min)}+` : `≤${f(max!)}`;
}

export type SearchPersonHit = { person: Record<string, unknown>; company: Record<string, unknown> | null };

/** The dedup identity of one hit: prospeo id → linkedin → company+name.
 *  Pure — the three keys may be null, so dedup lives in code, not an index. */
export function hitKeys(hit: SearchPersonHit): { personId: string | null; linkedin: string | null; name: string; company: string } {
	const { person, company } = hit;
	return {
		personId: typeof person.person_id === "string" && person.person_id ? person.person_id : null,
		linkedin: typeof person.linkedin_url === "string" && person.linkedin_url ? person.linkedin_url : null,
		name: (typeof person.full_name === "string" ? person.full_name : "").trim(),
		company: (typeof company?.name === "string" ? company.name : "").trim(),
	};
}

/** One hit → the candidate person row it would insert. Pure — exported for
 *  tests: every free firmographic point the search hit carries gets stamped
 *  (region, revenue band), and the row arrives as an UNAPPROVED candidate —
 *  the human fit gate owns promotion. null = unusable (no identity at all). */
export function hitToRow(searchName: string, hit: SearchPersonHit): typeof outreachProspects.$inferInsert | null {
	const k = hitKeys(hit);
	if (!k.name && !k.linkedin) return null;
	return {
		company: k.company || k.name || "Unknown",
		contactName: k.name || null,
		title: (typeof hit.person.current_job_title === "string" && hit.person.current_job_title) || null,
		linkedinUrl: k.linkedin,
		prospeoPersonId: k.personId,
		stage: "candidate",
		icpApproved: false,
		region: normRegion((hit.company?.location as { state?: unknown } | null | undefined)?.state),
		revenueBand: revenueBandLabel(hit.company?.revenue_range) ?? "unknown",
		sourceNote: `saved-search:${searchName} ${new Date().toISOString().slice(0, 10)}`,
	};
}

/** One search's hits → candidate person rows. Dedup in code (any of the three
 *  identity keys may be null, so no unique index): prospeo id → linkedin →
 *  company+name. Unusable rows count as duplicates (nothing to make). */
export async function importHits(
	searchName: string,
	hits: SearchPersonHit[],
): Promise<{ imported: number; duplicated: number }> {
	let imported = 0;
	let duplicated = 0;
	for (const hit of hits) {
		const k = hitKeys(hit);
		if (!k.name && !k.linkedin) {
			duplicated++;
			continue;
		}
		const keys = [];
		if (k.personId) keys.push(eq(outreachProspects.prospeoPersonId, k.personId));
		if (k.linkedin) keys.push(eq(outreachProspects.linkedinUrl, k.linkedin));
		if (k.name && k.company) {
			keys.push(
				and(
					sql`lower(${outreachProspects.company}) = ${k.company.toLowerCase()}`,
					sql`lower(coalesce(${outreachProspects.contactName}, '')) = ${k.name.toLowerCase()}`,
				),
			);
		} else if (k.name) {
			// name-only hit (no employer on file) — identity is the bare name;
			// keys must never be empty or or() yields no filter and ANY row matches
			keys.push(sql`lower(coalesce(${outreachProspects.contactName}, '')) = ${k.name.toLowerCase()}`);
		}
		const existing = await db.select({ id: outreachProspects.id }).from(outreachProspects).where(or(...keys)).limit(1);
		if (existing.length > 0) {
			duplicated++;
			continue;
		}
		await db.insert(outreachProspects).values(hitToRow(searchName, hit)!);
		imported++;
	}
	return { imported, duplicated };
}

// ── Drivers ─────────────────────────────────────────────────────────

export type SavedSearchRun = { imported: number; duplicated: number; credits: number; nextPage: number; error?: string };

/** One /search-person page body → hits + pagination facts. Pure — exported
 *  for tests. totalPage 0 when the API didn't say. */
export function parsePersonPage(body: string): { hits: SearchPersonHit[]; free: boolean; totalPage: number } {
	const d = JSON.parse(body) as {
		results?: SearchPersonHit[];
		pagination?: { total_page?: number };
		free?: boolean;
	};
	return { hits: d.results ?? [], free: Boolean(d.free), totalPage: d.pagination?.total_page ?? 0 };
}

/** One search: paginate /search-person from the row's cursor (next_page),
 *  import every hit, and say where the next run should start (wraps to 1
 *  once the result set is exhausted). */
export async function runSavedSearch(search: SavedSearch): Promise<SavedSearchRun> {
	if (!prospeoConfigured())
		return { imported: 0, duplicated: 0, credits: 0, nextPage: search.nextPage, error: "PROSPEO_API_KEY not set" };
	let credits = 0;
	let pulled = 0;
	let exhausted = false;
	const hits: SearchPersonHit[] = [];
	for (let page = search.nextPage; pulled < search.maxPages; page++, pulled++) {
		await throttle("search");
		const r = await fetch("https://api.prospeo.io/search-person", {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-KEY": process.env.PROSPEO_API_KEY! },
			body: JSON.stringify({ page, filters: search.filters }),
		});
		const body = await r.text();
		if (r.status === 400) {
			const d = JSON.parse(body || "{}") as { error_code?: string; filter_error?: string };
			if (d.error_code === "NO_RESULTS") {
				exhausted = true;
				break;
			}
			throw new Error(`prospeo search-person: ${d.error_code ?? "bad request"}${d.filter_error ? ` — ${d.filter_error}` : ""}`);
		}
		if (!r.ok) throw new Error(`prospeo search-person HTTP ${r.status}: ${body.slice(0, 120)}`);
		const { hits: rows, free, totalPage } = parsePersonPage(body);
		if (!free) credits++; // an identical page served within 30 days is free
		hits.push(...rows);
		if (rows.length === 0 || (totalPage > 0 && page >= totalPage)) {
			exhausted = true;
			break;
		}
	}
	const res = await importHits(search.name, hits);
	return { ...res, credits, nextPage: exhausted ? 1 : search.nextPage + pulled };
}

/** Scheduler entry: every enabled search whose interval elapsed. Each run is
 *  atomic-claimed first so a scheduler tick and a Run-now click can never pay
 *  for the same search twice. Errors are recorded on the row (last_result),
 *  never thrown — one bad filter must not starve the others. */
export async function runSavedSearches(): Promise<{ ran: number }> {
	await ensureSavedSearches();
	const rows = await db.select().from(savedSearches).where(eq(savedSearches.enabled, true));
	let ran = 0;
	for (const search of rows) {
		if (search.lastRunAt && Date.now() - search.lastRunAt.getTime() < search.intervalDays * DAY_MS) continue;
		const claimed = await claimSavedSearch(search.id);
		if (!claimed) continue; // another tick or a Run-now is already on it
		await runAndRecord(claimed);
		ran++;
	}
	return { ran };
}

// a full run is <1 min (4 throttled pages); 10 min is the crash-release window
const STALE_CLAIM_MS = 10 * 60_000;

/** Atomic claim on one search: UPDATE ... WHERE claimable ... RETURNING, so
 *  exactly one caller wins no matter how many ask. Returns null when someone
 *  else holds it (or a crashed run's claim is still fresh). */
export async function claimSavedSearch(id: string): Promise<SavedSearch | null> {
	const claimed = await db
		.update(savedSearches)
		.set({ claimedAt: new Date() })
		.where(
			and(
				eq(savedSearches.id, id),
				or(isNull(savedSearches.claimedAt), lt(savedSearches.claimedAt, new Date(Date.now() - STALE_CLAIM_MS))),
			),
		)
		.returning();
	return claimed[0] ?? null;
}

/** Run one search and persist the outcome (cursor, counters, errors). Shared
 *  by the scheduler and the admin Run-now button. */
export async function runAndRecord(search: SavedSearch): Promise<SavedSearchRun> {
	let run: SavedSearchRun;
	try {
		run = await runSavedSearch(search);
	} catch (e) {
		run = { imported: 0, duplicated: 0, credits: 0, nextPage: search.nextPage, error: e instanceof Error ? e.message : "unknown error" };
	}
	await db
		.update(savedSearches)
		.set({
			lastRunAt: new Date(),
			lastResult: run.error
				? `error: ${run.error}`
				: `${run.imported} imported · ${run.duplicated} dup · ${run.credits} credits`,
			nextPage: run.nextPage,
			claimedAt: null, // release the in-flight lock
		})
		.where(eq(savedSearches.id, search.id));
	return run;
}
