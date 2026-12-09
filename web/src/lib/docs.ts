// Docs — CRDT markdown documents with tracked version history.
//
// Merge layer: a Loro doc holding one LoroText with the markdown, tracked via
// ~/lib/crdt-text (shared with email drafts). Human saves arrive as full
// markdown; we convert old→new into Loro deltas so a concurrent agent append
// merges instead of clobbering. The markdown column is the projection: search,
// export, lint, pairs.
import { and, desc, eq, sql } from "drizzle-orm";
import { randomHex } from "~/lib/crypto";
import { db } from "~/db";
import { docs, quotes, shortLinks, textVersions, type Doc } from "~/db/schema";
import { lintGateError, lintVoiceText, type LintResult, type VoiceScope } from "~/lib/voice-lint-db";
import { docSurface } from "~/lib/voice-lint";
import { brainCtaAppendix } from "~/lib/publish-core";
import { randomKey, shortLinkBase } from "~/lib/short-links";
import { trackText, listTextVersions, getTextVersionDiff } from "~/lib/crdt-text-db";
import { UUID_RE } from "~/lib/uuid";
import { syncDocMentions } from "~/lib/entity-links";

// ── Queries ────────────────────────────────────────────────────────

export async function createDoc(
	title: string,
	markdown = "",
	opts: {
		status?: "draft" | "final";
		author?: "human" | "agent";
		chatUuid?: string;
		kind?: "post" | "newsletter" | null;
		genre?: string | null;
	} = {},
): Promise<Doc> {
	const author = opts.author ?? "human";
	const isNewsletter = opts.kind === "newsletter";
	const [row] = await db
		.insert(docs)
		.values({
			title,
			markdown,
			status: opts.status ?? "final",
			...(opts.kind ? { kind: opts.kind } : {}),
			...(opts.genre ? { genre: opts.genre.trim().toLowerCase() } : {}),
			...(opts.chatUuid ? { chatUuid: opts.chatUuid } : {}),
		})
		.returning();
	if (isNewsletter) await seedNewsletterAppendix(row.id);
	if (markdown) {
		const tracked = await trackText("doc", row.id, "", author, markdown);
		if (tracked) {
			const [updated] = await db
				.update(docs)
				.set({ loroSnapshot: tracked.loroSnapshot, version: tracked.version })
				.where(eq(docs.id, row.id))
				.returning();
		}
	}
	// mentions → entity_links backlinks (one funnel: creation counts as a save)
	await syncDocMentions(row.id, markdown).catch(() => {});
	return getDoc(row.id) as Promise<Doc>;
}

export async function listDocs(): Promise<Doc[]> {
	return db.select().from(docs).orderBy(desc(docs.updatedAt)).limit(100);
}

export async function getDoc(id: string): Promise<Doc | null> {
	// ponytail: docs.id is uuid — a slug like "loom-scripts" makes postgres throw
	// "invalid input syntax for type uuid" instead of returning no rows. Guard so
	// callers get the clean not-found path. Swap for a slug->id lookup if agents
	// keep naming docs by slug.
	if (!UUID_RE.test(id)) return null;
	const [row] = await db.select().from(docs).where(eq(docs.id, id));
	return row ?? null;
}

/** ASPTR-237: an agent save raced a quote's human status change — the quote
 *  left draft while the write was in flight. Nothing landed (no body, no
 *  version, no text history); agentWrite reports it as a conflict. */
class QuoteBodyLockedError extends Error {
	constructor(public status: string) {
		super(`quote became ${status}`);
	}
}

