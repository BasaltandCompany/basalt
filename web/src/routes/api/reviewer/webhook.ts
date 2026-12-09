import type { APIEvent } from "filesystem-routing/api";
import { isBotAuthor, type CheckSuiteEvent, type InstallationEvent, type IssueCommentEvent, type PullRequestEvent, verifySignature } from "~/lib/reviewer/github";
import { db } from "~/db";
import { webhookClaims } from "~/db/schema";
import { sql } from "drizzle-orm";
import { applyPullRequest } from "~/lib/github-prs";
import { reviewerDeps } from "~/lib/reviewer/deps";
import { deleteInstallation, findInstallationIdByOwner, upsertInstallation } from "~/lib/reviewer/ledger";
import { runFastLane } from "~/lib/reviewer/review";
import { isBotMention, runAskLane } from "~/lib/reviewer/ask";
import { runAuditLane } from "~/lib/reviewer/audit";
import { claimEvent, headChangedOnEdit, mirrorEligibleFor, prLanesRun } from "~/lib/reviewer/pr-events";
import { markStopped1h, maybeFixConflict, runFixLane } from "~/lib/reviewer/steward";
import { runDeepLane, stopFixFor } from "~/lib/reviewer/sandbox";
import { getAuthedClient } from "~/lib/session";

// Basalt Reviewer GitHub App webhook (moved from BasaltandCompany/reviewer —
// the Fly app is gone; this is the only receiver now). Setup: webhook URL
// <host>/api/reviewer/webhook, secret in REVIEWER_WEBHOOK_SECRET, events:
// pull_request, issue_comment, installation, check_suite.
// Setup URL ("Redirect after install"): <host>/api/reviewer/install
function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Shared dedupe claim — lives in the ledger DB (webhook_claims), so it holds
// across Fly instances and rolling deploys, not just within one process.
async function claimWebhookEvent(key: string): Promise<boolean> {
	try {
		// Sweep expired claims opportunistically; the TTL bounds the table.
		await db.execute(sql`delete from webhook_claims where claimed_at < now() - interval '2 minutes'`);
		const inserted = await db.insert(webhookClaims).values({ key }).onConflictDoNothing().returning({ key: webhookClaims.key });
		return inserted.length > 0;
	} catch (e) {
		// If the claim store is unreachable, process the event rather than
		// dropping it — a rare double-run beats a dropped security lane.
		console.error("[dedupe] claim store unavailable, processing event:", e);
		return true;
	}
}

