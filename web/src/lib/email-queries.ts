import { query, formAction, revalidate } from "@solidjs/router";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "~/db";
import { emailOutbox } from "~/db/schema";
import { requireAdmin } from "~/lib/admin-session";
import { getPrimaryAccount, listInbox, listSent, syncAccount } from "~/lib/gmail";
async function requireAccount() {
	const account = await getPrimaryAccount();
	if (!account) throw new Error("NO_ACCOUNT: connect Gmail first (Email → Connect)");
	return account;
}

export const getEmailStatusQuery = query(async () => {
	"use server";
	await requireAdmin();
	const account = await getPrimaryAccount();
	return account ? { email: account.email, lastSyncAt: account.lastSyncAt } : null;
}, "email-status");

/** Account ids with a sync currently running (see triggerSyncIfStale). */
const syncingAccounts = new Set<string>();

/** Kick a Gmail sync if the account is stale (>10min) — fire-and-forget.
 *  No background worker at this volume: the Fly machine that runs this also
 *  auto-stops when idle, so a cron-style syncer would be dead anyway. Instead
 *  every page that consumes synced mail (email tab, outreach board) pokes
 *  this on load; the in-flight guard keeps repeated reads from stacking
 *  concurrent syncs (lastSyncAt only updates at the end). Fresh rows land on
 *  the NEXT load — callers render from what's already in the DB. */
export async function triggerSyncIfStale(): Promise<void> {
	// "use server" keeps this server-only: without it the directive-less export
	// travels into the client graph when admin-queries imports it, dragging
	// the db chain into the bundle (check-client-bundle trips).
	"use server";
	const account = await getPrimaryAccount();
	if (!account) return;
	const stale = !account.lastSyncAt || Date.now() - account.lastSyncAt.getTime() > 10 * 60_000;
	if (stale && !syncingAccounts.has(account.id)) {
		syncingAccounts.add(account.id);
		void syncAccount(account)
			.catch(() => {})
			.finally(() => syncingAccounts.delete(account.id));
	}
}

export const getInboxQuery = query(async (opts: { q?: string } = {}) => {
	"use server";
	await requireAdmin();
	const account = await getPrimaryAccount();
	if (!account) return { connected: false as const, threads: [], drafts: [], sent: [], outbox: [] };
	await triggerSyncIfStale();
	// Gmail's search index covers the whole mailbox — non-archived matches stay
	// in `threads` (Inbox tab), sent matches ride along in `sent` (Sent tab).
	const matches = await listInbox(account, { q: opts.q });
	const threads = opts.q ? matches.filter((t) => !t.archived) : matches;
	// sendAt must be null: a scheduled draft lives in the Outbox only — one
	// place at a time
	const drafts = await db
		.select()
		.from(emailOutbox)
		// failed too: a manual send that 403'd (sendAt still null) must stay in the
		// Drafts list for retry, not vanish like it did to the BCW weekly digest
		.where(and(inArray(emailOutbox.status, ["draft", "failed"]), isNull(emailOutbox.sendAt)))
		.orderBy(desc(emailOutbox.createdAt));
	// Outbox — the scheduled-send queue (status≠sent; sent mail lives in the
	// Sent tab via Gmail sync). Failed scheduled sends stay visible here.
	const outbox = await db
		.select()
		.from(emailOutbox)
		.where(and(isNotNull(emailOutbox.sendAt), ne(emailOutbox.status, "sent")))
		.orderBy(asc(emailOutbox.sendAt));
	let sent = await listSent(account);
	if (opts.q) {
		const hits = new Set(matches.map((t) => t.id));
		sent = sent.filter((s) => hits.has(s.thread.id));
	}
	return { connected: true as const, threads, drafts, sent, outbox };
}, "email-inbox");

export const syncEmailAction = formAction(async () => {
	"use server";
	await requireAdmin();
	const account = await requireAccount();
	const out = await syncAccount(account);
	// the header reads email-status — without this the button synced but the
	// "last sync" timestamp stayed stale until a full reload
	await revalidate(getEmailStatusQuery.key);
	return out;
}, "syncEmail");