/** Returns the doc's new version number (unchanged if markdown identical). */
export async function saveDocMarkdown(
	id: string,
	markdown: string,
	author: "human" | "agent" = "human",
	chatUuid?: string,
): Promise<number> {
	const row = await getDoc(id);
	if (!row) throw new Error(`doc not found: ${id}`);
	// human touch = reviewed; agent write re-opens review. Publishing
	// states survive the save — editing a scheduled doc must not
	// silently unschedule it (the ticker publishes latest markdown).
	// Doc["status"] annotation: without it TS widens the ternary result to
	// string inside the landed() closure and .set() rejects it.
	const nextStatus: Doc["status"] =
		author === "human"
			? row.status === "scheduled" || row.status === "publishing" || row.status === "published"
				? row.status
				: "final"
			: "draft";
	const landed = (tracked: { loroSnapshot: string; version: number }) => ({
		markdown,
		loroSnapshot: tracked.loroSnapshot,
		version: tracked.version,
		status: nextStatus,
		...(chatUuid ? { chatUuid } : {}),
	});

	// ASPTR-237: a quote's legal body is an ordinary docs row, and the client
	// portal renders the live markdown under the client's signature. A plain
	// check-then-write races the human send (dashboard flips draft→sent while
	// the agent save is in flight) and would land an edit under a sent quote.
	// So agent saves hold the quote row's lock across the write: the edit
	// either commits while the quote is still draft (landed before send) or
	// the lock shows status ≠ draft and the write aborts before anything
	// changed. Human saves skip the guard — Collin edits sent quotes in the
	// dashboard by design.
	if (author === "agent") {
		return db.transaction(async (tx) => {
			const [bodyQuote] = await tx
				.select({ status: quotes.status })
				.from(quotes)
				.where(eq(quotes.bodyDocId, id))
				.for("update");
			if (bodyQuote && bodyQuote.status !== "draft") throw new QuoteBodyLockedError(bodyQuote.status);
			// version history rides the SAME tx — a rollback after this call
			// must not leave a stray text version behind (audit finding)
			const tracked = await trackText("doc", id, row.loroSnapshot, author, markdown, tx);
			if (!tracked) return row.version;
			await tx.update(docs).set(landed(tracked)).where(eq(docs.id, id));
			// mentions → entity_links backlinks. THE single server-side funnel for doc
			// saves: editor autosave (PUT /api/docs/:id), ⌘S, and agent write_doc all
			// land here, so backlinks exist without any agent effort. Never blocks the
			// save on a link-sync failure.
			await syncDocMentions(id, markdown).catch(() => {});
			return tracked.version;
		});
	}
	const tracked = await trackText("doc", id, row.loroSnapshot, author, markdown);
	if (!tracked) return row.version;
	await db.update(docs).set(landed(tracked)).where(eq(docs.id, id));
	await syncDocMentions(id, markdown).catch(() => {});
	return tracked.version;
}

export async function setDocStatus(id: string, status: "draft" | "final") {
	await db.update(docs).set({ status }).where(eq(docs.id, id));
}

export async function setDocKind(id: string, kind: "post" | "newsletter" | null) {
	await db.update(docs).set({ kind }).where(eq(docs.id, id));
}

export async function setDocGenre(id: string, genre: string | null) {
	const g = genre?.trim().toLowerCase() || null;
	await db.update(docs).set({ genre: g }).where(eq(docs.id, id));
}

/** Voice scope a doc's text lints/learns under — kind → surface, freeform genre. */
export function docVoiceScope(doc: Pick<Doc, "kind" | "genre">): VoiceScope {
	return { surface: docSurface(doc.kind), genre: doc.genre };
}

/** New issues seed the /brain CTA into the EMAIL appendix, pointed at the
 *  issue's OWN /l/ link: per-person clicks land in newsletter_events in email
 *  (r={{email}} via perPersonLinks), and the target carries ref=<docId> so
 *  brain requests attribute themselves. Web stays clean — the styled CTA
 *  block on the issue page covers it (seeding both would show two CTAs).
 *  Slug collisions retry (astronomically rare); the appendix never blocks
 *  doc creation.
 *  ponytail: note the returned Doc from createDoc predates this update —
 *  callers reading emailAppendix must refetch. */
export async function seedNewsletterAppendix(docId: string): Promise<void> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const slug = randomKey();
		try {
			await db.insert(shortLinks).values({
				slug,
				target: `${shortLinkBase()}/brain?ref=${docId}&utm_source=newsletter`,
				docId,
			});
			const link = `${shortLinkBase()}/l/${slug}`;
			await db
				.update(docs)
				.set({ emailAppendix: brainCtaAppendix(link), webAppendix: "" })
				.where(eq(docs.id, docId));
			return;
		} catch (e) {
			if (!(e instanceof Error) || !e.message.includes("duplicate key")) throw e;
		}
	}
}