export const POST = async (event: APIEvent) => {
	const d = (() => {
		try {
			return reviewerDeps();
		} catch (e) {
			console.error("[reviewer-webhook] not configured:", e);
			return null;
		}
	})();
	if (!d) return json({ error: "Not configured" }, 503);
	const env = d.env;
	const raw = await event.request.text();
	if (!verifySignature(env.webhookSecret, raw, event.request.headers.get("x-hub-signature-256"))) {
		return json({ error: "Unauthorized" }, 401);
	}
	let payload: unknown;
	try {
		payload = JSON.parse(raw);
	} catch {
		return json({ error: "Bad JSON" }, 400);
	}
	const eventName = event.request.headers.get("x-github-event");

	// Double-delivery guard: the app's hook and the org-level webhook both
	// hit this endpoint, so the same logical event can arrive twice within
	// seconds and would run the lanes (sandbox spawns, comments) twice.
	const dedupeKey = (() => {
		// Identity discriminators + missing-id guard: a malformed payload with no
		// id must NOT claim a shared key like 'pr:undefined:opened:' (it would
		// dedupe unrelated events) — process it without dedupe instead.
		const p = payload as { comment?: { id?: number }; pull_request?: { id?: number; head?: { sha?: string }; updated_at?: string }; check_suite?: { id?: number; head_sha?: string }; installation?: { id?: number }; action?: string };
		if (eventName === "issue_comment") return p.comment?.id == null ? null : `ic:${p.comment.id}`;
		if (eventName === "pull_request") return p.pull_request?.id == null ? null : `pr:${p.pull_request.id}:${p.action}:${p.pull_request?.head?.sha ?? ""}${p.action === "edited" ? `:${p.pull_request?.updated_at ?? ""}` : ""}`;
		if (eventName === "check_suite") return (p.check_suite?.id == null && p.check_suite?.head_sha == null) ? null : `cs:${p.check_suite?.id ?? p.check_suite?.head_sha}:${p.action}`;
		if (eventName === "installation") return p.installation?.id == null ? null : `in:${p.installation.id}:${p.action}`;
		return null;
	})();
	if (dedupeKey && !(await claimWebhookEvent(dedupeKey))) {
		return json({ ok: true, deduped: true });
	}

	if (eventName === "installation") {
		const p = payload as InstallationEvent;
		if (p.action === "created") await upsertInstallation(p.installation.id, p.installation.account?.login ?? "");
		else if (p.action === "deleted") await deleteInstallation(p.installation.id);
		return json({ ok: true });
	}

	// Org-level webhooks (our fallback delivery path when the GitHub App's
	// own hook is dark) omit the installation block entirely. Resolve the
	// installation from the ledger by repo owner so the lanes still run.
	if (!(payload as { installation?: { id: number } }).installation) {
		const repo = (payload as { repository?: { full_name?: string } })?.repository?.full_name;
		const owner = repo?.split("/")[0];
		const id = owner ? await findInstallationIdByOwner(owner) : null;
		if (id) (payload as { installation: { id: number } }).installation = { id };
	}

	if (eventName === "pull_request") {
		const p = payload as PullRequestEvent;
		// Deliverable/company-page mirror — only state-changing actions (plus
		// edited so title/body updates stay in sync), and only for bot authors
		// or the human allowlist: DEL-n/ISS-n keys are guessable and branch/body
		// text is attacker-controllable, so external PR authors must never move
		// deliverable state (cross-tenant). (This app is the single webhook now.)
		// Explicit shape adaptation (no casts) so the compiler guards the handoff.
		const MIRROR_ACTIONS = ["opened", "reopened", "synchronize", "closed", "edited"];
		// Eligibility = the rename-proof bot logins (REVIEWER_BOT_LOGIN) plus the
		// human allowlist (REVIEWER_MIRROR_LOGINS) — exact-match, so third-party
		// bots a client installs (dependabot) can never move deliverable state.
		if (MIRROR_ACTIONS.includes(p.action) && mirrorEligibleFor(p.pull_request.user, d.env.botLogin, process.env.REVIEWER_MIRROR_LOGINS ?? "")) {
			// Awaited (cheap DB write) but failure is NOT fatal and NOT a 500:
			// GitHub does not automatically redeliver failed webhook deliveries,
			// so a 500 would permanently skip the lanes for this event. Fall
			// through to the lanes; the claim stays, so the duplicate delivery
			// from the second hook can't double-run them. The mirror resyncs on
			// the PR's next state event.
			try {
				await applyPullRequest({
					action: p.action,
					pull_request: {
						id: p.pull_request.id,
						number: p.pull_request.number,
						title: p.pull_request.title,
						state: p.pull_request.state === "closed" ? "closed" : "open",
						merged: p.pull_request.merged === true,
						html_url: p.pull_request.html_url,
						body: p.pull_request.body,
						user: p.pull_request.user,
						head: { ref: p.pull_request.head.ref },
					},
					repository: { full_name: p.repository.full_name, owner: p.repository.owner },
					installation: p.installation,
				});
			} catch (err) {
				console.error("[mirror] failed — continuing to lanes:", err);
			}
		}
		if (prLanesRun(p.action, headChangedOnEdit(payload))) {
			void runFastLane(d, p).catch((err) => console.error("[fast]", err));
			// Audit lane (OpenSec-style): silently degrades — the fast review is the contract
			void runAuditLane(d, p).catch((err) => console.error("[audit]", err));
			if (p.action === "synchronize") void maybeFixConflict(d, p).catch((err) => console.error("[steward]", err));
		}
		return json({ ok: true, queued: prLanesRun(p.action, headChangedOnEdit(payload)) });
	}

	if (eventName === "check_suite") {
		const p = payload as CheckSuiteEvent;
		const failed = p.action === "completed" && (p.check_suite.conclusion === "failure" || p.check_suite.conclusion === "timed_out");
		const installationId = p.installation?.id;
		if (failed && installationId) {
			for (const pr of p.check_suite.pull_requests ?? []) {
				void runFixLane(d, { installationId, repo: p.repository.full_name, prNumber: pr.number, trigger: "checks" }).catch((err) => console.error("[steward]", err));
			}
		}
		return json({ ok: true });
	}

	if (eventName === "issue_comment") {
		const p = payload as IssueCommentEvent;
		const body = p.comment.body.trimStart();
		const bot = isBotAuthor(p.comment.user?.login); // the bot's own comments never trigger lanes
		if (p.action === "created" && p.issue.pull_request && !bot) {
			const repo = p.repository.full_name;
			const prNumber = p.issue.number;
			const installationId = p.installation?.id;
			if (body.startsWith("/review")) {
				void runDeepLane(d, p).catch((err) => console.error("[deep]", err));
				return json({ ok: true, queued: true });
			}
			if (body.startsWith("/ship")) {
				// the loop demo: deep review → (if problems) one fix → approvals
				void runDeepLane(d, p, { chainFix: true }).catch((err) => console.error("[deep]", err));
				return json({ ok: true, queued: true });
			}
			if (body.startsWith("/fix") || /^@basalt stop\b/i.test(body)) {
				const stop = /^@basalt stop\b/i.test(body) || /^\/fix\s+stop\b/i.test(body);
				const instruction = stop ? null : body.replace(/^\/fix\b\s*/, "").trim() || null;
				void (async () => {
					if (!installationId) return;
					const token = await d.gh.installToken(installationId);
					if (!stop && p.comment.user?.login && !(await d.gh.hasWriteAccess(repo, p.comment.user.login, token))) return; // no push rights, no lane
					if (stop) {
						const stopped = stopFixFor(repo, prNumber);
						markStopped1h(repo, prNumber);
						if (stopped) await d.gh.comment(repo, prNumber, "Basalt steward stepping back — the in-flight fix will not push.", token);
						return;
					}
					await runFixLane(d, { installationId, repo, prNumber, trigger: "manual", instruction });
				})().catch((err) => console.error("[steward]", err));
				return json({ ok: true, queued: true });
			}
			if (isBotMention(body, env.botLogin) && installationId) {
				void runAskLane(d, p).catch((err) => console.error("[ask]", err));
				return json({ ok: true, queued: true });
			}
		}
		return json({ ok: true, ignored: true });
	}

	return json({ ok: true, ignored: true });
};
