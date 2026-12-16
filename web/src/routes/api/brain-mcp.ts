import type { APIEvent } from "filesystem-routing/api";
import { TOOLS } from "~/lib/brain-mcp/tool-catalog";
import { eq, and, desc, inArray, sql, ilike, lte, isNotNull, isNull } from "drizzle-orm";
import { hashKey } from "~/lib/crypto";
import { supabaseService } from "~/lib/supabase";
import { db } from "~/db";
import { apiKeys, companies, outreachProspects, OUTREACH_STAGES, campaigns, campaignCompanies, videos, funnels, funnelRuns, funnelItems, funnelStageResults, funnelSchedules, brainOpenLoops } from "~/db/schema";
import { brainQuery, entityFacts } from "~/lib/brain/search";
import { brainJobs, docs, shortLinks, quotes, quoteItems, clientMembers, clientMemberEmails, emailMessages, emailThreads, emailAccounts } from "~/db/schema";
import { issues, issueComments, ISSUE_STATUSES, projects, clientCompanyMembers, techAssets, deliverables } from "~/db/schema";
import { logIssueEvents } from "~/lib/issue-events";
import { validateParentLink } from "~/lib/issue-parents";
import { getPersonDossier } from "~/lib/people";
import { fetchAttachment } from "~/lib/gmail";
import { computeQuoteTotals } from "~/lib/quotes";
import { getProjectActuals } from "~/lib/quote-actuals";
import { agentWrite, createDoc, deleteDoc, getDoc, getDocVersionDiff, listDocVersions, renameDoc, setDocAppendix } from "~/lib/docs";
import { getVoiceLessons, hasRecentLessonReview, lintGateError, lintVoiceText, listKnownGenres, recordLessonReview, topLessonsForText } from "~/lib/voice-lint-db";
import { docSurface, type VoiceScope } from "~/lib/voice-lint";
import { searchWorkspace, recentActivity } from "~/lib/brain/workspace-search";
import { randomKey, shortLinkBase, TARGET_RE } from "~/lib/short-links";
import { listComponentTypes, getComponent, resolveCard, cardFromRow, deletedCard, searchAll, linksFor, loadRow } from "~/registry/registry";
import { linkComponents, listLinks, UnknownKindError } from "~/lib/entity-links";
import { nameKey, noteRead, requireRead, sessionKey } from "~/lib/read-gate";
import { issueNumber } from "~/lib/issue-key";
import { resolveId } from "~/lib/short-id";
import { namedReadTools, namedWriteTools, NAMED_WRITES, rowForNamedRead } from "~/registry/registry";
import { createVideo, setProspectVideo } from "~/lib/videos";
import { createFunnel, createFunnelRun, importRunItems, recordStageVerdict } from "~/lib/funnels";
import { runStageBatch } from "~/lib/funnel-stages";
import { cookieDead, scrapeCompanyPage, ScrapeFailed } from "~/lib/importyeti-scrape";


/**
 * MCP Server — Basalt Company Brain (internal agents)
 *
 * Same stateless JSON-RPC shape as /api/mcp, but scoped to the firm:
 * admin (memberless) API keys only. Serves the generated company/client
 * memory and search over workspace + gbrain.
 *
 * Endpoint: POST /api/brain-mcp
 * Auth: Authorization: Bearer mc_<admin-key>  (memberless key)
 */

const PROTOCOL_VERSION = "2025-06-18";

// ── Follow-up cadences: days from each send to the next ────────────
// rung-1 (findings ladder): day-0 → +5d → +12d → done (deltas 5, 7)
// rung-2 (post-Loom):       day-0 → +4d → +8d  → done (deltas 4, 4)
// After the last step next_send_at goes null — sequence complete.
const CADENCES: Record<string, number[]> = {
	"rung-1": [5, 7],
	"rung-2": [4, 4],
};
// board stages that kill a sequence — replied or gone
const DEAD_STAGES = new Set(["replied", "meeting", "won", "shutdown"]);

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Access-Control-Allow-Origin": "*",
		},
	});
}

function rpcResponse(id: string | number | null, result: unknown) {
	return json({ jsonrpc: "2.0", id, result });
}

type ParsedQuoteItem = {
	group: "required" | "optional";
	name: string;
	detail: string | null;
	hours: number;
	unitRate: number;
	sortOrder: number;
};

function parseQuoteItem(raw: Record<string, unknown>, i: number): ParsedQuoteItem {
	return {
		group: raw.group === "optional" ? "optional" : "required",
		name: String(raw.name ?? `Line ${i + 1}`),
		detail: raw.detail ? String(raw.detail) : null,
		// NaN survives coercion (no `|| 0`) so validateQuoteItems can reject
		// non-numeric input instead of silently pricing it at zero
		hours: raw.hours === undefined || raw.hours === "" ? 0 : Number(raw.hours),
		unitRate: raw.rate === undefined || raw.rate === "" ? 0 : Number(raw.rate),
		sortOrder: i,
	};
}

/** Financial trust boundary: hours/rate must be finite, non-negative, and
 *  price to a finite number. Returns an error message or null. */
function validateQuoteItems(items: ParsedQuoteItem[]): string | null {
	for (let i = 0; i < items.length; i++) {
		const { hours, unitRate } = items[i];
		if (!Number.isFinite(hours) || hours < 0 || !Number.isFinite(unitRate) || unitRate < 0 || !Number.isFinite(hours * unitRate)) {
			return `items[${i}] hours/rate must be finite, non-negative numbers (got hours=${JSON.stringify(hours)}, rate=${JSON.stringify(unitRate)})`;
		}
	}
	return null;
}

/** Commit-time guard: the quote left draft while the update was in flight. */
class QuoteNotDraftError extends Error {
	constructor(public status: string) {
		super(`quote became ${status}`);
	}
}

/** BCW-shaped narrative skeleton when create_quote omits markdown — Collin
 *  (or a later update_quote) fills the sections with real prose. */
function skeletonQuoteMarkdown(items: ParsedQuoteItem[]): string {
	const hasOptional = items.some((i) => i.group === "optional");
	return [
		"## What we are building",
		"",
		"<one paragraph: what this engagement delivers, in the client's words>",
		"",
		"## Why this structure",
		"",
			`Fixed-price quote: ${items.filter((i) => i.group === "required").length} required lines${hasOptional ? " plus optional add-ons you can choose" : ""}. Every line purchased is verified working before it counts as delivered.`,
		"",
		"## What is not included",
		"",
		"- <exclusions>",
		"",
		"## What the client provides",
		"",
		"- <access, approvals, reviews>",
		"",
		"## Timeline",
		"",
		"<weeks per phase, milestones>",
		"",
		"## Payment",
		"",
		"<milestones, due days, late terms>",
	].join("\n");
}

function rpcError(id: string | number | null, code: number, message: string) {
	return json({ jsonrpc: "2.0", id, error: { code, message } });
}

async function authenticate(request: Request): Promise<boolean> {
	const auth = request.headers.get("authorization");
	if (!auth?.startsWith("Bearer ")) return false;
	const rawKey = auth.slice(7);
	if (!rawKey.startsWith("mc_")) return false;

	const [keyRow] = await db
		.select({ id: apiKeys.id, memberId: apiKeys.memberId })
		.from(apiKeys)
		.where(and(eq(apiKeys.keyHash, hashKey(rawKey)), sql`${apiKeys.revokedAt} IS NULL`))
		.limit(1);
	// brain access is internal: memberless (admin) keys only
	return !!keyRow && keyRow.memberId === null;
}

const SURFACES = ["email", "docs", "post", "newsletter"] as const;

/** scope args from a tool call — invalid surface/genre ignored, not fatal */
function toolScope(toolArgs: Record<string, unknown>): VoiceScope | undefined {
	const surface = SURFACES.includes(toolArgs.surface as (typeof SURFACES)[number]) ? String(toolArgs.surface) : undefined;
	const genre = toolArgs.genre ? String(toolArgs.genre).trim().toLowerCase() : undefined;
	return surface ? { surface, genre: genre ?? null } : undefined;
}

/** Genre vocabulary gate: agents must REUSE an existing genre or explicitly
 *  mint a new one (confirm_new_genre=true). Without the gate, typo'd
 *  near-duplicates ("promo" vs "marketing") fragment the voice scopes into
 *  islands that lint nothing together. */
async function gateGenre(
	toolArgs: Record<string, unknown>,
): Promise<{ error: string; known_genres: string[] } | { genre: string | null }> {
	const raw = toolArgs.genre;
	if (raw === undefined || raw === null || String(raw).trim() === "") return { genre: null };
	const g = String(raw).trim().toLowerCase();
	if (toolArgs.confirm_new_genre === true) return { genre: g };
	const known = await listKnownGenres();
	if (known.includes(g)) return { genre: g };
	return {
		error: `genre "${g}" is not in the vocabulary. REUSE a known_genre if one fits (preferred), or re-call with confirm_new_genre=true to mint "${g}" deliberately.`,
		known_genres: known,
	};
}

/** Lessons-for-text gate (the "auto-no"): an agent's first attempt at a write
 *  bounces with the voice lessons ranked for exactly that text — the lessons
 *  arrive when they matter, next to the draft, not as a pre-read blob. Sign-off
 *  is lessons_applied=true on the resubmit. Pulling get_voice_lessons this hour
 *  (lessons_reviewed + chat_uuid) also passes — both paths put lessons in
 *  context before text lands. */
async function gateLessonsForText(
	toolArgs: Record<string, unknown>,
	text: string,
	scope: VoiceScope,
): Promise<
	| { ok: true }
	| { ok: false; blocked: "lessons_for_text"; lessons: Awaited<ReturnType<typeof topLessonsForText>>; error: string }
> {
	const chatUuid = toolArgs.chat_uuid ? String(toolArgs.chat_uuid).trim() : "";
	if (toolArgs.lessons_applied === true) return { ok: true };
	if (toolArgs.lessons_reviewed === true && chatUuid && (await hasRecentLessonReview(chatUuid))) return { ok: true };
	return {
		ok: false as const,
		blocked: "lessons_for_text" as const,
		lessons: await topLessonsForText(text, scope),
		error:
			"blocked (auto-no): these are Collin's voice lessons ranked for YOUR text — apply the relevant ones, rewrite what they change, then resubmit with lessons_applied=true. Lint rejections also carry the lesson behind each violated rule.",
	};
}

async function resolveClient(name: string) {
	const [company] = await db
		.select({ id: companies.id, name: companies.name })
		.from(companies)
		.where(
			sql`${companies.name} ILIKE ${"%" + name + "%"} OR coalesce(${companies.aliases},'') ILIKE ${"%" + name + "%"}`,
		)
		.limit(1);
	return company ?? null;
}

// OAuth apps live in Supabase Auth admin (not our Postgres) — see oauth-queries.ts.
const OAUTH_AUTH_METHODS = ["none", "client_secret_basic", "client_secret_post"] as const;
type OAuthAuthMethod = (typeof OAUTH_AUTH_METHODS)[number];

/** redirect_uris from tool args → string[] (each must parse as a URL) or null. */
function oauthRedirectUris(raw: unknown): string[] | null {
	const uris = Array.isArray(raw) ? raw.map((u) => String(u).trim()).filter(Boolean) : [];
	if (uris.length === 0) return null;
	for (const uri of uris) {
		try {
			new URL(uri);
		} catch {
			return null;
		}
	}
	return uris;
}