/** Per-channel appendix (the CTA block after the body). Channel copy lives in
 *  its own fields, never inside body markdown. */
export async function setDocAppendix(id: string, channel: "email" | "web", content: string) {
	await db
		.update(docs)
		.set(channel === "email" ? { emailAppendix: content } : { webAppendix: content })
		.where(eq(docs.id, id));
}

/** Queue a doc for the scheduler. Any status is allowed — rescheduling a
 *  failed or already-published doc is a normal correction — except
 *  "publishing": the scheduler owns that row, and a reschedule mid-dispatch
 *  would race the completion write (TLA+ DocPublish.tla fix). channel
 *  replaces the stored publishChannel only when provided (undefined = keep). */
export async function scheduleDoc(
	id: string,
	when: Date,
	firstComment?: string | null,
	channel?: "email+web" | "web",
) {
	const [doc] = await db.select({ status: docs.status }).from(docs).where(eq(docs.id, id));
	if (doc?.status === "publishing") throw new Error("doc is publishing right now — wait for the scheduler to finish");
	await db
		.update(docs)
		.set({
			status: "scheduled",
			scheduledFor: when,
			publishError: null,
			dispatchToken: null,
			...(firstComment !== undefined ? { firstComment: firstComment?.trim() || null } : {}),
			...(channel !== undefined ? { publishChannel: channel } : {}),
		})
		.where(eq(docs.id, id));
}

export async function setDocFirstComment(id: string, firstComment?: string | null) {
	await db.update(docs).set({ firstComment: firstComment?.trim() || null }).where(eq(docs.id, id));
}

/** Snapshot the current markdown as the live web version. Older version
 *  keeps rendering until this runs; email is never re-sent. */
export async function republishWebDoc(id: string, markdown: string) {
	await db.update(docs).set({ webMarkdown: markdown }).where(and(eq(docs.id, id), eq(docs.status, "published")));
}

export async function unscheduleDoc(id: string) {
	const [doc] = await db.select({ status: docs.status }).from(docs).where(eq(docs.id, id));
	if (doc?.status === "publishing") throw new Error("doc is publishing right now — wait for the scheduler to finish");
	await db.update(docs).set({ status: "final", scheduledFor: null }).where(eq(docs.id, id));
}

/** Manual publish-state fix: "I deleted the LinkedIn post" or "hide a sent
 *  newsletter from the site" (→ final) vs "actually went out, mark it" (→
 *  published, stamping publishedAt only if never set — an unpost keeps the
 *  original date so the record of the real send survives). Publishing rows
 *  belong to the scheduler. */
export async function setPublishState(id: string, state: "final" | "published"): Promise<Doc | null> {
	const [doc] = await db
		.select({ status: docs.status, kind: docs.kind, publishedAt: docs.publishedAt, issueNumber: docs.issueNumber })
		.from(docs)
		.where(eq(docs.id, id));
	if (!doc) return null;
	if (doc.status === "publishing") throw new Error("doc is publishing right now — wait for the scheduler to finish");
	if (state === "published") {
		await db
			.update(docs)
			.set({
				status: "published",
				publishError: null,
				...(doc.publishedAt ? {} : { publishedAt: new Date() }),
				// mint the dispatch issue number once — unlist/relist keeps it.
				// Newsletters only: a post minting here once stole issue #3 and
				// broke every later publish on the unique index.
				...(doc.kind === "newsletter" && !doc.issueNumber
					? { issueNumber: sql`(select coalesce(max(issue_number), 0) + 1 from docs where kind = 'newsletter')` }
					: {}),
			})
			.where(eq(docs.id, id));
	} else {
		await db.update(docs).set({ status: "final" }).where(eq(docs.id, id));
	}
	return getDoc(id);
}

export async function listDocVersions(docId: string) {
	if (!UUID_RE.test(docId)) return [];
	return listTextVersions("doc", docId);
}

