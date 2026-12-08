// Saved-search sourcing tests (bun test src/lib/saved-searches.test.ts) — the
// pure halves: hit → candidate row mapping (with the free ICP stamping), dedup
// identity keys, page parsing, and the credit-metered reveal mapping. Fixtures
// mirror Prospeo's raw response shapes (results[].person + results[].company).
import { test, beforeEach } from "bun:test";
import assert from "node:assert/strict";
import {
	hitKeys,
	hitToRow,
	normRegion,
	parsePersonPage,
	revenueBandLabel,
	type SearchPersonHit,
} from "./saved-searches";
import { _resetThrottle, prospeoRevealPerson } from "./enrich-prospeo";

// the reveal guard reads this at call time — set it so CI (no key) takes the
// mocked-fetch path too; no real request ever leaves the process
process.env.PROSPEO_API_KEY ??= "test-key";
const person = (over: Record<string, unknown> = {}) => ({
	person_id: "66f745841665155f554e5f12",
	full_name: "Brett Mathews",
	current_job_title: "Director of Operations",
	linkedin_url: "https://www.linkedin.com/in/brett-mathews",
	...over,
});

const company = (over: Record<string, unknown> = {}) => ({
	name: "Smoke Plastics LLC",
	location: { city: "Indianapolis", state: "Indiana" },
	employee_count: 80,
	revenue_range: { min: 12_000_000, max: 48_000_000 },
	...over,
});

// ── hit → row mapping ──────────────────────────────────────────────

test("hitToRow stamps the free ICP fields and arrives as an unapproved candidate", () => {
	const row = hitToRow("Injection Molding", { person: person(), company: company() });
	assert.ok(row);
	assert.equal(row.company, "Smoke Plastics LLC");
	assert.equal(row.contactName, "Brett Mathews");
	assert.equal(row.title, "Director of Operations");
	assert.equal(row.prospeoPersonId, "66f745841665155f554e5f12");
	assert.equal(row.linkedinUrl, "https://www.linkedin.com/in/brett-mathews");
	// free firmographics: state normalized, revenue band formatted from the range
	assert.equal(row.region, "IN");
	assert.equal(row.revenueBand, "$12M–$48M");
	// NOT auto-approved ICP — the human fit gate owns that
	assert.equal(row.stage, "candidate");
	assert.equal(row.icpApproved, false);
	assert.match(row.sourceNote!, /^saved-search:Injection Molding \d{4}-\d{2}-\d{2}$/);
});

test("hitToRow: identity-less hits are null; company-less hits fall back to the person", () => {
	assert.equal(hitToRow("X", { person: { full_name: "" }, company: null }), null);
	const row = hitToRow("X", { person: person({ linkedin_url: "https://www.linkedin.com/in/solo", person_id: null }), company: null });
	assert.ok(row);
	assert.equal(row.company, "Brett Mathews");
	assert.equal(row.linkedinUrl, "https://www.linkedin.com/in/solo");
	assert.equal(row.region, "unknown");
	assert.equal(row.revenueBand, "unknown");
});

test("hitKeys: prospeo id, linkedin, and company+name are all identity keys", () => {
	const full = hitKeys({ person: person(), company: company() });
	assert.equal(full.personId, "66f745841665155f554e5f12");
	assert.equal(full.linkedin, "https://www.linkedin.com/in/brett-mathews");
	assert.equal(full.company, "Smoke Plastics LLC");
	const sparse = hitKeys({ person: { full_name: " Jo Smi th " }, company: { name: " Acme Corp " } });
	assert.equal(sparse.personId, null);
	assert.equal(sparse.linkedin, null);
	assert.equal(sparse.name, "Jo Smi th"); // trimmed
	assert.equal(sparse.company, "Acme Corp");
});

// ── free ICP stamping ──────────────────────────────────────────────