function oauthAuthMethod(raw: unknown): OAuthAuthMethod | null {
	const m = String(raw ?? "none");
	return (OAUTH_AUTH_METHODS as readonly string[]).includes(m) ? (m as OAuthAuthMethod) : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// uuid passthrough; short id → uuid; unknown → "" (the UUID_RE gates below reject).
async function resolveKindId(kind: string, raw: string): Promise<string> {
	if (!raw || UUID_RE.test(raw)) return raw;
	return (await resolveId(kind, raw)) ?? "";
}

async function resolveIssueId(id: string): Promise<string> {
	const number = issueNumber(id);
	if (number === null) return resolveKindId("issue", id);
	const [row] = await db.select({ id: issues.id }).from(issues).where(eq(issues.number, number)).limit(1);
	return row?.id ?? "";
}

/** Scalar-only row projection shared by every component read (named reads and
 *  the remaining generic paths): strings cap at 200 chars (truncated flags when
 *  the cap bit), except the issue description which is the payload agents
 *  reason over. */
function projectRow(kind: string, rawRow: Record<string, unknown> | null): { row: Record<string, unknown> | null; truncated: boolean } {
	if (!rawRow) return { row: null, truncated: false };
	let truncated = false;
	const row = Object.fromEntries(
		Object.entries(rowForNamedRead(kind, rawRow))
			.filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
			.map(([k, v]) => {
				if (kind === "issue" && k === "description") return [k, v];
				if (typeof v === "string" && v.length > 200) {
					truncated = true;
					return [k, v.slice(0, 200) + "..."];
				}
				return [k, v];
			}),
	);
	return { row, truncated };
}

/** Brain ride-along — the distilled brief + top facts for a name-derived
 *  entity slug (gbrain pattern: context follows the entity, cited back to the
 *  brain page). Null when no brain page exists yet. */
async function brainRide(name: string): Promise<{ slug: string; brief: string; facts: string[] } | null> {
	if (!name.trim()) return null;
	const { brainPages } = await import("~/db/schema");
	const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	const [page] = await db.select().from(brainPages).where(eq(brainPages.slug, s)).limit(1);
	if (!page) return null;
	// facts only when the page exists — brainRide misses (no brain page for the
	// name, the common case for non-client entities) must not pay a facts query
	const facts = await entityFacts(s);
	return { slug: s, brief: String(page.compiledTruth ?? "").slice(0, 1500), facts: facts.map((f) => f.fact).slice(0, 10) };
}



/** Resolve a campaign row by id, or case-insensitive name. */
async function resolveCampaign(
	toolArgs: Record<string, unknown>,
): Promise<{ id: string; name: string } | { error: string }> {
	if (toolArgs.campaign_id) {
		const [row] = await db
			.select({ id: campaigns.id, name: campaigns.name })
			.from(campaigns)
			.where(eq(campaigns.id, String(toolArgs.campaign_id)))
			.limit(1);
		return row ?? { error: "campaign not found — check campaign_id (list_campaigns has ids)" };
	}
	if (toolArgs.campaign_name) {
		const [row] = await db
			.select({ id: campaigns.id, name: campaigns.name })
			.from(campaigns)
			.where(ilike(campaigns.name, String(toolArgs.campaign_name)))
			.limit(1);
		return row ?? { error: `campaign "${String(toolArgs.campaign_name)}" not found` };
	}
	return { error: "pass campaign_id or campaign_name" };
}

/** Resolve a campaign_companies row by id, or campaign name + company name. */
async function resolveCampaignCompany(
	toolArgs: Record<string, unknown>,
): Promise<{ id: string; sequenceStep: number } | { error: string }> {
	if (toolArgs.id) {
		const [row] = await db
			.select({ id: campaignCompanies.id, sequenceStep: campaignCompanies.sequenceStep })
			.from(campaignCompanies)
			.where(eq(campaignCompanies.id, String(toolArgs.id)))
			.limit(1);
		return row ?? { error: "campaign company not found — check id" };
	}
	if (toolArgs.campaign_name && toolArgs.company_name) {
		const [camp] = await db
			.select({ id: campaigns.id })
			.from(campaigns)
			.where(ilike(campaigns.name, String(toolArgs.campaign_name)))
			.limit(1);
		if (!camp) return { error: `campaign "${String(toolArgs.campaign_name)}" not found` };
		const [row] = await db
			.select({ id: campaignCompanies.id, sequenceStep: campaignCompanies.sequenceStep })
			.from(campaignCompanies)
			.where(and(eq(campaignCompanies.campaignId, camp.id), ilike(campaignCompanies.companyName, String(toolArgs.company_name))))
			.limit(1);
		return row ?? { error: "campaign company not found — check campaign_name + company_name" };
	}
	return { error: "pass id, or campaign_name + company_name" };
}

// ── HTTP handler ───────────────────────────────────────────────────

export async function POST(event: APIEvent) {
	if (!(await authenticate(event.request))) {
		return json(
			{ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized — admin (memberless) API key required" } },
			401,
		);
	}

	let body: { jsonrpc?: string; id?: string | number; method?: string; params?: any };
	try {
		body = await event.request.json();
	} catch {
		return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
	}

	const id = body.id ?? null;

	switch (body.method) {
		case "initialize":
			return rpcResponse(id, {
				protocolVersion: PROTOCOL_VERSION,
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: "madcactus-brain", version: "1.0.0" },
				instructions:
					"The company brain is the firm's distilled memory (query/get_entity): pull it BEFORE planning any client-facing work — outreach, quotes, projects, client email — so you act on what we already know, and so open loops (who owes what) shape the plan. Quotes are DRAFT-ONLY via MCP: create_quote/update_quote make drafts; Collin sends from the dashboard and clients sign in the portal. Before drafting any quote, call project_actuals on similar past projects to calibrate (hours vs what was quoted). If any tool here fails, misleads you, or could work better in any way, leave feedback via the feedback MCP server (Collin reads every entry) instead of silently working around it.",
			});

		case "notifications/initialized":
			return new Response(null, { status: 202 });

		case "tools/list": {
			// truthful readOnly hints for host-side confirmation UX — annotations
			// describe behavior, they are not an authorization boundary
			const READ_ONLY = new Set([
				"query", "get_entity", "list_open_loops", "get_brain_cycle", "search_workspace", "get_recent_activity",
				"list_clients", "list_outreach", "list_campaigns", "campaign_stats", "get_due_follow_ups",
				"get_voice_lessons", "lint_voice_text", "lint_voice_check", "list_docs", "get_doc", "list_doc_versions", "get_doc_diff",
				"list_short_links", "list_emails", "get_email", "list_component_types", "get_person",
				"get_email_attachment", "search_components", "list_links", "list_quotes", "project_actuals",
				"funnel_stats", "list_funnel_items", "list_funnel_schedules", "list_oauth_apps",
			]);
			const readOnly = (t: { name: string }) => READ_ONLY.has(t.name) || t.name.startsWith("get_");
			return rpcResponse(id, { tools: [...TOOLS, ...namedReadTools(), ...namedWriteTools()].map((t) => (readOnly(t as { name: string }) ? { ...t, annotations: { readOnlyHint: true } } : t)) });
		}

		case "tools/call": {
			const toolName = body.params?.name;
					const toolArgs = body.params?.arguments ?? {};
					const readSession = sessionKey(toolArgs.chat_uuid);
			try {
				let result: unknown;
				switch (toolName) {
					case "query":
						// Freshness is reported, refresh is explicit — a knowledge read must
						// never launch a background (possibly paid) brain cycle (F4).
						result = await brainQuery(String(toolArgs.query ?? ""));
						break;
						case "get_entity": {
							// Exact name wins; otherwise one fuzzy match is used, multiple are
							// returned for disambiguation instead of silently picking one (F6).
							const needle = String(toolArgs.client ?? "").trim();
							const matches = await db
								.select({ id: companies.id, name: companies.name })
								.from(companies)
								.where(
									sql`${companies.name} ILIKE ${"%" + needle + "%"} OR coalesce(${companies.aliases},'') ILIKE ${"%" + needle + "%"}`,
								)
								.limit(5);
							const exact = matches.find((m) => m.name.toLowerCase() === needle.toLowerCase());
							const company = exact ?? (matches.length === 1 ? matches[0] : null);
							if (!company) {
								result = matches.length
									? { error: `"${needle}" is ambiguous — pass the exact name or use get_company on one of these company ids`, matches }
									: { error: `no client matching "${toolArgs.client}" — call list_clients` };
								break;
							}
							const slug = company.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
							const { brainPages, brainTakes } = await import("~/db/schema");
							const [page] = await db.select().from(brainPages).where(eq(brainPages.slug, slug)).limit(1);
							const facts = await entityFacts(slug);
							const takes = page
								? await db.select({ claim: brainTakes.claim, weight: brainTakes.weight }).from(brainTakes).where(eq(brainTakes.pageId, page.id))
								: [];
							const openLoops = await db
								.select({ dedup_key: brainOpenLoops.dedupKey, loop_type: brainOpenLoops.loopType, summary: brainOpenLoops.summary, due_at: brainOpenLoops.dueAt })
								.from(brainOpenLoops)
								.where(and(eq(brainOpenLoops.companyId, company.id), eq(brainOpenLoops.status, "open")))
								.orderBy(desc(brainOpenLoops.openedAt))
								.limit(20);
							result = {
								entity: company.name,
								slug,
								brief: page?.compiledTruth ?? null,
								takes,
								facts: facts.map((f) => ({ fact: f.fact, kind: f.kind, notability: f.notability, confidence: f.confidence })),
								open_loops: openLoops,
								hint: "Use query for full-text brain search, search_workspace for raw records."
							};
						break;
					}
					case "list_open_loops": {
						const { brainOpenLoops } = await import("~/db/schema");
						result = await db
							.select()
							.from(brainOpenLoops)
							.where(eq(brainOpenLoops.status, "open"))
							.orderBy(desc(brainOpenLoops.openedAt))
							.limit(50);
						break;
					}
					case "run_brain_cycle": {
						const { startCycle } = await import("~/lib/brain/cycle-runner");
						result = await startCycle({ slack: true });
						break;
					}
					case "get_brain_cycle": {
						const cid = toolArgs.id ? String(toolArgs.id) : null;
						const runs = cid
							? await db.select().from(brainJobs).where(eq(brainJobs.id, cid)).limit(1)
							: await db.select().from(brainJobs).where(eq(brainJobs.phase, "cycle")).orderBy(desc(brainJobs.createdAt)).limit(10);
						result = runs.map((r) => ({ id: r.id, status: r.status, result: r.status === "done" ? r.payload : null, error: r.error, startedAt: r.createdAt }));
						break;
					}
					case "search_workspace":
						result = await searchWorkspace(String(toolArgs.query ?? ""));
						break;
					case "get_recent_activity":
						result = await recentActivity(Number(toolArgs.days) || 14);
						break;
					case "list_clients": {
						const rows = await db
							.select({ id: companies.id, name: companies.name, aliases: companies.aliases })
							.from(companies)
							.orderBy(companies.name);
						result = { clients: rows };
						break;
					}
					case "list_outreach": {
						const rows = await db
							.select({
								id: outreachProspects.id,
								company: outreachProspects.company,
								stage: outreachProspects.stage,
								contactName: outreachProspects.contactName,
								email: outreachProspects.email,
								brainUrl: outreachProspects.brainUrl,
								brainActivityKey: outreachProspects.brainActivityKey,
							})
							.from(outreachProspects)
							.orderBy(outreachProspects.company);
						noteRead(readSession, rows.flatMap((p) => [`prospect:${p.id}`, nameKey("prospect", p.company)]));
						// videos own the link now — latest video per prospect rides along
						const vids = await db.select().from(videos).orderBy(desc(videos.createdAt));
						const latestVideo = new Map<string, (typeof vids)[number]>();
						for (const v of vids) if (v.prospectId && !latestVideo.has(v.prospectId)) latestVideo.set(v.prospectId, v);
						result = rows.map((p) => {
							const v = latestVideo.get(p.id);
							return {
								...p,
								videoId: v?.id ?? null,
								videoUrl: v?.url ?? null,
								videoDescription: v?.description ?? null,
								videoStatus: v?.status ?? null,
							};
						});
						break;
					}
					case "set_outreach_brain": {
						const company = String(toolArgs.company ?? "").trim();
						if (!company) {
							result = { error: "company is required" };
							break;
						}
						const brainUrl = String(toolArgs.brain_url ?? "").trim() || null;
						const activityKey = String(toolArgs.brain_activity_key ?? "").trim();
						let stage: string | null = null;
						if (toolArgs.stage !== undefined) {
							stage = String(toolArgs.stage);
							if (!(OUTREACH_STAGES as readonly string[]).includes(stage)) {
								result = { error: `unknown stage "${stage}" — valid: ${OUTREACH_STAGES.join(", ")}` };
								break;
							}
						}
						const [existing] = await db
							.select({ id: outreachProspects.id })
							.from(outreachProspects)
							.where(ilike(outreachProspects.company, company))
							.limit(1);
						if (existing) {
							const rg = requireRead(readSession, [nameKey("prospect", company), `prospect:${existing.id}`], "call list_outreach, or get_prospect");
							if (!rg.ok) {
								result = rg;
								break;
							}
							await db
								.update(outreachProspects)
								.set({
									...(brainUrl !== null ? { brainUrl } : {}),
									...(activityKey ? { brainActivityKey: activityKey } : {}),
									...(stage ? { stage } : {}),
									...(toolArgs.contact_name ? { contactName: String(toolArgs.contact_name) } : {}),
									...(toolArgs.email ? { email: String(toolArgs.email) } : {}),
									...(toolArgs.notes ? { notes: String(toolArgs.notes) } : {}),
									...(toolArgs.region !== undefined ? { region: String(toolArgs.region) } : {}),
									...(toolArgs.revenue_band !== undefined ? { revenueBand: String(toolArgs.revenue_band) } : {}),
									...(toolArgs.tech_team !== undefined ? { techTeam: String(toolArgs.tech_team) } : {}),
									...(toolArgs.ai_interest !== undefined ? { aiInterest: String(toolArgs.ai_interest) } : {}),
									...(toolArgs.source_note !== undefined ? { sourceNote: String(toolArgs.source_note) } : {}),
								})
								.where(eq(outreachProspects.id, existing.id));
							// video_url/video_description were parsed but silently dropped on
							// existing prospects (F10) — forward them: url="" clears, url=replace,
							// description-only updates the description (setProspectVideo semantics).
							if (toolArgs.video_url !== undefined || toolArgs.video_description !== undefined) {
								await setProspectVideo(existing.id, {
									...(toolArgs.video_url !== undefined ? { url: String(toolArgs.video_url) } : {}),
									...(toolArgs.video_description !== undefined ? { description: String(toolArgs.video_description).trim() || null } : {}),
								});
							}
							result = { id: existing.id, company, updated: true };
						} else {
							const [created] = await db
								.insert(outreachProspects)
								.values({
									company,
									brainUrl,
									brainActivityKey: activityKey || null,
									...(stage ? { stage } : {}),
									contactName: toolArgs.contact_name ? String(toolArgs.contact_name) : null,
									email: toolArgs.email ? String(toolArgs.email) : null,
									notes: toolArgs.notes ? String(toolArgs.notes) : null,
									...(toolArgs.region !== undefined ? { region: String(toolArgs.region) } : {}),
									...(toolArgs.revenue_band !== undefined ? { revenueBand: String(toolArgs.revenue_band) } : {}),
									...(toolArgs.tech_team !== undefined ? { techTeam: String(toolArgs.tech_team) } : {}),
									...(toolArgs.ai_interest !== undefined ? { aiInterest: String(toolArgs.ai_interest) } : {}),
									...(toolArgs.source_note !== undefined ? { sourceNote: String(toolArgs.source_note) } : {}),
								})
								.returning({ id: outreachProspects.id });
							if (toolArgs.video_url !== undefined || toolArgs.video_description !== undefined) {
								await setProspectVideo(created.id, {
									...(toolArgs.video_url !== undefined ? { url: String(toolArgs.video_url) } : {}),
									...(toolArgs.video_description !== undefined ? { description: String(toolArgs.video_description).trim() || null } : {}),
								});
							}
							noteRead(readSession, [`prospect:${created.id}`, nameKey("prospect", company)]);
							result = { id: created.id, company, created: true };
						}
						break;
					}
					case "create_campaign": {
						const name = String(toolArgs.name ?? "").trim();
						if (!name) {
							result = { error: "name is required" };
							break;
						}
						const [row] = await db
							.insert(campaigns)
							.values({ name, description: toolArgs.description ? String(toolArgs.description) : null })
							.returning({ id: campaigns.id, name: campaigns.name });
						noteRead(readSession, `campaign:${row.id}`);
						result = row;
						break;
					}
					case "add_campaign_company": {
						const companyName = String(toolArgs.company_name ?? "").trim();
						if (!companyName) {
							result = { error: "company_name is required" };
							break;
						}
						// Validate next_send_at BEFORE campaign resolution so an invalid date
						// can't lazily create a campaign (F16-audit). "" = clear, omit = keep.
						let nextSendAt: Date | null | undefined;
						if (toolArgs.next_send_at !== undefined) {
							const raw = String(toolArgs.next_send_at).trim();
							if (raw === "") {
								nextSendAt = null;
							} else {
								const parsed = new Date(raw);
								if (Number.isNaN(parsed.getTime())) {
									result = { error: `invalid next_send_at "${raw}" — pass an ISO timestamp, "" to clear, or omit to leave unchanged` };
									break;
								}
								nextSendAt = parsed;
							}
						}
						let campaignId = toolArgs.campaign_id ? String(toolArgs.campaign_id) : null;
						let campaignCreatedHere = false;
						if (!campaignId && toolArgs.campaign_name) {
							const cname = String(toolArgs.campaign_name).trim();
							const [existing] = await db.select({ id: campaigns.id }).from(campaigns).where(ilike(campaigns.name, cname)).limit(1);
							if (existing) {
								campaignId = existing.id;
							} else {
								const [createdCamp] = await db.insert(campaigns).values({ name: cname }).returning({ id: campaigns.id });
								campaignId = createdCamp.id;
								campaignCreatedHere = true;
								noteRead(readSession, `campaign:${campaignId}`); // session created it
							}
						}
						if (!campaignId) {
							result = { error: "campaign_id or campaign_name is required" };
							break;
						}
						if (!campaignCreatedHere) {
							const rg = requireRead(readSession, `campaign:${campaignId}`, "call list_campaigns or campaign_stats first");
							if (!rg.ok) {
								result = rg;
								break;
							}
						}
						const [row] = await db
							.insert(campaignCompanies)
							.values({
								campaignId,
								companyName,
								contactEmail: toolArgs.contact_email !== undefined ? String(toolArgs.contact_email) || null : null,
								sequenceStep: 1,
								nextSendAt: nextSendAt ?? null,
								nextEmailNote: toolArgs.next_email_note !== undefined ? String(toolArgs.next_email_note) : null,
							})
							.onConflictDoUpdate({
								target: [campaignCompanies.campaignId, campaignCompanies.companyName],
								set: {
									...(toolArgs.contact_email !== undefined ? { contactEmail: String(toolArgs.contact_email) || null } : {}),
								...(nextSendAt !== undefined ? { nextSendAt: nextSendAt ?? null } : {}),
								...(toolArgs.next_email_note !== undefined ? { nextEmailNote: String(toolArgs.next_email_note) } : {}),
								},
							})
							.returning({ id: campaignCompanies.id, sequenceStep: campaignCompanies.sequenceStep, nextSendAt: campaignCompanies.nextSendAt });
						result = row;
						break;
					}
					case "list_campaigns": {
						const campRows = await db.select().from(campaigns).orderBy(campaigns.createdAt);
						const compRows = await db.select().from(campaignCompanies).orderBy(campaignCompanies.companyName);
						noteRead(readSession, [...campRows.map((c) => `campaign:${c.id}`), ...compRows.map((x) => `campaign_company:${x.id}`)]);
						const prospectRows = await db.select({ company: outreachProspects.company, stage: outreachProspects.stage }).from(outreachProspects);
						const stageByCompany = new Map(prospectRows.map((p) => [p.company.toLowerCase(), p.stage] as const));
						result = {
							campaigns: campRows.map((c) => ({
								...c,
								companies: compRows
									.filter((x) => x.campaignId === c.id)
									.map((x) => ({ ...x, prospectStage: stageByCompany.get(x.companyName.toLowerCase()) ?? null })),
							})),
						};
						break;
					}
					case "set_campaign_templates": {
						const camp = await resolveCampaign(toolArgs);
						if ("error" in camp) {
							result = camp;
							break;
						}
						const rg = requireRead(readSession, `campaign:${camp.id}`, "call list_campaigns or campaign_stats first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						const rawTouches = Array.isArray(toolArgs.touches) ? toolArgs.touches : [];
						const touches: { step: number; subject: string; body: string }[] = [];
						for (const t of rawTouches) {
							const step = Number((t as Record<string, unknown>).step);
							const subject = String((t as Record<string, unknown>).subject ?? "").trim();
							const body = String((t as Record<string, unknown>).body ?? "");
							if (!Number.isInteger(step) || step < 1) {
								result = { error: `touch ${touches.length + 1}: step must be a positive integer` };
								break;
							}
							if (!subject || !body.trim()) {
								result = { error: `touch ${step}: subject and body are required` };
								break;
							}
							touches.push({ step, subject, body });
					}
						if (result) break;
						// voice-lint every body BEFORE persisting: any violation rejects the
						// whole call — no partial template state
						const violations: { step: number; violations: Awaited<ReturnType<typeof lintVoiceText>>["violations"] }[] = [];
						for (const t of touches) {
							const lint = await lintVoiceText(t.body, { surface: "email" });
							if (lint.avoidCount > 0) violations.push({ step: t.step, violations: lint.violations });
						}
						if (violations.length > 0) {
							result = { error: `write REJECTED: ${violations.length} touch(es) have avoid-violations. Rewrite the flagged text and resubmit.`, violations };
							break;
						}
						const [updated] = await db
							.update(campaigns)
							.set({ templates: touches })
							.where(eq(campaigns.id, camp.id))
							.returning({ id: campaigns.id, name: campaigns.name });
						result = { ...updated, touches: touches.length, saved: true };
						break;
					}
					case "campaign_stats": {
						let campaignId: string | undefined;
						if (toolArgs.campaign_id || toolArgs.campaign_name) {
							const camp = await resolveCampaign(toolArgs);
							if ("error" in camp) {
								result = camp;
								break;
							}
							campaignId = camp.id;
						}
						const { campaignStats } = await import("~/lib/campaign-stats");
						const stats = await campaignStats(campaignId);
						for (const c of stats) {
							noteRead(readSession, [`campaign:${c.id}`, ...c.companies.map((x) => `campaign_company:${x.id}`)]);
						}
						result = { campaigns: stats };
						break;
					}
					case "get_due_follow_ups": {
						const rows = await db
							.select({
								id: campaignCompanies.id,
								campaignId: campaignCompanies.campaignId,
								companyName: campaignCompanies.companyName,
								contactEmail: campaignCompanies.contactEmail,
								sequenceStep: campaignCompanies.sequenceStep,
								nextSendAt: campaignCompanies.nextSendAt,
								nextEmailNote: campaignCompanies.nextEmailNote,
								prospectStage: outreachProspects.stage,
							})
							.from(campaignCompanies)
							.leftJoin(outreachProspects, ilike(outreachProspects.company, campaignCompanies.companyName))
							.where(and(isNotNull(campaignCompanies.nextSendAt), lte(campaignCompanies.nextSendAt, new Date())))
							.orderBy(campaignCompanies.nextSendAt);
						const due = rows.filter((r) => !r.prospectStage || !DEAD_STAGES.has(r.prospectStage));
						noteRead(readSession, due.flatMap((r) => [`campaign_company:${r.id}`, `campaign:${r.campaignId}`]));
						result = { due };
						break;
					}
					case "mark_campaign_email_sent": {
						const cadence = CADENCES[String(toolArgs.cadence ?? "rung-1")] ?? CADENCES["rung-1"];
						const sentAt = toolArgs.sent_at ? new Date(String(toolArgs.sent_at)) : new Date();
						if (Number.isNaN(sentAt.getTime())) {
							result = { error: "invalid sent_at" };
							break;
						}
						const row = await resolveCampaignCompany(toolArgs);
						if ("error" in row) {
							result = row;
							break;
						}
						const rg = requireRead(readSession, `campaign_company:${row.id}`, "call list_campaigns or get_due_follow_ups first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						const deltaDays = cadence[row.sequenceStep - 1]; // step just sent is 1-based
						const nextSendAt = deltaDays === undefined ? null : new Date(sentAt.getTime() + deltaDays * 86_400_000);
						const [updated] = await db
							.update(campaignCompanies)
							.set({
								sequenceStep: row.sequenceStep + 1,
								nextSendAt,
								...(toolArgs.next_email_note !== undefined ? { nextEmailNote: String(toolArgs.next_email_note) } : {}),
							})
							.where(eq(campaignCompanies.id, row.id))
							.returning({ id: campaignCompanies.id, sequenceStep: campaignCompanies.sequenceStep, nextSendAt: campaignCompanies.nextSendAt });
						result = { ...updated, sequenceDone: nextSendAt === null };
						break;
					}
					case "stop_campaign_company": {
						const reason = String(toolArgs.reason ?? "stopped").trim();
						const row = await resolveCampaignCompany(toolArgs);
						if ("error" in row) {
							result = row;
							break;
						}
						const rg = requireRead(readSession, `campaign_company:${row.id}`, "call list_campaigns or get_due_follow_ups first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						const [updated] = await db
							.update(campaignCompanies)
							.set({ nextSendAt: null, nextEmailNote: `STOPPED: ${reason}` })
							.where(eq(campaignCompanies.id, row.id))
							.returning({ id: campaignCompanies.id, nextSendAt: campaignCompanies.nextSendAt, note: campaignCompanies.nextEmailNote });
						result = updated;
						break;
					}
					case "newsletter_subscribe": {
						const email = String(toolArgs.email ?? "").trim().toLowerCase();
						if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
							result = { error: "valid email required" };
							break;
						}
						const key = process.env.RESEND_API_KEY;
						if (!key) {
							result = { error: "RESEND_API_KEY not configured" };
							break;
						}
						const { Resend } = await import("resend");
						const resend = new Resend(key);
						const segmentId = process.env.RESEND_SEGMENT_ID;
						const { error } = await resend.contacts.create({
								email,
								unsubscribed: false,
								...(segmentId ? { segments: [{ id: segmentId }] } : {}),
							});
						if (error) {
								result = { error: `resend contacts.create failed: ${error.message}` };
							break;
						}
						result = { ok: true, email, note: "added to the Basalt Dispatch segment — Resend unsubscribe is honored" };
						break;
					}
				case "get_voice_lessons": {
					const scope = toolScope(toolArgs);
					const topic = toolArgs.topic === "subject" || toolArgs.topic === "cta" ? toolArgs.topic : undefined;
					// the lessons gate marker: a doc write from this chat is only accepted
					// within 1h of this call (and with lessons_reviewed=true on the write)
					if (toolArgs.chat_uuid) await recordLessonReview(String(toolArgs.chat_uuid));
					result = {
						lessons: await getVoiceLessons(toolArgs.limit ? Number(toolArgs.limit) : undefined, scope, topic),
						known_genres: await listKnownGenres(),
					};
					break;
				}
				case "lint_voice_text": {
					const scope = toolScope(toolArgs);
					result = await lintVoiceText(String(toolArgs.text ?? ""), scope);
					break;
				}
				case "lint_voice_check": {
					const scope = toolScope(toolArgs);
					if (!scope) {
						result = { error: "surface is required (email|docs|post|newsletter) — rules and lessons are scoped per surface." };
						break;
					}
					const text = String(toolArgs.text ?? "");
					result = {
						lint: await lintVoiceText(text, scope),
						top_lessons: (await topLessonsForText(text, scope)).slice(0, 10),
						known_genres: await listKnownGenres(),
					};
					break;
				}
				case "create_doc": {
					const gate = await gateGenre(toolArgs);
					if ("error" in gate) {
						result = gate;
						break;
					}
					const docMarkdown = toolArgs.markdown ? String(toolArgs.markdown) : "";
					const lessons = await gateLessonsForText(toolArgs, docMarkdown, { surface: "docs", genre: gate.genre ?? null });
					if (!lessons.ok) {
						result = lessons;
						break;
					}
					const docLint = await lintVoiceText(docMarkdown, { surface: "docs", genre: gate.genre ?? null });
					if (docLint.avoidCount > 0) {
						result = lintGateError(docLint);
						break;
					}
					const d = await createDoc(String(toolArgs.title ?? "Untitled"), docMarkdown, {
						author: "agent",
						// agent-pushed docs await human review — never silently `final` (F12)
						status: "draft",
						chatUuid: toolArgs.chat_uuid ? String(toolArgs.chat_uuid) : undefined,
						genre: gate.genre,
					});
					noteRead(readSession, `doc:${d.id}`);
					result = { id: d.id, title: d.title, version: d.version, kind: null, genre: d.genre, lint: docLint };
					break;
				}
				case "create_post":
				case "create_newsletter": {
					const gate = await gateGenre(toolArgs);
					if ("error" in gate) {
						result = gate;
						break;
					}
					const kind = toolName === "create_post" ? ("post" as const) : ("newsletter" as const);
					const markdown = String(toolArgs.markdown ?? "");
					const lessons = await gateLessonsForText(toolArgs, markdown, { surface: kind, genre: gate.genre ?? null });
					if (!lessons.ok) {
						result = lessons;
						break;
					}
					// hard gate: reject BEFORE the doc exists — no advisory landing
					const lint = await lintVoiceText(markdown, { surface: kind, genre: gate.genre ?? null });
					if (lint.avoidCount > 0) {
						result = lintGateError(lint);
						break;
					}
					const d = await createDoc(String(toolArgs.title ?? "Untitled"), markdown, {
						author: "agent",
						// agent-pushed posts/newsletters await human review — never silently `final` (F12)
						status: "draft",
						kind,
						genre: gate.genre,
						chatUuid: toolArgs.chat_uuid ? String(toolArgs.chat_uuid) : undefined,
					});
					noteRead(readSession, `doc:${d.id}`);
					result = { id: d.id, title: d.title, kind, genre: d.genre, version: d.version, status: d.status, lint };
					break;
				}
					case "list_docs": {
						// filter in SQL: fetching the newest 100 then filtering in memory made
						// 100 recent newsletters hide older posts entirely (false empties)
						const kindArg = toolArgs.kind;
						result = await db
							.select({
								id: docs.id,
								title: docs.title,
								kind: docs.kind,
								genre: docs.genre,
								status: docs.status,
								version: docs.version,
								updatedAt: docs.updatedAt,
							})
							.from(docs)
								.where(kindArg === "docs" ? isNull(docs.kind) : kindArg === "post" || kindArg === "newsletter" ? eq(docs.kind, kindArg) : undefined)
							.orderBy(desc(docs.updatedAt))
							.limit(200);
						break;
					}
					case "get_doc": {
						const d = await getDoc(String(toolArgs.doc_id ?? ""));
						if (d) noteRead(readSession, `doc:${d.id}`);
						result = d
							? { id: d.id, title: d.title, status: d.status, markdown: d.markdown, version: d.version }
							: { error: "not found" };
						break;
					}
					case "write_doc": {
							const rg = requireRead(readSession, `doc:${String(toolArgs.doc_id ?? "")}`, "call get_doc(doc_id) first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						// ASPTR-237: a quote's legal body is an ordinary docs row — block agent
						// edits once its quote has left draft (sent/accepted/rejected render
						// current markdown under the client's signature). Draft quotes still
						// revise through create_quote/update_quote.
						const [bodyQuote] = await db
							.select({ id: quotes.id, status: quotes.status })
							.from(quotes)
							.where(eq(quotes.bodyDocId, String(toolArgs.doc_id ?? "")))
							.limit(1);
						if (bodyQuote && bodyQuote.status !== "draft") {
							result = { error: `this doc is the body of a ${bodyQuote.status} quote — immutable via MCP once sent. Collin edits sent quotes in the dashboard.` };
							break;
						}
						const gate = await gateGenre(toolArgs);
						if ("error" in gate) {
							result = gate;
							break;
						}
						const content = String(toolArgs.content ?? "");
						const [targetDoc] = await db
							.select({ kind: docs.kind, genre: docs.genre })
							.from(docs)
							.where(eq(docs.id, String(toolArgs.doc_id ?? "")))
							.limit(1);
						const lessons = await gateLessonsForText(toolArgs, content, {
							surface: targetDoc ? docSurface(targetDoc.kind) : "docs",
							genre: gate.genre ?? targetDoc?.genre ?? null,
						});
						if (!lessons.ok) {
							result = lessons;
							break;
						}
						// agentWrite runs the hard lint gate itself: lint before save,
						// rejected writes leave the doc untouched
						result = await agentWrite({
							docId: String(toolArgs.doc_id ?? ""),
							content: String(toolArgs.content ?? ""),
							chatUuid: String(toolArgs.chat_uuid ?? ""),
							mode: toolArgs.mode === "replace" ? "replace" : "append",
							genre: gate.genre ?? undefined,
						});
					}
						break;
					case "set_newsletter_subject": {
						const d = await getDoc(String(toolArgs.doc_id ?? ""));
						if (!d) {
							result = { error: "not found" };
							break;
						}
						{
							const rg = requireRead(readSession, `doc:${d.id}`, "call get_doc(doc_id) first");
							if (!rg.ok) {
								result = rg;
								break;
							}
						}
						if (d.kind !== "newsletter") {
							result = { error: `doc ${d.id} is not a newsletter (kind=${d.kind}) — the subject only exists for issues` };
							break;
						}
						const subject = String(toolArgs.subject ?? "").trim();
						if (!subject) {
							result = { error: "subject is required" };
							break;
						}
						// the title IS the subject — rename is the whole write. Subject lint
						// is advisory: a subject is a fragment, not body prose, so warnings
						// never block the rename.
						const warnings = (await lintVoiceText(subject, { surface: "newsletter" })).violations;
						await renameDoc(d.id, subject);
						result = { id: d.id, subject, lint_warnings: warnings };
						break;
					}
					case "set_channel_appendix": {
						const d = await getDoc(String(toolArgs.doc_id ?? ""));
						if (!d) {
							result = { error: "not found" };
							break;
						}
						{
							const rg = requireRead(readSession, `doc:${d.id}`, "call get_doc(doc_id) first");
							if (!rg.ok) {
								result = rg;
								break;
							}
						}
						if (d.kind !== "newsletter") {
							result = { error: `doc ${d.id} is not a newsletter (kind=${d.kind}) — channel appendix only exists for issues` };
							break;
						}
						const channel = toolArgs.channel === "email" || toolArgs.channel === "web" ? toolArgs.channel : null;
						if (!channel) {
							result = { error: 'channel must be "email" or "web"' };
							break;
						}
						const content = String(toolArgs.content ?? "");
						// advisory lint — channel copy lands either way, Collin reviews
						const warnings = content.trim()
							? (await lintVoiceText(content, { surface: "newsletter" })).violations
							: [];
						await setDocAppendix(d.id, channel, content);
						result = { id: d.id, channel, lint_warnings: warnings };
						break;
					}
					case "list_doc_versions":
						result = { versions: await listDocVersions(String(toolArgs.doc_id ?? "")) };
						break;
					case "get_doc_diff": {
						const diff = await getDocVersionDiff(String(toolArgs.doc_id ?? ""), Number(toolArgs.version));
						result = diff === null ? { error: "version not found" } : diff;
						break;
					}
					case "list_emails": {
						const { getPrimaryAccount, listInbox } = await import("~/lib/gmail");
						const account = await getPrimaryAccount();
						result = account
							? (await listInbox(account, { q: toolArgs.q ? String(toolArgs.q) : undefined })).slice(0, toolArgs.limit ? Number(toolArgs.limit) : 25)
							: { error: "no Gmail account connected" };
						break;
					}
					case "get_email": {
						const { getPrimaryAccount, threadWithMessages } = await import("~/lib/gmail");
						const account = await getPrimaryAccount();
						result = account
							? await threadWithMessages(account, String(toolArgs.thread_id ?? ""))
							: { error: "no Gmail account connected" };
						break;
					}
					case "create_email_draft": {
						// hard gate BEFORE insert: a lint-failing draft never lands, so retries
						// can't pile up duplicate outbox rows (the 3-drafts bug). Revisions of
						// an already-landed draft go through draft_id instead of a new row.
						const { createEmailDraft, updateEmailDraft } = await import("~/lib/email-outbox");
						const draftBody = String(toolArgs.body ?? "");
						// send_at: schedule the landed draft for auto-send via the outbox ticker.
						// Fail-closed on attachment errors (F13): a queued email must never go
						// out without the file its body promises — the draft stays, the
						// schedule (existing or requested) is dropped.
						const { unscheduleOutboxDraft } = await import("~/lib/email-outbox");
						const hasAttachmentError = (r: unknown) =>
							!!(r && typeof r === "object" && "attachmentError" in r && (r as { attachmentError?: unknown }).attachmentError);
						const failClosed = async (outboxId: string, partial: Record<string, unknown>) => {
							await unscheduleOutboxDraft(outboxId).catch(() => {});
							result = {
								...partial,
								scheduled: false,
								note: "attachment failed — draft kept but NOT scheduled; fix the attachments and re-schedule with draft_id",
							};
						};
						const scheduleDraftResult = async (outboxId: string) => {
							const when = new Date(String(toolArgs.send_at));
							if (Number.isNaN(when.getTime())) {
								result = { ...(result as object), scheduled: false, error: "invalid send_at — draft left unscheduled" };
								return;
							}
							const { scheduleOutboxDraft } = await import("~/lib/email-outbox");
							const sched = await scheduleOutboxDraft(outboxId, when);
							result = sched.ok
								? { ...(result as object), scheduled: true, sendAt: sched.sendAt }
								: { ...(result as object), scheduled: false, scheduleError: "error" in sched ? sched.error : "voice_lint blocked" };
						};
						const lessons = await gateLessonsForText(toolArgs, draftBody, { surface: "email", genre: null });
						if (!lessons.ok) {
							result = lessons;
							break;
						}
						const draftLint = await lintVoiceText(draftBody, { surface: "email" });
						if (draftLint.avoidCount > 0) {
							result = lintGateError(draftLint);
							break;
						}
						// campaign linkage: validate the target row exists, then carry both
						// fields onto the outbox row — every campaign send becomes a real
						// outbox row joined to its campaign company
						let campaignCompanyId: string | undefined;
						let campaignStep: number | undefined;
						if (toolArgs.campaign_company_id) {
							campaignCompanyId = String(toolArgs.campaign_company_id);
							const [cc] = await db
								.select({ id: campaignCompanies.id })
								.from(campaignCompanies)
								.where(eq(campaignCompanies.id, campaignCompanyId))
								.limit(1);
							if (!cc) {
								result = { error: "campaign_company_id not found — get ids from list_campaigns" };
								break;
							}
							if (toolArgs.campaign_step !== undefined) {
								campaignStep = Number(toolArgs.campaign_step);
								if (!Number.isInteger(campaignStep) || campaignStep < 1) {
									result = { error: "campaign_step must be a positive integer" };
									break;
								}
							}
						}
						// tolerate a single string or an array of paths
						const attPaths = Array.isArray(toolArgs.attachments)
							? toolArgs.attachments.map(String)
							: toolArgs.attachments
								? [String(toolArgs.attachments)]
								: undefined;
						if (toolArgs.draft_id) {
								const rg = requireRead(readSession, `email-draft:${String(toolArgs.draft_id)}`, "call get_email_draft(id=draft_id) first — or just create a new draft");
							if (!rg.ok) {
								result = rg;
								break;
							}
							const upd = await updateEmailDraft({
								outboxId: String(toolArgs.draft_id),
								to: String(toolArgs.to ?? ""),
								cc: toolArgs.cc ? String(toolArgs.cc) : undefined,
								bcc: toolArgs.bcc ? String(toolArgs.bcc) : undefined,
								subject: String(toolArgs.subject ?? ""),
								body: draftBody,
								...(campaignCompanyId ? { campaignCompanyId, campaignStep } : {}),
								...(attPaths ? { attachments: attPaths } : {}),
								...(toolArgs.signature ? { signature: toolArgs.signature as "full" | "plain" | "none" } : {}),
								...(typeof toolArgs.signature_text === "string" && toolArgs.signature_text ? { signatureText: toolArgs.signature_text } : {}),
							});
							result = upd;
							if (!(upd && typeof upd === "object" && "outboxId" in upd)) break;
							if (hasAttachmentError(upd)) {
								await failClosed(String(upd.outboxId), upd as Record<string, unknown>);
								break;
							}
							if (toolArgs.send_at) await scheduleDraftResult(String(upd.outboxId));
							break;
						}
						const created = await createEmailDraft({
							to: String(toolArgs.to ?? ""),
							cc: toolArgs.cc ? String(toolArgs.cc) : undefined,
							bcc: toolArgs.bcc ? String(toolArgs.bcc) : undefined,
							subject: String(toolArgs.subject ?? ""),
							body: draftBody,
							chatUuid: String(toolArgs.chat_uuid ?? ""),
							threadId: toolArgs.thread_id ? String(toolArgs.thread_id) : undefined,
							...(campaignCompanyId ? { campaignCompanyId, campaignStep } : {}),
							...(attPaths ? { attachments: attPaths } : {}),
							...(toolArgs.signature ? { signature: toolArgs.signature as "full" | "plain" | "none" } : {}),
							...(typeof toolArgs.signature_text === "string" && toolArgs.signature_text ? { signatureText: toolArgs.signature_text } : {}),
						});
						noteRead(readSession, `email-draft:${created.outboxId}`);
						result = created;
						if (hasAttachmentError(created)) {
							await failClosed(created.outboxId, created as unknown as Record<string, unknown>);
						} else if (toolArgs.send_at) {
							await scheduleDraftResult(created.outboxId);
						}
						break;
					}
					// ── Short links ──
					case "create_short_link": {
						const target = String(toolArgs.target ?? "").trim();
						if (!TARGET_RE.test(target)) {
							result = { error: "target must be an http(s) URL" };
							break;
						}
						// optional attach: must be an existing post/newsletter doc
						const docIdRaw = String(toolArgs.doc_id ?? "").trim();
						let docId: string | null = null;
						if (docIdRaw) {
							if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(docIdRaw)) {
								result = { error: "doc_id must be a docs.id uuid — get one from list_docs" };
								break;
							}
							const [doc] = await db
								.select({ id: docs.id })
								.from(docs)
								.where(and(eq(docs.id, docIdRaw), inArray(docs.kind, ["post", "newsletter"])))
								.limit(1);
							if (!doc) {
								result = { error: "doc_id must be an existing post or newsletter (plain docs can't be attached)" };
								break;
							}
							docId = doc.id;
						}
						// slug is always a generated opaque key — retried on the astronomically rare PK collision
						for (let attempt = 0; attempt < 3; attempt++) {
							const slug = randomKey();
							try {
								await db.insert(shortLinks).values({ slug, target, docId });
								result = { slug, url: `${shortLinkBase()}/l/${slug}`, target, doc_id: docId, created: true };
								break;
							} catch (e) {
								if (!(e instanceof Error) || !e.message.includes("duplicate key")) throw e;
							}
						}
						result ??= { error: "could not generate a unique slug — call again" };
						break;
					}
					case "list_short_links":
						result = await db
							.select({
								slug: shortLinks.slug,
								target: shortLinks.target,
								clicks: shortLinks.clicks,
								doc_id: shortLinks.docId,
								doc_title: docs.title,
								doc_kind: docs.kind,
								created_at: shortLinks.createdAt,
							})
							.from(shortLinks)
							.leftJoin(docs, eq(shortLinks.docId, docs.id))
							.orderBy(desc(shortLinks.clicks), desc(shortLinks.createdAt));
						break;
					case "list_component_types":
						result = { components: listComponentTypes() };
						break;
					// Advertised generated tools (get_<kind>, create_<kind>, update_<kind>) —
					// the switch has no dynamic cases, so unmatched names route here: reads
					// for get_*, writes for create_/update_*, anything else falls through to
					// the unknown-tool error.
					default: {
						const isNamedRead = toolName.startsWith("get_");
						const isNamedWrite = toolName.startsWith("create_") || toolName.startsWith("update_");
						if (!isNamedRead && !isNamedWrite) return rpcError(id, -32601, `Unknown tool: ${toolName}`);
						if (isNamedRead) {
							const slug = toolName.slice(4);
							const kind = getComponent(slug) ? slug : slug.replaceAll("_", "-");
							const inputId = String(toolArgs.id ?? "");
							const def = getComponent(kind);
							if (!def) {
								result = { error: `unknown kind "${slug}" — call list_component_types` };
								break;
							}
							// same id discipline as every component read: validate BEFORE any db round-trip
							const id = kind === "issue" ? await resolveIssueId(inputId) : await resolveKindId(kind, inputId);
							if (kind !== "short-link" && !UUID_RE.test(id)) {
								result = { error: kind === "issue" && issueNumber(inputId) !== null && !id
									? `no issue ${inputId}`
									: `"${inputId}" is not a valid ${kind} id (uuid or short id expected${kind === "issue" ? " or ISS-<n> key" : "; short-link takes its slug"})` };
								break;
							}
							// one row load feeds card + links + projected row (was three identical loads)
							// id is pre-resolved (resolveKindId) + uuid-gated, so a null row here is a
							// genuinely missing/deleted row — deletedCard directly, no second load
							const rawRow = (await loadRow(def, id)) ?? null;
							const card = rawRow ? await cardFromRow(def, rawRow) : deletedCard({ kind, id });
							const links = await linksFor({ kind, id }, rawRow);
							const { row, truncated: rowTruncated } = projectRow(kind, rawRow);
							// per-kind payload extras — the substance each named read carries
							// (quote items, full draft body, issue comments)
							const extras: Record<string, unknown> = {};
							if (!card.deleted) {
								if (kind === "quote") {
									const items = await db.select().from(quoteItems).where(eq(quoteItems.quoteId, id)).orderBy(quoteItems.sortOrder);
									extras.totals = computeQuoteTotals(items);
									extras.items = items.map((i) => ({ group: i.group, name: i.name, detail: i.detail, hours: i.hours, rate: i.unitRate, amount: i.hours * i.unitRate }));
								}
								if (kind === "email-draft" && rawRow) {
									// the body IS the payload — a 200-char preview dead-ends every
									// create_email_draft(draft_id) revision; full editable fields ride
									// alongside the truncated generic row
									extras.draft = {
										to: rawRow.toEmail,
										cc: rawRow.ccEmail,
										bcc: rawRow.bccEmail,
										subject: rawRow.subject,
										body: rawRow.body,
										status: rawRow.status,
										sendAt: rawRow.sendAt,
										signature: rawRow.signature,
										// the revise tool tells agents to preserve signature_text — the
										// read must actually carry it (F8)
										signatureText: rawRow.signatureText,
										threadId: rawRow.threadId,
										campaignCompanyId: rawRow.campaignCompanyId,
										campaignStep: rawRow.campaignStep,
										attachments: rawRow.attachments,
									};
								}
									if (kind === "issue") {
										const comments = await db.select().from(issueComments).where(eq(issueComments.issueId, id)).orderBy(issueComments.createdAt);
										extras.comments = comments.map((c) => ({ author: c.author, body: c.body, date: c.createdAt }));
										// sub-issues (ISS-187): the tree rides the read — children + parent
										// land in the same call, no extra query needed
										const children = await db
											.select({ id: issues.id, number: issues.number, title: issues.title, status: issues.status })
											.from(issues)
											.where(eq(issues.parentIssueId, id))
											.orderBy(issues.number);
										extras.children = children.map((c) => ({ id: c.id, key: `ISS-${c.number}`, title: c.title, status: c.status }));
										const rawIssue = rawRow as { parentIssueId?: string | null } | null;
										if (rawIssue?.parentIssueId) {
											const [p] = await db
												.select({ id: issues.id, number: issues.number, title: issues.title, status: issues.status })
												.from(issues)
												.where(eq(issues.id, rawIssue.parentIssueId))
												.limit(1);
											if (p) extras.parent = { id: p.id, key: `ISS-${p.number}`, title: p.title, status: p.status };
										}
									}
									if (kind === "company") {
										// the brain rides the company: agents get distilled knowledge
										// (brief, facts, open loops) in the same call they were making anyway
										const ride = await brainRide(String(rawRow?.name ?? card.title ?? ""));
										if (ride) {
											const loops = await db
												.select({ loop_type: brainOpenLoops.loopType, summary: brainOpenLoops.summary, due_at: brainOpenLoops.dueAt })
												.from(brainOpenLoops)
												.where(and(eq(brainOpenLoops.companyId, id), eq(brainOpenLoops.status, "open")))
												.orderBy(desc(brainOpenLoops.openedAt))
												.limit(10);
											extras.brain = { ...ride, open_loops: loops };
										}
									}
									// the brain rides people, projects, prospects, and deliverables too:
									// relevant context lands in the call the agent was making anyway,
									// instead of a separate brain query it may never think to make
									if (kind === "contact" && rawRow?.name) {
										const ride = await brainRide(String(rawRow.name));
										if (ride) extras.brain = ride;
									}
									if (kind === "project" && rawRow?.name) {
										const ride = await brainRide(String(rawRow.name));
										if (ride) extras.brain = ride;
									}
									if (kind === "prospect" && rawRow?.company) {
										const ride = await brainRide(String(rawRow.company));
										if (ride) extras.brain = ride;
									}
									if (kind === "deliverable" && rawRow?.projectId) {
										const [p] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, String(rawRow.projectId))).limit(1);
										if (p) {
											const ride = await brainRide(p.name);
											if (ride) extras.brain = ride;
										}
									}
							}
							if (!card.deleted && card.title) noteRead(readSession, [`${kind}:${id}`, nameKey(kind, card.title)]);
							result = { card, row, ...(rowTruncated ? { truncated: true } : {}), ...extras, links };
							break;
						}
						// Named per-kind writes (create_<kind>/update_<kind>) — field whitelist
						// lives in NAMED_WRITES (registry); per-kind validation lives here.
						const op: "create" | "update" = toolName.startsWith("create_") ? "create" : "update";
						const slug = toolName.slice(7);
						const kind = getComponent(slug) ? slug : slug.replaceAll("_", "-");
						const def = getComponent(kind);
						const spec = NAMED_WRITES[kind];
						if (!def || !spec) {
							result = { error: `unknown kind "${slug}" — call list_component_types` };
							break;
						}
						if (!spec[op]) {
							result = { error: `${toolName} is not available — agents have no ${op} path for ${kind}` };
							break;
						}
						const str = (k: string) => String(toolArgs[k] ?? "").trim();
						// biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry table
						const tbl = def.table as any;
						if (op === "create") {
							const name = str("name");
							const requiredMissing = spec.create!.filter((f) => !["description", "notes", "cpe", "engagement_type"].includes(f)).filter((f) => !str(f));
							if (requiredMissing.length) {
								result = { error: `${requiredMissing.join(", ")} ${requiredMissing.length === 1 ? "is" : "are"} required` };
								break;
							}
							// foreign-id args hit uuid columns — validate format before any query
							let foreignIdError: string | null = null;
							for (const f of ["company_id", "project_id"]) {
								if (toolArgs[f] !== undefined && toolArgs[f] !== "" && !UUID_RE.test(String(toolArgs[f]))) {
									foreignIdError = `${f} must be a uuid — search_components has ids`;
									break;
								}
							}
							if (foreignIdError) {
								result = { error: foreignIdError };
								break;
							}
							let createdId: string | null = null;
							let createName: string | null = null;
							try {
								switch (kind) {
									case "company": {
										const [row] = await db.insert(companies).values({ name }).returning({ id: companies.id, name: companies.name });
										createdId = row.id;
										createName = row.name;
										break;
									}
									case "contact": {
										const email = str("email").toLowerCase();
										if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
											result = { error: "email must be a real address" };
											break;
										}
										// company is validated BEFORE the insert, and member + membership
										// commit together — an invalid company_id can never orphan a contact
										let companyId: string | null = null;
										if (toolArgs.company_id) {
											const [c] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, str("company_id"))).limit(1);
											if (!c) {
												result = { error: "company_id not found — search_components has ids" };
												break;
											}
											companyId = c.id;
										}
										const member = await db.transaction(async (tx) => {
											const [row] = await tx.insert(clientMembers).values({ name, email }).returning({ id: clientMembers.id, name: clientMembers.name });
											if (companyId) await tx.insert(clientCompanyMembers).values({ memberId: row.id, companyId }).onConflictDoNothing();
											return row;
										});
										createdId = member.id;
										createName = member.name;
										break;
									}
									case "project": {
										const [c] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, str("company_id"))).limit(1);
										if (!c) {
											result = { error: "company_id not found — search_components has ids" };
											break;
										}
										const engagementType = (str("engagement_type") || "hourly") as "retainer" | "hourly" | "project";
										if (!["retainer", "hourly", "project"].includes(engagementType)) {
											result = { error: "engagement_type must be retainer|hourly|project" };
											break;
										}
										const [row] = await db.insert(projects).values({ name, companyId: c.id, engagementType, notes: str("notes") || null }).returning({ id: projects.id, name: projects.name });
										createdId = row.id;
										createName = row.name;
										break;
									}
									case "deliverable": {
										const projectId = str("project_id");
										const [p] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
										if (!p) {
											result = { error: "project_id not found — search_components has ids" };
											break;
										}
										const [last] = await db.select({ sortOrder: deliverables.sortOrder }).from(deliverables).where(eq(deliverables.projectId, projectId)).orderBy(desc(deliverables.sortOrder)).limit(1);
										const [row] = await db.insert(deliverables).values({ projectId, title: str("title"), description: str("description") || "", sortOrder: (last?.sortOrder ?? -1) + 1 }).returning({ id: deliverables.id, title: deliverables.title });
										createdId = row.id;
										createName = row.title;
										break;
									}
									case "tech_asset": {
										const assetKind = str("kind");
										if (!["repo", "site", "host"].includes(assetKind)) {
											result = { error: "kind must be repo|site|host" };
											break;
										}
										if (assetKind === "repo" && !/^[^/\s]+\/[^/\s]+$/.test(name)) {
											result = { error: "repo name must look like owner/name" };
											break;
										}
										if (assetKind === "site" && !/^https?:\/\//.test(name)) {
											result = { error: "site name must be an http(s) URL" };
											break;
										}
										const [c] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, str("company_id"))).limit(1);
										if (!c) {
											result = { error: "company_id not found — search_components has ids" };
											break;
										}
										const [row] = await db.insert(techAssets).values({ companyId: c.id, kind: assetKind, name, cpe: assetKind === "host" ? str("cpe") || null : null, notes: str("notes") || null, activeScan: false }).returning({ id: techAssets.id });
										createdId = row.id;
										createName = name;
										break;
									}
								}
							} catch (e) {
								result = { error: e instanceof Error && "code" in e && (e as { code?: string }).code === "23505" ? "that unique value already exists (e.g. the email belongs to a person)" : String(e instanceof Error ? e.message : e) };
								break;
							}
							if (createdId) {
								noteRead(readSession, [`${kind}:${createdId}`, ...(createName ? [nameKey(kind, createName)] : [])]);
								result = { id: createdId, kind, ...(createName ? { name: createName } : {}), ...(kind === "tech_asset" ? { note: "activeScan is false — enabling active scans is a human decision on /admin/tech" } : {}) };
							}
							break;
						}
						// update_<kind>
						const rowId = await resolveKindId(kind, String(toolArgs.id ?? ""));
						if (!UUID_RE.test(rowId)) {
							result = { error: `"${toolArgs.id ?? ""}" is not a valid ${kind} id (uuid or short id expected)` };
							break;
						}
						const rows = (await db.select().from(def.table!).where(eq(tbl.id, rowId)).limit(1)) as unknown as Record<string, unknown>[];
						const row = rows[0];
						if (!row) {
							result = { error: `${kind} id not found — search_components has ids` };
							break;
						}
						const rg = requireRead(readSession, [`${kind}:${rowId}`, nameKey(kind, String(row.name ?? row.title ?? row.slug ?? ""))], `call get_${toolName.slice(7).replaceAll("-", "_")} or search_components first`);
						if (!rg.ok) {
							result = rg;
							break;
						}
						const patch: Record<string, unknown> = {};
						let patchError: string | null = null;
						switch (kind) {
							case "company": {
								if (str("name")) patch.name = str("name");
								if (toolArgs.aliases !== undefined) {
									const list = (Array.isArray(toolArgs.aliases) ? (toolArgs.aliases as unknown[]).map((a) => String(a).trim()) : String(toolArgs.aliases).split(",")).map((a) => a.trim()).filter(Boolean);
									patch.aliases = list.length ? JSON.stringify(list) : null;
								}
								break;
							}
							case "contact": {
								if (str("name")) patch.name = str("name");
								if (toolArgs.email !== undefined) {
									const email = str("email").toLowerCase();
									if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { patchError = "email must be a real address"; break; }
									patch.email = email;
								}
								if (toolArgs.is_active !== undefined) patch.isActive = toolArgs.is_active === true;
								break;
							}
							case "project": {
								if (str("name")) patch.name = str("name");
								if (toolArgs.status !== undefined) {
									if (!["active", "paused", "completed"].includes(str("status"))) { patchError = "status must be active|paused|completed"; break; }
									patch.status = str("status");
								}
								for (const [field, column] of [["start_date", "startDate"], ["end_date", "endDate"]] as const) {
									if (toolArgs[field] !== undefined) {
										const d = str(field);
										if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) { patchError = `${field} must be YYYY-MM-DD (or empty to clear)`; break; }
										patch[column] = d || null;
									}
								}
								const start = (patch.startDate as string | undefined) ?? (row.startDate as string | null);
								const end = (patch.endDate as string | undefined) ?? (row.endDate as string | null);
								if (start && end && end < start) { patchError = "end_date is before start_date"; break; }
								if (toolArgs.notes !== undefined) patch.notes = str("notes") || null;
								break;
							}
							case "deliverable": {
								if (str("title")) patch.title = str("title");
								if (toolArgs.description !== undefined) patch.description = str("description");
								if (toolArgs.status !== undefined) {
									if (!["planned", "in_progress", "review", "completed", "blocked"].includes(str("status"))) { patchError = "status must be planned|in_progress|review|completed|blocked"; break; }
									patch.status = str("status");
								}
								break;
							}
							case "video": {
								if (str("title")) patch.title = str("title");
								if (toolArgs.description !== undefined) patch.description = str("description") || null;
								break;
							}
							case "campaign": {
								if (str("name")) patch.name = str("name");
								if (toolArgs.description !== undefined) patch.description = str("description") || null;
								break;
							}
							case "tech_asset": {
								if (str("name")) {
									const assetKind = String(row.kind);
									if (assetKind === "repo" && !/^[^/\s]+\/[^/\s]+$/.test(str("name"))) { patchError = "repo name must look like owner/name"; break; }
									if (assetKind === "site" && !/^https?:\/\//.test(str("name"))) { patchError = "site name must be an http(s) URL"; break; }
									patch.name = str("name");
								}
								if (toolArgs.cpe !== undefined) {
									if (row.kind !== "host") { patchError = "cpe applies to hosts only"; break; }
									patch.cpe = str("cpe") || null;
								}
								if (toolArgs.notes !== undefined) patch.notes = str("notes") || null;
								break;
							}
						}
						if (patchError) {
							result = { error: patchError };
							break;
						}
						if (!Object.keys(patch).length) {
							result = { error: `nothing to update — pass ${spec.update!.join("/")}` };
							break;
						}
						try {
							await db.update(def.table!).set(patch as never).where(eq(tbl.id, rowId));
						} catch (e) {
							result = { error: e instanceof Error && "code" in e && (e as { code?: string }).code === "23505" ? "that unique value already exists (e.g. the email belongs to a person)" : String(e instanceof Error ? e.message : e) };
							break;
						}
						result = { id: rowId, kind, updated: Object.keys(patch) };
						break;
					}
					case "get_person": {
						let memberId = toolArgs.id ? String(toolArgs.id) : "";
						if (!memberId && toolArgs.name) {
							const needle = String(toolArgs.name).trim();
							const [byName] = await db
								.select({ id: clientMembers.id })
								.from(clientMembers)
								.where(ilike(clientMembers.name, `%${needle}%`))
								.limit(1);
							if (byName) memberId = byName.id;
							else {
								const [byEmail] = await db
									.select({ id: clientMembers.id })
									.from(clientMembers)
									.where(ilike(clientMembers.email, needle))
									.limit(1);
								memberId = byEmail?.id ?? "";
								if (!memberId) {
									const [byExtra] = await db
										.select({ memberId: clientMemberEmails.memberId })
										.from(clientMemberEmails)
										.where(ilike(clientMemberEmails.email, needle))
										.limit(1);
									memberId = byExtra?.memberId ?? "";
								}
							}
						}
						if (!memberId) {
							result = { error: "pass name (fuzzy) or id — or find the person via search_components" };
							break;
						}
						const d = await getPersonDossier(memberId);
						if (!d) {
							result = { error: `no person ${memberId}` };
							break;
						}
						result = {
							person: { id: d.member.id, name: d.member.name, primary_email: d.member.email },
							emails: d.addresses,
							companies: d.companies,
							projects: d.projects.map((p) => ({ id: p.id, name: p.name, status: p.status })),
							quotes: d.quotes,
							invoices: d.invoices.map((i) => ({ number: i.number, amount: i.amount, status: i.status })),
							deliverables: d.deliverables.map((x) => ({ title: x.title, status: x.status })),
							outreach: d.prospects,
							recent_email: d.messages,
							meetings: d.meetings,
							mentions: d.links.map((l) => ({ direction: l.direction, type: l.linkType, card: l.card })),
							brain: d.brain,
						};
						break;
					}
					case "get_email_attachment": {
						const messageId = String(toolArgs.message_id ?? "");
						const attachmentId = String(toolArgs.attachment_id ?? "");
						const [row] = await db
							.select({ attachments: emailMessages.attachments, accountId: emailThreads.accountId, gmailId: emailMessages.gmailId })
							.from(emailMessages)
							.innerJoin(emailThreads, eq(emailMessages.threadId, emailThreads.id))
							.where(eq(emailMessages.id, messageId))
							.limit(1);
						if (!row) {
							result = { error: `no message ${messageId}` };
							break;
						}
						// the tool takes the LOCAL row id, but Gmail wants its own message id (F16)
						if (!row.gmailId) {
							result = { error: "message has no Gmail id (unsent local copy?) — no attachment to fetch" };
							break;
						}
						const [account] = await db
							.select({ id: emailAccounts.id, refreshToken: emailAccounts.refreshToken })
							.from(emailAccounts)
							.where(eq(emailAccounts.id, row.accountId))
							.limit(1);
						if (!account) {
							result = { error: "the message's email account no longer exists" };
							break;
						}
						try {
							const meta = row.attachments.find((a) => a.attachmentId === attachmentId);
							if (!meta) {
									result = { error: `attachment ${attachmentId} is not on message ${messageId} — get_person has the current attachment ids` };
								break;
							}
							const att = await fetchAttachment(account, row.gmailId, attachmentId);
							result = {
								filename: meta?.filename ?? att.filename ?? attachmentId,
								mimeType: meta?.mimeType ?? att.mimeType ?? "application/octet-stream",
								size: att.size,
								content_base64: Buffer.from(att.data, "base64url").toString("base64"),
							};
						} catch (e) {
							result = { error: `Gmail fetch failed: ${e instanceof Error ? e.message : e}` };
						}
						break;
					}
					case "search_components": {
							const { hits, truncated } = await searchAll(String(toolArgs.q ?? ""));
							noteRead(readSession, hits.map((h) => `${h.kind}:${h.id}`));
							result = { hits, truncated };
							break;
					}
					case "link_components": {
						const fromRef = { kind: String(toolArgs.from_kind ?? ""), id: await resolveKindId(String(toolArgs.from_kind ?? ""), String(toolArgs.from_id ?? "")) };
						const toRef = { kind: String(toolArgs.to_kind ?? ""), id: await resolveKindId(String(toolArgs.to_kind ?? ""), String(toolArgs.to_id ?? "")) };
								const hint = "read BOTH endpoints first (their get_<kind> read, search_components, or list_links)";
						const rgFrom = requireRead(readSession, `${fromRef.kind}:${fromRef.id}`, hint);
						if (!rgFrom.ok) {
							result = rgFrom;
							break;
						}
						const rgTo = requireRead(readSession, `${toRef.kind}:${toRef.id}`, hint);
						if (!rgTo.ok) {
							result = rgTo;
							break;
						}
						try {
							await linkComponents(
								fromRef,
								toRef,
								{ linkType: toolArgs.link_type ? String(toolArgs.link_type) : "references", context: toolArgs.context ? String(toolArgs.context) : null, createdBy: "agent" },
							);
							result = { linked: true };
						} catch (e) {
							result = e instanceof UnknownKindError ? { error: e.message } : { error: String(e) };
						}
						break;
					}
					case "list_links": {
						const kind = String(toolArgs.kind ?? "");
						if (!getComponent(kind)) {
							result = { error: `unknown kind "${kind}" — call list_component_types` };
							break;
						}
						const id = await resolveKindId(kind, String(toolArgs.id ?? ""));
						const links = await listLinks({ kind, id });
						noteRead(readSession,
							[`${kind}:${id}`,
								...links.owners.map((o) => `${o.card.kind}:${o.card.id}`),
								...links.children.map((c) => `${c.card.kind}:${c.card.id}`),
								...links.links.map((l) => `${l.card.kind}:${l.card.id}`)],
						);
						result = links;
						break;
					}
					case "create_video": {
						const url = String(toolArgs.url ?? "").trim();
						if (!/^https?:\/\//i.test(url)) {
							result = { error: "url must be an http(s) URL (CAP share link or direct mp4)" };
							break;
						}
						let prospectId: string | null = null;
						if (toolArgs.prospect_id) {
							const [row] = await db.select({ id: outreachProspects.id }).from(outreachProspects).where(eq(outreachProspects.id, String(toolArgs.prospect_id))).limit(1);
							prospectId = row?.id ?? null;
							if (!prospectId) {
								result = { error: "prospect_id not found — list_outreach has ids" };
								break;
							}
						} else if (toolArgs.prospect) {
							const cname = String(toolArgs.prospect).trim();
							const [existing] = await db.select({ id: outreachProspects.id }).from(outreachProspects).where(ilike(outreachProspects.company, cname)).limit(1);
							if (existing) prospectId = existing.id;
							else {
								const [created] = await db.insert(outreachProspects).values({ company: cname }).returning({ id: outreachProspects.id });
								prospectId = created.id;
							}
						}
						const v = await createVideo({
							url,
							title: toolArgs.title ? String(toolArgs.title) : undefined,
							description: toolArgs.description ? String(toolArgs.description) : null,
							prospectId,
						});
						result = { id: v.id, url: v.url, prospectId: v.prospectId, watchLink: `/v/${v.id}`, fullWatchLink: `https://basalt.ac/v/${v.id}` };
						break;
					}
					// ── Issues (internal tracker; never client-visible) ──
					case "create_issue": {
						const title = String(toolArgs.title ?? "").trim();
						if (!title) {
							result = { error: "title is required" };
							break;
						}
						const status = toolArgs.status ? String(toolArgs.status) : "backlog";
						if (!(ISSUE_STATUSES as readonly string[]).includes(status)) {
							result = { error: `status must be one of ${ISSUE_STATUSES.join(", ")}` };
							break;
						}
						const priority = toolArgs.priority === undefined ? 0 : Number(toolArgs.priority);
						if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
							result = { error: "priority must be 0-4 (0=none, 1=urgent, 2=high, 3=medium, 4=low)" };
							break;
						}
							let projectId: string | null = null;
							if (toolArgs.project_id) {
								const [p] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, String(toolArgs.project_id))).limit(1);
								if (!p) {
									result = { error: "project_id not found — search_components kind=project has ids" };
									break;
								}
								projectId = p.id;
							}
							// sub-issues (ISS-187): resolve ISS-<n> keys first; the depth-1 rule runs
							// inside the insert transaction below so the parent row is FOR
							// UPDATE-locked across validate + write (no check-then-write race)
							let parentIssueId: string | null = null;
							if (toolArgs.parent_issue_id) {
								parentIssueId = await resolveIssueId(String(toolArgs.parent_issue_id));
								if (!UUID_RE.test(parentIssueId)) {
									result = { error: "parent_issue_id must be a UUID or an existing ISS-<n> key" };
									break;
								}
							}
							const values = {
								title,
								description: toolArgs.description ? String(toolArgs.description) : "",
								status: status as (typeof ISSUE_STATUSES)[number],
								priority,
								assignee: toolArgs.assignee ? String(toolArgs.assignee) : null,
								projectId,
								parentIssueId,
								createdBy: "agent" as const,
							};
							let row: typeof issues.$inferSelect;
							if (parentIssueId) {
								const outcome = await db.transaction(async (tx) => {
									const perr = await validateParentLink(crypto.randomUUID(), parentIssueId, tx as unknown as typeof db);
									if (perr) return { error: perr };
									const inserted = (await tx.insert(issues).values(values).returning())[0];
									if (!inserted) return { error: "insert returned no row" };
									return { inserted };
								});
								if ("error" in outcome) {
									result = { error: outcome.error };
									break;
								}
								row = outcome.inserted;
							} else {
								const inserted = (await db.insert(issues).values(values).returning())[0];
								if (!inserted) {
									result = { error: "insert returned no row" };
									break;
								}
								row = inserted;
							}
						await logIssueEvents([{ issueId: row.id, actor: "agent", type: "created" }]);
						noteRead(readSession, [`issue:${row.id}`, nameKey("issue", row.title)]);
						result = {
							id: row.id,
							key: `ISS-${row.number}`,
							status: row.status,
							admin_url: `/admin/issues/${row.id}`,
							note: `put ISS-${row.number} in your branch/PR title — the webhook links the PR and moves the issue to in_review on merge`,
						};
						break;
					}
					case "update_issue": {
						const issueId = await resolveIssueId(String(toolArgs.issue_id ?? ""));
						if (!UUID_RE.test(issueId)) {
							result = { error: "issue_id must be a UUID or an existing ISS-<n> key" };
							break;
						}
						const [row] = await db.select().from(issues).where(eq(issues.id, issueId)).limit(1);
						if (!row) {
							result = { error: "issue_id not found — search_components kind=issue has ids" };
							break;
						}
							const rg = requireRead(readSession, [`issue:${issueId}`, nameKey("issue", row.title)], "call get_issue(id) or search_components first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						const patch: Record<string, unknown> = {};
						if (toolArgs.title) {
							const t = String(toolArgs.title).trim();
							if (t) patch.title = t;
						}
						if (toolArgs.description !== undefined) patch.description = String(toolArgs.description);
						if (toolArgs.assignee !== undefined) patch.assignee = toolArgs.assignee === null || toolArgs.assignee === "" ? null : String(toolArgs.assignee);
						if (toolArgs.project_id !== undefined) {
							if (toolArgs.project_id === null || toolArgs.project_id === "") {
								patch.projectId = null;
							} else {
								const [p] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, String(toolArgs.project_id))).limit(1);
								if (!p) {
									result = { error: "project_id not found" };
									break;
								}
								patch.projectId = p.id;
							}
						}
						// sub-issues (ISS-187): ''/null detaches; a value is validated inside the
						// update transaction below (endpoint rows FOR UPDATE-locked across
						// validate + write — no check-then-write race)
						let pendingParentId: string | null = null;
						if (toolArgs.parent_issue_id !== undefined) {
							if (toolArgs.parent_issue_id === null || toolArgs.parent_issue_id === "") {
								patch.parentIssueId = null;
							} else {
								pendingParentId = await resolveIssueId(String(toolArgs.parent_issue_id));
								if (!UUID_RE.test(pendingParentId)) {
									result = { error: "parent_issue_id must be a UUID, an existing ISS-<n> key, or null to detach" };
									break;
								}
							}
						}
						if (toolArgs.priority !== undefined) {
							const pr = Number(toolArgs.priority);
							if (!Number.isInteger(pr) || pr < 0 || pr > 4) {
								result = { error: "priority must be 0-4" };
								break;
							}
							patch.priority = pr;
						}
						if (toolArgs.status !== undefined) {
							const st = String(toolArgs.status);
							if (!(ISSUE_STATUSES as readonly string[]).includes(st)) {
								result = { error: `status must be one of ${ISSUE_STATUSES.join(", ")}` };
								break;
							}
							if ((row.status === "done" || row.status === "canceled") && st !== row.status && st !== "done" && st !== "canceled" && !toolArgs.reopen) {
								result = { error: `issue is ${row.status} — pass reopen=true to move it back` };
								break;
							}
							patch.status = st;
						}
						// an attach-only call keeps patch empty until the tx sets parentIssueId —
						// count pendingParentId or it would wrongly report "nothing to update"
						if (!Object.keys(patch).length && !pendingParentId) {
							result = { error: "nothing to update — pass title/description/status/priority/assignee/project_id/parent_issue_id" };
							break;
						}
						let updated: typeof issues.$inferSelect;
						if (pendingParentId) {
							const outcome = await db.transaction(async (tx) => {
								const perr = await validateParentLink(issueId, pendingParentId, tx as unknown as typeof db);
								if (perr) return { error: perr };
								patch.parentIssueId = pendingParentId;
								const u = (await tx.update(issues).set(patch).where(eq(issues.id, issueId)).returning())[0];
								if (!u) return { error: "update returned no row" };
								return { updated: u };
							});
							if ("error" in outcome) {
								result = { error: outcome.error };
								break;
							}
							updated = outcome.updated;
						} else {
							const u = (await db.update(issues).set(patch).where(eq(issues.id, issueId)).returning())[0];
							if (!u) {
								result = { error: "update returned no row" };
								break;
							}
							updated = u;
						}
						await logIssueEvents(
							(["status", "priority", "assignee"] as const).flatMap((field) => {
								const to = patch[field];
								// null-aware: String(null)="null" would log a spurious event on a no-op unassign
								if (to === undefined || (to ?? null) === (row[field as keyof typeof row] ?? null)) return [];
								return [{
									issueId,
									actor: "agent",
									type: field,
									fromValue: row[field as keyof typeof row] == null ? null : String(row[field as keyof typeof row]),
									toValue: to == null ? null : String(to),
								}];
							}),
						);
						result = { id: updated.id, key: `ISS-${updated.number}`, status: updated.status, priority: updated.priority, assignee: updated.assignee };
						break;
					}
					case "add_issue_comment": {
						const issueId = await resolveIssueId(String(toolArgs.issue_id ?? ""));
						if (!UUID_RE.test(issueId)) {
							result = { error: "issue_id must be a UUID or an existing ISS-<n> key" };
							break;
						}
						const body = String(toolArgs.body ?? "").trim();
						if (!body) {
							result = { error: "body is required" };
							break;
						}
						const [row] = await db.select().from(issues).where(eq(issues.id, issueId)).limit(1);
						if (!row) {
							result = { error: "issue_id not found — search_components kind=issue has ids" };
							break;
						}
							const rg = requireRead(readSession, [`issue:${issueId}`, nameKey("issue", row.title)], "call get_issue(id) first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						await db.insert(issueComments).values({ issueId, author: toolArgs.author ? String(toolArgs.author) : "agent", body });
						await db.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, issueId));
						result = { ok: true, key: `ISS-${row.number}`, note: "comment posted to the issue thread" };
						break;
					}
					// ── Quotes (drafts-only: humans send, clients sign) ──
					case "create_quote": {
						const gate = await gateGenre(toolArgs);
						if ("error" in gate) {
							result = gate;
							break;
						}
						const itemsRaw = Array.isArray(toolArgs.items) ? (toolArgs.items as Record<string, unknown>[]) : [];
						if (itemsRaw.length === 0) {
							result = { error: "items[] is required (at least one line item)" };
							break;
						}
						const items = itemsRaw.map((raw, i) => parseQuoteItem(raw, i));
						const itemError = validateQuoteItems(items);
						if (itemError) {
							result = { error: itemError };
							break;
						}
						const validDays = toolArgs.valid_days !== undefined ? Number(toolArgs.valid_days) : 30;
						if (!Number.isInteger(validDays) || validDays <= 0) {
							result = { error: "valid_days must be a positive whole number" };
							break;
						}
						let quotedCapHours: number | null = null;
						if (toolArgs.quoted_cap_hours !== undefined && toolArgs.quoted_cap_hours !== null) {
							quotedCapHours = Number(toolArgs.quoted_cap_hours);
							if (!Number.isFinite(quotedCapHours) || quotedCapHours <= 0) {
								result = { error: "quoted_cap_hours must be a positive number" };
								break;
							}
						}
						// company must already exist — never auto-create a client on a financial doc
						let companyId: string | null = null;
						if (toolArgs.company_id) {
							const [row] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, String(toolArgs.company_id))).limit(1);
							if (!row) {
								result = { error: "company_id not found" };
								break;
							}
							companyId = row.id;
						} else if (toolArgs.company) {
							const cname = String(toolArgs.company).trim();
							const matches = await db.select({ id: companies.id, name: companies.name }).from(companies).where(ilike(companies.name, cname)).limit(5);
							const exact = matches.find((m) => m.name.toLowerCase() === cname.toLowerCase());
							if (exact) companyId = exact.id;
							else if (matches.length === 1) companyId = matches[0].id;
							else {
								result = {
									error: `company "${cname}" ${matches.length === 0 ? "does not exist — create it in the dashboard first" : "is ambiguous — pass company_id from these"}: ${matches.map((m) => m.name).join(", ") || "no close matches"}`,
								};
								break;
							}
						} else {
							result = { error: "company or company_id is required" };
							break;
						}
						// a quote linked to a project must link to its OWN project
						let projectId: string | null = null;
						if (toolArgs.project_id) {
							const [proj] = await db.select({ id: projects.id, companyId: projects.companyId }).from(projects).where(eq(projects.id, String(toolArgs.project_id))).limit(1);
							if (!proj || proj.companyId !== companyId) {
								result = { error: "project_id not found on that company — list that company's projects first" };
								break;
							}
							projectId = proj.id;
						}
						const markdown = toolArgs.markdown ? String(toolArgs.markdown) : skeletonQuoteMarkdown(items);
						const lessons = await gateLessonsForText(toolArgs, markdown, { surface: "docs", genre: gate.genre ?? "quote" });
						if (!lessons.ok) {
							result = lessons;
							break;
						}
						const lint = await lintVoiceText(markdown, { surface: "docs", genre: gate.genre ?? "quote" });
						if (lint.avoidCount > 0) {
							result = lintGateError(lint);
							break;
						}
						const title = String(toolArgs.title ?? "Untitled quote");
						// agent-created quote body starts as draft (awaiting human review)
						const doc = await createDoc(title, markdown, {
							author: "agent",
							status: "draft",
							chatUuid: toolArgs.chat_uuid ? String(toolArgs.chat_uuid) : undefined,
							genre: gate.genre ?? "quote",
						});
						// quote + line items commit atomically; a failure here must not
						// leave an orphaned body doc behind
						let row: { id: string };
						try {
							await db.transaction(async (tx) => {
								const [created] = await tx
									.insert(quotes)
									.values({
										companyId: companyId!,
										projectId,
										bodyDocId: doc.id,
										title,
										validDays,
										quotedCapHours,
									})
									.returning({ id: quotes.id });
								row = created;
								await tx.insert(quoteItems).values(items.map((it) => ({ ...it, quoteId: created.id })));
							});
						} catch (e) {
							await deleteDoc(doc.id).catch(() => {});
							throw e;
						}
						result = {
							id: row!.id,
							doc_id: doc.id,
							status: "draft",
							totals: computeQuoteTotals(items),
							note: "draft created — Collin reviews and sends from the dashboard; the client signs in the portal",
						};
						break;
					}
					case "update_quote": {
						const quoteId = await resolveKindId("quote", String(toolArgs.quote_id ?? ""));
						if (!UUID_RE.test(quoteId)) {
							result = { error: '"quote_id" is not a valid quote id (uuid or short id expected — get_quote/list_quotes have ids)' };
							break;
						}
						const [q] = await db.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
						if (!q) {
							result = { error: "quote_id not found" };
							break;
						}
						if (q.status !== "draft") {
							result = { error: `quote is ${q.status} — immutable via MCP once sent. Collin edits sent quotes in the dashboard.` };
							break;
						}
							const rg = requireRead(readSession, [`quote:${quoteId}`, nameKey("quote", q.title)], "call get_quote(id) or list_quotes first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						if (!toolArgs.title && !Array.isArray(toolArgs.items) && !toolArgs.markdown) {
							result = { error: "nothing to update — pass title, items, and/or markdown" };
							break;
						}
						const gate = await gateGenre(toolArgs);
						if ("error" in gate) {
							result = gate;
							break;
						}

						// Validate and gate EVERYTHING before any mutation — a rejected
						// request must leave title/items/body exactly as they were (F2).
						const newTitle = toolArgs.title !== undefined ? String(toolArgs.title).trim() : undefined;
						let newItems: ParsedQuoteItem[] | null = null;
						if (Array.isArray(toolArgs.items)) {
							newItems = (toolArgs.items as Record<string, unknown>[]).map((raw, i) => parseQuoteItem(raw, i));
							if (newItems.length === 0) {
									result = { error: "items[] cannot be empty — use get_quote/list_quotes to inspect instead" };
								break;
							}
							const itemError = validateQuoteItems(newItems);
							if (itemError) {
								result = { error: itemError };
								break;
							}
						}
						if (toolArgs.markdown) {
							const content = String(toolArgs.markdown);
							const lessons = await gateLessonsForText(toolArgs, content, { surface: "docs", genre: gate.genre ?? "quote" });
							if (!lessons.ok) {
								result = lessons;
								break;
							}
							// Preflight the lint agentWrite enforces, then write the body
							// BEFORE touching title/items — a rejected body can never arrive
							// after structural changes, and its rejection propagates verbatim.
							const lint = await lintVoiceText(content, { surface: "docs", genre: gate.genre ?? "quote" });
							if (lint.avoidCount > 0) {
								result = lintGateError(lint);
								break;
							}
							const write = await agentWrite({ docId: q.bodyDocId, content, chatUuid: String(toolArgs.chat_uuid ?? ""), mode: "replace", genre: gate.genre ?? undefined });
							if (write && typeof write === "object" && "error" in write) {
								result = write; // lint changed between preflight and save — nothing structural was touched
								break;
							}
						}
						// Title/items land in one transaction with a commit-time draft guard,
						// so a concurrent dashboard send can't be followed by MCP edits.
						try {
							await db.transaction(async (tx) => {
								const [guard] = await tx.select({ status: quotes.status }).from(quotes).where(eq(quotes.id, quoteId)).for("update");
								if (!guard || guard.status !== "draft") throw new QuoteNotDraftError(guard?.status ?? "missing");
								if (newTitle) await tx.update(quotes).set({ title: newTitle }).where(eq(quotes.id, quoteId));
								if (newItems) {
									await tx.delete(quoteItems).where(eq(quoteItems.quoteId, quoteId));
									await tx.insert(quoteItems).values(newItems.map((it) => ({ ...it, quoteId })));
								}
							});
						} catch (e) {
							if (e instanceof QuoteNotDraftError) {
								result = { error: `quote became ${e.status} during the update — no title/item changes were applied` };
								break;
							}
							throw e;
						}
						if (newTitle) await renameDoc(q.bodyDocId, newTitle);
						const items = await db.select().from(quoteItems).where(eq(quoteItems.quoteId, quoteId)).orderBy(quoteItems.sortOrder);
						result = {
							id: quoteId,
							status: "draft",
							totals: computeQuoteTotals(items),
							...(toolArgs.markdown ? { body: "replaced" } : {}),
						};
						break;
					}
					case "list_quotes": {
						const conditions = [];
						if (toolArgs.status) {
							const s = String(toolArgs.status);
							if (!["draft", "sent", "accepted", "rejected"].includes(s)) {
								result = { error: "status must be draft|sent|accepted|rejected" };
								break;
							}
							conditions.push(eq(quotes.status, s as "draft" | "sent" | "accepted" | "rejected"));
						}
						if (toolArgs.company_id) conditions.push(eq(quotes.companyId, String(toolArgs.company_id)));
						const rows = await db
							.select({ id: quotes.id, title: quotes.title, status: quotes.status, companyId: quotes.companyId, projectId: quotes.projectId, createdAt: quotes.createdAt, updatedAt: quotes.updatedAt })
							.from(quotes)
							.where(conditions.length > 0 ? and(...conditions) : undefined)
							.orderBy(desc(quotes.createdAt))
								.limit(Math.max(1, Math.min(Number(toolArgs.limit) || 50, 100)));
						noteRead(readSession, rows.flatMap((r) => [`quote:${r.id}`, nameKey("quote", r.title)]));
						result = await Promise.all(
							rows.map(async (r) => ({
								...r,
								totals: computeQuoteTotals(await db.select().from(quoteItems).where(eq(quoteItems.quoteId, r.id))),
							})),
						);
						break;
					}
					case "project_actuals": {
						result = (await getProjectActuals(String(toolArgs.project_id ?? ""))) ?? { error: "project_id not found" };
						break;
					}
					case "funnel_stats": {
						const runCols = { id: funnelRuns.id, funnelId: funnelRuns.funnelId, source: funnelRuns.source, status: funnelRuns.status, createdAt: funnelRuns.createdAt };
						const [run] = toolArgs.run_id
							? await db.select(runCols).from(funnelRuns).where(eq(funnelRuns.id, String(toolArgs.run_id))).limit(1)
							: await db.select(runCols).from(funnelRuns).orderBy(desc(funnelRuns.createdAt)).limit(1);
						if (!run) {
							result = { error: toolArgs.run_id ? "run_id not found — call with no args for the latest run" : "no funnel runs exist yet" };
							break;
						}
						const [funnel] = await db.select().from(funnels).where(eq(funnels.id, run.funnelId)).limit(1);
						if (!funnel) {
							result = { error: "funnel row missing for this run" };
							break;
						}
						noteRead(readSession, [`funnel_run:${run.id}`, `funnel:${funnel.id}`]);
						const [{ count: items }] = await db
							.select({ count: sql<number>`count(*)::int` })
							.from(funnelItems)
							.where(eq(funnelItems.runId, run.id));
						const [{ count: promoted }] = await db
							.select({ count: sql<number>`count(*)::int` })
							.from(funnelItems)
							.where(and(eq(funnelItems.runId, run.id), isNotNull(funnelItems.prospectId)));
						const verdicts = await db
							.select({ stage: funnelStageResults.stage, verdict: funnelStageResults.verdict, count: sql<number>`count(*)::int` })
							.from(funnelStageResults)
							.innerJoin(funnelItems, eq(funnelStageResults.itemId, funnelItems.id))
							.where(eq(funnelItems.runId, run.id))
							.groupBy(funnelStageResults.stage, funnelStageResults.verdict);
						const vmap = new Map(verdicts.map((v) => [`${v.stage}:${v.verdict}`, v.count]));
						result = {
							funnel: { id: funnel.id, name: funnel.name, stages: funnel.stages },
							run: { id: run.id, source: run.source, status: run.status, createdAt: run.createdAt },
							totals: { items, promoted },
							stages: funnel.stages.map((s) => {
								const pass = vmap.get(`${s.key}:pass`) ?? 0;
								const fail = vmap.get(`${s.key}:fail`) ?? 0;
								return { key: s.key, label: s.label, gate: s.gate, method: s.method, soft: !!s.soft, pass, fail, unreached: Math.max(items - pass - fail, 0) };
							}),
						};
						break;
					}
					case "list_funnel_items": {
						const runCols = { id: funnelRuns.id, funnelId: funnelRuns.funnelId, source: funnelRuns.source, status: funnelRuns.status, createdAt: funnelRuns.createdAt };
						const [run] = toolArgs.run_id
							? await db.select(runCols).from(funnelRuns).where(eq(funnelRuns.id, String(toolArgs.run_id))).limit(1)
							: await db.select(runCols).from(funnelRuns).orderBy(desc(funnelRuns.createdAt)).limit(1);
						if (!run) {
							result = { error: toolArgs.run_id ? "run_id not found — call with no args for the latest run" : "no funnel runs exist yet" };
							break;
						}
						const [funnel] = await db.select().from(funnels).where(eq(funnels.id, run.funnelId)).limit(1);
						const stageKeys = (funnel?.stages ?? []).map((s) => s.key);
						noteRead(readSession, [`funnel_run:${run.id}`, ...(funnel ? [`funnel:${funnel.id}`] : [])]);
						const stage = toolArgs.stage ? String(toolArgs.stage) : null;
						const verdict = toolArgs.verdict ? String(toolArgs.verdict) : null;
						if (stage && !stageKeys.includes(stage)) {
							result = { error: `unknown stage "${stage}" — stages: ${stageKeys.join(", ")}` };
							break;
						}
						if (verdict && !["pass", "fail", "unreached"].includes(verdict)) {
							result = { error: "verdict must be pass | fail | unreached" };
							break;
						}
						if (verdict && !stage) {
							result = { error: "verdict requires stage" };
							break;
						}
						const limit = Math.min(Math.max(Number(toolArgs.limit ?? 50) || 50, 1), 100);
						const offset = Math.max(Number(toolArgs.offset ?? 0) || 0, 0);
						const filters = [eq(funnelItems.runId, run.id)];
						if (toolArgs.q) filters.push(ilike(funnelItems.companyName, `%${String(toolArgs.q)}%`));
						if (stage && verdict && verdict !== "unreached") {
							filters.push(sql`exists (select 1 from ${funnelStageResults} fsr where fsr.item_id = ${funnelItems.id} and fsr.stage = ${stage} and fsr.verdict = ${verdict})`);
						}
						if (stage && verdict === "unreached") {
							filters.push(sql`not exists (select 1 from ${funnelStageResults} fsr where fsr.item_id = ${funnelItems.id} and fsr.stage = ${stage})`);
						}
						const rows = await db
							.select({ id: funnelItems.id, company: funnelItems.companyName, city: funnelItems.city, state: funnelItems.state, prospectId: funnelItems.prospectId, createdAt: funnelItems.createdAt })
							.from(funnelItems)
							.where(and(...filters))
							.orderBy(funnelItems.companyName)
							.limit(limit)
							.offset(offset);
						noteRead(readSession, rows.map((r) => `funnel_item:${r.id}`));
						const [{ count: matched }] = await db
							.select({ count: sql<number>`count(*)::int` })
							.from(funnelItems)
							.where(and(...filters));
						const ids = rows.map((r) => r.id);
						const vs = ids.length
							? await db.select({ itemId: funnelStageResults.itemId, stage: funnelStageResults.stage, verdict: funnelStageResults.verdict, method: funnelStageResults.method, note: funnelStageResults.note, checkedAt: funnelStageResults.checkedAt }).from(funnelStageResults).where(inArray(funnelStageResults.itemId, ids)).orderBy(funnelStageResults.checkedAt)
							: [];
						const byItem = new Map<string, typeof vs>();
						for (const v of vs) {
							const list = byItem.get(v.itemId) ?? [];
							list.push(v);
							byItem.set(v.itemId, list);
						}
						result = {
							run: { id: run.id, funnel: funnel?.name ?? "unknown" },
							matched,
							limit,
							offset,
							items: rows.map((r) => ({
								id: r.id,
								company: r.company,
								city: r.city,
								state: r.state,
								promoted: !!r.prospectId,
								verdicts: (byItem.get(r.id) ?? []).map(({ itemId: _omit, ...v }) => v),
							})),
						};
						break;
					}
					case "create_funnel": {
						const name = String(toolArgs.name ?? "").trim();
						if (!name) {
							result = { error: "name is required" };
							break;
						}
						try {
							result = await createFunnel(name, toolArgs.description ? String(toolArgs.description) : null, toolArgs.extra_stages);
							if (result && typeof result === "object" && "id" in result) noteRead(readSession, `funnel:${String(result.id)}`);
						} catch (e) {
							result = { error: String(e instanceof Error ? e.message : e) };
						}
						break;
					}
					case "create_funnel_run": {
						const run = await createFunnelRun({
							funnelId: toolArgs.funnel_id ? String(toolArgs.funnel_id) : undefined,
							funnelName: toolArgs.funnel_name ? String(toolArgs.funnel_name) : undefined,
							source: toolArgs.source ? String(toolArgs.source) : undefined,
							note: toolArgs.note ? String(toolArgs.note) : undefined,
						});
						if (!("error" in run)) noteRead(readSession, `funnel_run:${run.run.id}`);
						result = run;
						break;
					}
					case "scrape_funnel_company": {
						const [item] = await db
							.select({ id: funnelItems.id, company: funnelItems.companyName, raw: funnelItems.rawData })
							.from(funnelItems)
							.where(eq(funnelItems.id, String(toolArgs.item_id ?? "")))
							.limit(1);
						if (!item) {
							result = { error: "Unknown item_id" };
							break;
						}
						{
							const rg = requireRead(readSession, `funnel_item:${item.id}`, "call list_funnel_items first");
							if (!rg.ok) {
								result = rg;
								break;
							}
						}
						if (cookieDead()) {
							result = { error: "IMPORTYETI_COOKIE is missing or expired — refresh the importyeti_token JWT before scraping" };
							break;
						}
						const raw = (item.raw ?? {}) as Record<string, unknown>;
						const slug =
							(toolArgs.slug ? String(toolArgs.slug) : null) ??
							(typeof raw.importyetiSlug === "string" ? raw.importyetiSlug : null) ??
							item.company
								.toLowerCase()
								.replace(/&/g, "and")
								.replace(/[^a-z0-9]+/g, "-")
								.replace(/^-+|-+$/g, "");
						try {
							const { data } = await scrapeCompanyPage(slug);
							await db
								.update(funnelItems)
								.set({
									rawData: {
										...raw,
										importyetiSlug: slug,
										scrape: data as unknown as Record<string, unknown>,
									},
								})
								.where(eq(funnelItems.id, item.id));
							result = {
								company: item.company,
								slug,
								totalShipments: data.totalShipments,
								suppliers: data.suppliers.length,
								recentShipments: data.shipments.length,
								monthsOfData: data.shipmentPeriods.length,
								confidentialityPeriods: data.confidentialityPeriods,
								website: data.canonicalWebsite,
								mergedInto: "rawData.scrape",
							};
						} catch (e) {
							result = {
								error: e instanceof ScrapeFailed ? e.message : String(e),
								hint: "if the slug was guessed wrong, find the right one at importyeti.com and retry with slug=",
							};
						}
						break;
					}
					case "add_funnel_items": {
						const [runRow] = await db
							.select({ id: funnelRuns.id, status: funnelRuns.status })
							.from(funnelRuns)
							.where(eq(funnelRuns.id, String(toolArgs.run_id ?? "")))
							.limit(1);
						if (!runRow) {
							result = { error: "run_id not found — create_funnel_run or funnel_stats has ids" };
							break;
						}
						if (runRow.status !== "open") {
							result = { error: "Run is closed — reopen by creating a new run" };
							break;
						}
						const rg = requireRead(readSession, `funnel_run:${runRow.id}`, "call funnel_stats or list_funnel_items first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						const rows = (Array.isArray(toolArgs.items) ? toolArgs.items : []).filter(
							(x: unknown) => !!x && typeof x === "object" && typeof (x as Record<string, unknown>).companyName === "string",
						) as { companyName: string }[];
						if (rows.length === 0) {
							result = { error: "items[] with companyName required" };
							break;
						}
						if (rows.length > 100) {
							result = { error: "Max 100 items per call" };
							break;
						}
						result = { ok: true, ...(await importRunItems(runRow.id, rows)) };
						break;
					}
					case "run_funnel_stage": {
						const rg = requireRead(readSession, `funnel_run:${String(toolArgs.run_id ?? "")}`, "call funnel_stats or list_funnel_items first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						result = await runStageBatch(
							String(toolArgs.run_id ?? ""),
							String(toolArgs.stage ?? ""),
							Number(toolArgs.limit ?? 50) || 50,
						);
						break;
					}
					case "list_funnel_schedules": {
						const rows = await db
							.select({
								funnelId: funnels.id,
								funnelName: funnels.name,
								enabled: funnelSchedules.enabled,
								discoverySource: funnelSchedules.discoverySource,
								discoveryIntervalDays: funnelSchedules.discoveryIntervalDays,
								enrichPerDay: funnelSchedules.enrichPerDay,
								techPerDay: funnelSchedules.techPerDay,
								lastDiscoveryAt: funnelSchedules.lastDiscoveryAt,
								lastEnrichAt: funnelSchedules.lastEnrichAt,
							})
							.from(funnels)
							.leftJoin(funnelSchedules, eq(funnelSchedules.funnelId, funnels.id))
							.orderBy(funnels.name);
						noteRead(readSession, rows.map((r) => `funnel:${r.funnelId}`));
						result = { funnels: rows.map((r) => ({ ...r, running: r.enabled === true })) };
						break;
					}
					case "set_funnel_schedule": {
						const enabledArg = toolArgs.enabled;
						const enabled = enabledArg === true || String(enabledArg) === "true";
						if (enabledArg === undefined || enabledArg === null || !["true", "false"].includes(String(enabledArg))) {
							result = { error: "enabled (true|false) is required — this flips live paid enrichment" };
							break;
						}
						let target: { id: string; name: string } | undefined;
						if (toolArgs.funnel_id) {
							[target] = await db.select({ id: funnels.id, name: funnels.name }).from(funnels).where(eq(funnels.id, String(toolArgs.funnel_id))).limit(1);
						} else if (toolArgs.funnel_name) {
							[target] = await db.select({ id: funnels.id, name: funnels.name }).from(funnels).where(ilike(funnels.name, String(toolArgs.funnel_name))).limit(1);
						}
						if (!target) {
							result = { error: "funnel not found — list_funnel_schedules has ids and names" };
							break;
						}
						const rg = requireRead(readSession, `funnel:${target.id}`, "call list_funnel_schedules first — this flips live paid enrichment");
						if (!rg.ok) {
							result = rg;
							break;
						}
						const [existing] = await db.select({ id: funnelSchedules.id }).from(funnelSchedules).where(eq(funnelSchedules.funnelId, target.id)).limit(1);
						if (existing) {
							await db.update(funnelSchedules).set({ enabled, updatedAt: new Date() }).where(eq(funnelSchedules.id, existing.id));
						} else {
							await db.insert(funnelSchedules).values({ funnelId: target.id, enabled });
						}
						result = { funnelId: target.id, funnelName: target.name, enabled, running: enabled };
						break;
					}
					case "record_funnel_verdict": {
						const verdict = String(toolArgs.verdict ?? "");
						if (!toolArgs.item_id || !toolArgs.stage || !["pass", "fail"].includes(verdict)) {
							result = { error: "item_id, stage, verdict (pass|fail) required" };
							break;
						}
						const rg = requireRead(readSession, `funnel_item:${String(toolArgs.item_id)}`, "call list_funnel_items first");
						if (!rg.ok) {
							result = rg;
							break;
						}
						result = await recordStageVerdict({
							itemId: String(toolArgs.item_id),
							stage: String(toolArgs.stage),
							verdict: verdict as "pass" | "fail",
							note: toolArgs.note ? String(toolArgs.note) : null,
							evidenceUrl: toolArgs.evidence_url ? String(toolArgs.evidence_url) : null,
							method: toolArgs.method ? String(toolArgs.method) : null,
						});
						break;
					}
				case "list_oauth_apps": {
					const { data, error } = await supabaseService().auth.admin.oauth.listClients();
					if (error) {
						result = { error: error.message };
						break;
					}
					const apps = (data?.clients ?? []).map((c) => ({
						client_id: c.client_id,
						name: c.client_name,
						redirect_uris: c.redirect_uris,
						auth_method: c.token_endpoint_auth_method,
						created_at: c.created_at,
					}));
					noteRead(readSession, apps.flatMap((a) => [`oauth_app:${a.client_id}`, nameKey("oauth_app", a.name)]));
					result = { apps };
					break;
				}
				case "create_oauth_app": {
					const name = String(toolArgs.name ?? "").trim();
					const uris = oauthRedirectUris(toolArgs.redirect_uris);
					const authMethod = oauthAuthMethod(toolArgs.auth_method);
					if (!name || !uris || !authMethod) {
						result = {
							error: [
								!name ? "name is required" : null,
								uris ? null : "redirect_uris (string[]) needs at least one URI that parses as a URL",
								authMethod ? null : `auth_method must be one of: ${OAUTH_AUTH_METHODS.join(", ")}`,
							]
								.filter(Boolean)
								.join("; "),
						};
						break;
					}
					const { data, error } = await supabaseService().auth.admin.oauth.createClient({
						client_name: name,
						redirect_uris: uris,
						token_endpoint_auth_method: authMethod,
					});
					if (error || !data) {
						result = { error: error?.message ?? "Failed to create OAuth app" };
						break;
					}
					// client_secret is only ever returned at creation — surface it once
					result = {
						client_id: data.client_id,
						client_secret: data.client_secret ?? null,
						name,
						redirect_uris: uris,
						auth_method: authMethod,
						note: "client_secret is returned ONLY here, once — store it now",
					};
					break;
				}
				case "update_oauth_app": {
					const clientId = String(toolArgs.client_id ?? "");
					if (!clientId) {
						result = { error: "client_id is required — list_oauth_apps has ids" };
						break;
					}
					const rg = requireRead(readSession, `oauth_app:${clientId}`, "call list_oauth_apps first — this edits a live OAuth app");
					if (!rg.ok) {
						result = rg;
						break;
					}
					const update: { client_name?: string; redirect_uris?: string[]; token_endpoint_auth_method?: OAuthAuthMethod } = {};
					let updateErr: string | null = null;
					if (typeof toolArgs.name === "string" && toolArgs.name.trim()) update.client_name = toolArgs.name.trim();
					if (toolArgs.redirect_uris !== undefined) {
						const uris = oauthRedirectUris(toolArgs.redirect_uris);
						if (!uris) updateErr = "redirect_uris (string[]) needs at least one URI that parses as a URL";
						else update.redirect_uris = uris;
					}
					if (toolArgs.auth_method !== undefined) {
						const m = oauthAuthMethod(toolArgs.auth_method);
						if (!m) updateErr = `auth_method must be one of: ${OAUTH_AUTH_METHODS.join(", ")}`;
						else update.token_endpoint_auth_method = m;
					}
					if (updateErr || Object.keys(update).length === 0) {
						result = { error: updateErr ?? "nothing to update — pass name, redirect_uris, and/or auth_method" };
						break;
					}
					const { data, error } = await supabaseService().auth.admin.oauth.updateClient(clientId, update);
					if (error) {
						result = { error: error.message };
						break;
					}
					result = { client_id: data?.client_id ?? clientId, updated: update, note: "redirect_uris replaced the whole list" };
					break;
				}
					// (no trailing default: the generated-tool router above handles it)
				}
				return rpcResponse(id, {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				});
			} catch (err) {
				return rpcError(id, -32603, `Tool execution error: ${err instanceof Error ? err.message : String(err)}`);
			}
		}

		case "ping":
			return rpcResponse(id, {});

		default:
			return rpcError(id, -32601, `Method not found: ${body.method}`);
	}
}

export function OPTIONS() {
	return new Response(null, {
		status: 204,
		headers: {
			"Access-Control-Allow-Origin": "*",
			"Access-Control-Allow-Methods": "POST, OPTIONS",
			"Access-Control-Allow-Headers": "Authorization, Content-Type",
		},
	});
}

export function GET() {
	return json({
		server: "madcactus-brain",
		version: "1.0.0",
		protocol: PROTOCOL_VERSION,
		endpoint: "POST /api/brain-mcp",
		auth: "Authorization: Bearer mc_<admin-api-key>",
		tools: TOOLS.map((t) => t.name),
	});
}