/** Word-level diff between version N and N-1, computed server-side. */
export async function getDocVersionDiff(docId: string, version: number) {
	if (!UUID_RE.test(docId)) return null;
	return getTextVersionDiff("doc", docId, version);
}

export async function renameDoc(id: string, title: string) {
	await db.update(docs).set({ title }).where(eq(docs.id, id));
}

export async function toggleShare(id: string, enabled: boolean): Promise<string | null> {
	const token = enabled ? randomHex(12) : null;
	await db.update(docs).set({ shareToken: token }).where(eq(docs.id, id));
	return token;
}

/** Hard-delete a doc and its version history. Deleting a scheduled doc also
 *  cancels the pending send (the row is gone before the scheduler claims it);
 *  deleting a published doc removes it from the public site (the dispatch
 *  pages filter on status=published) — the email already sent cannot be
 *  unsent. Blocked mid-dispatch: the scheduler owns the row while publishing. */
export async function deleteDoc(id: string): Promise<boolean> {
	if (!UUID_RE.test(id)) return false;
	const [doc] = await db.select({ status: docs.status }).from(docs).where(eq(docs.id, id));
	if (!doc) return false;
	if (doc.status === "publishing") throw new Error("doc is publishing right now — wait for the scheduler to finish, then delete");
	await db.delete(textVersions).where(and(eq(textVersions.entity, "doc"), eq(textVersions.entityId, id)));
	await db.delete(docs).where(eq(docs.id, id));
	return true;
}

// ── Agent writes ───────────────────────────────────────────────────

/**
 * Agent append/replace, attributed + versioned via crdt-text. HARD VOICE
 * GATE: the text is linted BEFORE saving — unfixed avoid-violations reject
 * the write outright (no agent override; a wrong rule gets disabled by
 * Collin in the dashboard). append lints only the incoming text so legacy
 * bodies can't block new sections; replace owns the whole body. On success
 * the write re-opens the doc for human review (status=draft); the human's
 * next save (or Mark final) closes it. The version timeline IS the learning
 * record — the brain reads these diffs during memory generation.
 */
export async function agentWrite(input: {
	docId: string;
	content: string;
	chatUuid: string;
	mode?: "append" | "replace";
	genre?: string | null;
}): Promise<{ docId: string; version: number; lint: LintResult } | ReturnType<typeof lintGateError> | { ok: false; blocked: "quote_status"; error: string }> {
	const row = await getDoc(input.docId);
	if (!row) throw new Error(`doc not found: ${input.docId}`);

	// lint under the incoming genre without persisting the retag yet — a
	// rejected write must leave the doc untouched
	const nextGenre = input.genre !== undefined ? input.genre?.trim().toLowerCase() || null : row.genre;
	const scope = docVoiceScope({ kind: row.kind, genre: nextGenre });
	const next =
		input.mode === "replace"
			? input.content
			: (row.markdown ? row.markdown.replace(/\n*$/, "\n\n") : "") + input.content + "\n";

	const lint = await lintVoiceText(input.mode === "replace" ? next : input.content, scope);
	if (lint.avoidCount > 0) return lintGateError(lint);

	// retag only once the gate passed, so the lint + lesson derivation for
	// THIS write use the new scope
	if (input.genre !== undefined && nextGenre !== row.genre) {
		await setDocGenre(input.docId, nextGenre);
	}

	let version: number;
	try {
		version = await saveDocMarkdown(input.docId, next, "agent", input.chatUuid);
	} catch (e) {
		// ASPTR-237: the quote left draft mid-write — report a structured
		// conflict instead of throwing so both MCP callers surface it cleanly
		// (write_doc passes results through, update_quote checks "error" in write).
		if (e instanceof QuoteBodyLockedError) {
			return {
				ok: false as const,
				blocked: "quote_status" as const,
				error: `this doc is the body of a ${e.status} quote — the quote left draft during the write and nothing was changed. Collin edits sent quotes in the dashboard.`,
			};
		}
		throw e;
	}
	// remaining violations (prefer-direction) ride back as advisory — scoped to
	// this doc's kind+genre so post rules stay out of plain docs
	return { docId: input.docId, version, lint };
}