test("revenueBandLabel formats ranges and tolerates one-sided/absent data", () => {
	assert.equal(revenueBandLabel({ min: 10_000_000, max: 70_000_000 }), "$10M–$70M");
	assert.equal(revenueBandLabel({ min: 5_000_000, max: null }), "$5M+");
	assert.equal(revenueBandLabel({ min: null, max: 30_000_000 }), "≤$30M");
	assert.equal(revenueBandLabel({}), null);
	assert.equal(revenueBandLabel(null), null);
	assert.equal(revenueBandLabel("nonsense"), null);
});

test("normRegion matches the funnel's state vocabulary", () => {
	assert.equal(normRegion("Indiana"), "IN");
	assert.equal(normRegion("in"), "IN");
	assert.equal(normRegion("OH"), "OH");
	assert.equal(normRegion(""), "unknown");
	assert.equal(normRegion(undefined), "unknown");
	assert.equal(normRegion(null), "unknown");
});

// ── page parsing (pagination stop conditions) ──────────────────────

test("parsePersonPage: hits, free-dedup flag, total page", () => {
	const page = parsePersonPage(
		JSON.stringify({ error: false, free: true, results: [{ person: person(), company: company() }], pagination: { current_page: 2, per_page: 25, total_page: 11, total_count: 271 } }),
	);
	assert.equal(page.hits.length, 1);
	assert.equal(page.free, true);
	assert.equal(page.totalPage, 11);
	const empty = parsePersonPage(JSON.stringify({ error: false, results: [], pagination: { total_page: 3 } }));
	assert.equal(empty.hits.length, 0);
	assert.equal(empty.totalPage, 3);
	const bare = parsePersonPage("{}");
	assert.deepEqual(bare.hits, []);
	assert.equal(bare.free, false);
	assert.equal(bare.totalPage, 0); // API said nothing → no early stop on total_page
});

// ── reveal mapping (credit-metered enrich-person) ──────────────────

const realFetch = globalThis.fetch;
beforeEach(() => {
	_resetThrottle();
});

test("prospeoRevealPerson: revealed values pass, masked values read as not-found", async () => {
	globalThis.fetch = (async () =>
		new Response(
			JSON.stringify({
				error: false,
				person: {
					email: { email: "brett@smokeplastics.com", revealed: true },
					mobile: { mobile: "+1 317 5**-****", revealed: false },
				},
			}),
		)) as unknown as typeof fetch;
	try {
		const rev = await prospeoRevealPerson({ personId: "66f745841665155f554e5f12" }, { mobile: true });
		assert.equal(rev.email, "brett@smokeplastics.com");
		assert.equal(rev.mobile, null); // masked → not revealed
	} finally {
		globalThis.fetch = realFetch;
	}
});

test("prospeoRevealPerson: NO_MATCH costs 0 credits and returns nulls", async () => {
	globalThis.fetch = (async () => new Response(JSON.stringify({ error: true, error_code: "NO_MATCH" }), { status: 400 })) as unknown as typeof fetch;
	try {
		const rev = await prospeoRevealPerson({ name: "Nobody", company: "Nowhere" });
		assert.deepEqual(rev, { email: null, mobile: null });
	} finally {
		globalThis.fetch = realFetch;
	}
});

test("prospeoRevealPerson: keys prefer person_id, fall back to linkedin, then name+company", async () => {
	const bodies: string[] = [];
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(String(init?.body));
		return new Response(JSON.stringify({ error: false, person: {} }));
	}) as unknown as typeof fetch;
	try {
		await prospeoRevealPerson({ personId: "p1", linkedinUrl: "https://li/x", name: "A", company: "B" });
		await prospeoRevealPerson({ linkedinUrl: "https://li/x", name: "A", company: "B" });
		await prospeoRevealPerson({ name: "A", company: "B" });
		assert.deepEqual(
			bodies.map((b) => JSON.parse(b).data),
			[{ person_id: "p1" }, { linkedin_url: "https://li/x" }, { full_name: "A", company_name: "B" }],
		);
	} finally {
		globalThis.fetch = realFetch;
	}
});

test("prospeoRevealPerson: no identity at all throws before any request", async () => {
	await assert.rejects(() => prospeoRevealPerson({}), /need prospeoPersonId/);
});

// silence unused-type lint if hits type is flagged in strict runs
export type { SearchPersonHit };
