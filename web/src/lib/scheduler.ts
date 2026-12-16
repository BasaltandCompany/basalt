// Publish scheduler — one 60s ticker inside the dashboard process. Claims due
// docs (LinkedIn/newsletter) AND scheduled Gmail drafts atomically, dispatches
// each, then marks published/sent or failed (+ email alert). Stale in-flight
// rows (process died mid-dispatch) are failed after 5 min.
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "~/db";
import { docs, emailOutbox } from "~/db/schema";
import { alertEmail, alertPublishFailure, publishDoc } from "~/lib/publish";
import { sendOutboxInner } from "~/lib/email-outbox";
import { runSavedSearches } from "~/lib/saved-searches";
import { runWeeklyDigests } from "~/lib/weekly-digest";
import { runScheduledFunnels } from "~/lib/funnel-scheduler";
import { runDueDeepAudits } from "~/lib/reviewer/audit";
import { reviewerDeps } from "~/lib/reviewer/deps";
const TICK_MS = 60_000;
const STALE_MS = 5 * 60_000;

export async function tick(): Promise<{ docs: number; emails: number }> {
	let docsPublished = 0;
	let emailsSent = 0;

	// scheduled funnel + saved-search automation — pure code, fire-and-forget:
	// ai_signal batches hold Prospeo rate-limit slots (~10s/call — hours at 100+
	// items/day) and must never delay the publish/email work below. The atomic
	// lastEnrichAt / lastRunAt claims inside prevent double-runs; caches make
	// mid-batch crashes resume free.
	void runScheduledFunnels().catch((e) => {
		console.error("[scheduler] funnel automation failed:", e);
	});
	void runSavedSearches().catch((e) => {
		console.error("[scheduler] saved-search automation failed:", e);
	});
	void runWeeklyDigests().catch((e) => {
		console.error("[scheduler] weekly digest failed:", e);
	});
	// weekly deep security audits (bring-up + PoC proving) — opt-in per
	// installation; gates (7-day + monthly cap + in-flight dedupe) inside.
	// Fire-and-forget like funnels: a 25-minute sandbox job must never delay
	// the publish/email work below.
	try {
		void runDueDeepAudits(reviewerDeps()).catch((e) => {
			console.error("[scheduler] weekly deep audit failed:", e);
		});
	} catch {
		// reviewer env not configured — lane disabled
	}
	// reclaim crashed dispatches; clearing the token invalidates any in-flight
	// completion write, so a dead dispatch can never publish after the fact
	await db
		.update(docs)
		.set({ status: "failed", publishError: "dispatch stalled — requeued as failed, retry from the editor", dispatchToken: null })
		.where(and(eq(docs.status, "publishing"), lte(docs.updatedAt, new Date(Date.now() - STALE_MS))));

	// status guard MUST live in the outer WHERE, not just the id subquery: the
	// subquery is hashed at plan start, so a concurrent claim re-checks only the
	// outer quals (id unchanged → passes) and double-claims the same row.
	// dispatchToken marks ownership: completion/failure writes below only land
	// while the token still matches, so a stale-reclaimed or re-scheduled doc
	// is never overwritten by a dead dispatch (TLA+ DocPublish.tla fix).
	const dispatchToken = crypto.randomUUID();
	const due = db
		.select({ id: docs.id })
		.from(docs)
		.where(and(eq(docs.status, "scheduled"), lte(docs.scheduledFor, new Date())))
		.orderBy(docs.scheduledFor)
		.limit(10);
	const claimed = await db
		.update(docs)
		.set({ status: "publishing", publishError: null, dispatchToken })
		.where(and(inArray(docs.id, due), eq(docs.status, "scheduled")))
		.returning();

	for (const doc of claimed) {
		try {
			// mint the dispatch issue number BEFORE dispatch — the email template
			// shows "ISSUE NN" in its eyebrow (post-dispatch would be too late)
			if (doc.kind === "newsletter" && doc.issueNumber == null) {
				const [minted] = await db
					.update(docs)
					.set({ issueNumber: sql`(select coalesce(max(issue_number), 0) + 1 from docs where kind = 'newsletter')` })
					.where(eq(docs.id, doc.id))
					.returning({ issueNumber: docs.issueNumber });
				doc.issueNumber = minted?.issueNumber ?? null;
			}
			const externalId = await publishDoc(doc);
			// snapshot the live web version for newsletters — later edits change
			// `markdown` only; the page updates when it's republished. The Resend
			// broadcast id is kept as ops metadata (find the send in Resend).
			await db
				.update(docs)
				.set({
					status: "published",
					publishedAt: new Date(),
					...(doc.kind === "newsletter" ? { webMarkdown: doc.markdown } : {}),
					// broadcast ids are UUIDs ("web" returns "web", LinkedIn a post urn)
					...(doc.kind === "newsletter" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(externalId)
						? { resendBroadcastId: externalId }
						: {}),
				})
				.where(and(eq(docs.id, doc.id), eq(docs.status, "publishing"), eq(docs.dispatchToken, dispatchToken)));
			docsPublished++;
		} catch (err) {
			await db
				.update(docs)
				.set({ status: "failed", publishError: err instanceof Error ? err.message : String(err) })
				.where(and(eq(docs.id, doc.id), eq(docs.status, "publishing"), eq(docs.dispatchToken, dispatchToken)));
			await alertPublishFailure(doc, err);
		}
	}

	// scheduled Gmail sends — voice-lint gate already passed at schedule time,
	// so the tick sends unguarded. The atomic send claim lives in
	// sendOutboxInner now (draft/failed -> sending), so this only picks due
	// ids; a concurrent manual Send just loses the claim and is skipped.
	await db
		.update(emailOutbox)
		.set({ status: "failed", error: "scheduled send stalled — draft kept, hit Send to retry", dispatchToken: null })
		.where(and(eq(emailOutbox.status, "sending"), lte(emailOutbox.updatedAt, new Date(Date.now() - STALE_MS))));

	const dueDrafts = await db
		.select({ id: emailOutbox.id, toEmail: emailOutbox.toEmail, subject: emailOutbox.subject })
		.from(emailOutbox)
		.where(and(eq(emailOutbox.status, "draft"), lte(emailOutbox.sendAt, new Date())))
		.orderBy(emailOutbox.sendAt)
		.limit(10);

	for (const d of dueDrafts) {
		const r = await sendOutboxInner(d.id, undefined, { overrideLint: true });
		if (r.ok) emailsSent++;
		else if (!("blocked" in r) && !("skipped" in r)) {
			// early exits (no Gmail account, etc.) return without touching status —
			// don't leave the row stuck in 'sending' (it would wait for stale reclaim)
			await db
				.update(emailOutbox)
				.set({ status: "failed", error: r.error })
				.where(and(eq(emailOutbox.id, d.id), inArray(emailOutbox.status, ["sending", "draft"])));
			console.error(`[scheduler] scheduled email to ${d.toEmail} failed: ${r.error}`);
			await alertEmail(
				`Scheduled email failed: ${d.subject}`,
				`<p>Your scheduled email to <strong>${d.toEmail}</strong> (“${d.subject}”) failed to send.</p><pre>${r.error}</pre><p>The draft is kept (marked failed) in the Email tab — hit Send to retry.</p>`,
			);
		}
	}

	return { docs: docsPublished, emails: emailsSent };
}

const KEY = Symbol.for("madcactus.publish-scheduler");

export function startScheduler(): void {
	if (process.env.E2E === "1") {
		// e2e: the boot tick's digest/automation jobs deadlock fresh-seeded
		// login flows (weekly digest held project_updates while the first
		// admin login's SSR read them) and background writes break
		// deterministic fixtures. Playwright's webServer sets E2E=1.
		return;
	}
	const g = globalThis as Record<symbol, unknown>;
	if (g[KEY]) return;
	g[KEY] = true;
	setInterval(() => void tick().catch((e) => console.error("[scheduler] tick failed:", e)), TICK_MS).unref();
	void tick().catch((e) => console.error("[scheduler] initial tick failed:", e));
}
