// GitHub PR webhook → deliverables and issues. The webhook payload carries
// everything we store; no GitHub API calls, no credentials beyond the webhook
// secret. Matching mirrors Linear's model: the DEL-<n> / ISS-<n> key in the
// branch name, PR title, or body links the PR to that record, and PR events
// (open or merge) park it at review / in_review — Collin completes manually.
// (The Pi extension moves targets to in_progress when an agent starts.)
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { deliverables, githubInstallations, issues, pullRequests } from "~/db/schema";
import { linkComponents } from "~/lib/entity-links";
import { logIssueEvents } from "~/lib/issue-events";

export type PullRequestPayload = {
	action: string;
	pull_request: {
		id: number;
		number: number;
		title: string;
		state: "open" | "closed";
		merged: boolean;
		html_url: string;
		body: string | null;
		user?: { login?: string };
		head: { ref: string };
		draft?: boolean;
	};
	repository?: { full_name?: string; owner?: { login?: string } };
	installation?: { id?: number };
};

export type InstallationPayload = {
	action: string;
	installation: {
		id: number;
		account?: { login?: string };
		repository_selection?: string;
	};
};

/** Actions the webhook acts on; GitHub sends ~20 others (assigned, labeleled…) */
const ACTIONS = new Set(["opened", "reopened", "edited", "synchronize", "closed"]);

/** \b so "MODEL-12" doesn't match; case-insensitive so humans win. */
const DELIVERABLE_KEY_RE = /\bDEL-(\d+)\b/gi;
const ISSUE_KEY_RE = /\bISS-(\d+)\b/gi;

/** All DEL-<n> numbers referenced across branch, title, body, deduped. */
export function parseDeliverableNumbers(pr: {
	head: { ref: string };
	title: string;
	body: string | null;
}): number[] {
	return parseKeyNumbers(DELIVERABLE_KEY_RE, pr);
}

/** All ISS-<n> numbers referenced across branch, title, body, deduped. */
export function parseIssueNumbers(pr: {
	head: { ref: string };
	title: string;
	body: string | null;
}): number[] {
	return parseKeyNumbers(ISSUE_KEY_RE, pr);
}

function parseKeyNumbers(
	re: RegExp,
	pr: { head: { ref: string }; title: string; body: string | null },
): number[] {
	const haystack = `${pr.head.ref}\n${pr.title}\n${pr.body ?? ""}`;
	const seen = new Set<number>();
	for (const m of haystack.matchAll(re)) {
		seen.add(Number(m[1]));
	}
	return [...seen];
}

/** Deliverable status automation. Returns the new status or null = keep.
 *  The Pi extension owns planned → in_progress when an agent starts; PR open
 *  and merge both park it at review — Collin completes manually (multi-PR
 *  deliverables stay in review until checked off). blocked/completed never
 *  regressed; closed-without-merge is a no-op. */
export function nextDeliverableStatus(
	current: string,
	action: string,
	merged: boolean,
	draft = false,
): "review" | null {
	// Draft PRs aren't "in review" — but GitHub allows merging a draft directly,
	// and a merged draft never emits ready_for_review, so the merge must still move it.
	if (draft && !(action === "closed" && merged)) return null;
	if (action === "opened" || action === "reopened" || action === "ready_for_review") {
		// Only targets the agent already started advance to review — /started owns
		// planned → in_progress, so the ladder never skips a state.
		return current === "in_progress" ? "review" : null;
	}
	if (action === "closed" && merged) {
		return current === "planned" || current === "in_progress" ? "review" : null;
	}
	return null;
}

/** Issue status automation — same no-regression rule as deliverables:
 *  the Pi extension owns backlog/todo → in_progress when an agent starts; PR
 *  open and merge both park it at in_review — done is a manual check-off.
 *  in_review/done/canceled never regress; closed-without-merge is a no-op. */
export function nextIssueStatus(
	current: string,
	action: string,
	merged: boolean,
	draft = false,
): "in_review" | null {
	if (draft && !(action === "closed" && merged)) return null;
	if (action === "opened" || action === "reopened" || action === "ready_for_review") {
		return current === "in_progress" ? "in_review" : null;
	}
	if (action === "closed" && merged) {
		return current === "backlog" || current === "todo" || current === "in_progress" ? "in_review" : null;
	}
	return null;
}

/** Upsert the PR mirror, link every referenced deliverable AND issue, move statuses.
 *  Idempotent: githubId upsert + onConflictDoNothing links, so webhook
 *  redelivery changes nothing. */
export async function applyPullRequest(
	payload: PullRequestPayload,
): Promise<{ linked: number; statusChanged: number }> {
	if (!ACTIONS.has(payload.action)) return { linked: 0, statusChanged: 0 };
	const pr = payload.pull_request;
	const repo = payload.repository?.full_name ?? "";
	const author = pr.user?.login ?? "unknown";

	const [row] = await db
		.insert(pullRequests)
		.values({
			githubId: pr.id,
			repo,
			number: pr.number,
			title: pr.title,
			state: pr.state,
			merged: pr.merged,
			url: pr.html_url,
			author,
			headBranch: pr.head.ref,
		})
		.onConflictDoUpdate({
			target: pullRequests.githubId,
			set: { repo, number: pr.number, title: pr.title, state: pr.state, merged: pr.merged, url: pr.html_url, author, headBranch: pr.head.ref },
		})
		.returning();

	// Self-healing installation mirror: PRs may arrive before/without an
	// installation event (apps installed before this feature).
	if (payload.installation?.id) {
		await upsertInstallation({
			id: payload.installation.id,
			account: { login: payload.repository?.owner?.login },
		});
	}

	let linked = 0;
	let statusChanged = 0;
	for (const n of parseDeliverableNumbers(pr)) {
		const [d] = await db.select().from(deliverables).where(eq(deliverables.number, n)).limit(1);
		if (!d) {
			console.log(`[github-prs] DEL-${n} not found (${repo}#${pr.number})`);
			continue;
		}
		await linkComponents(
			{ kind: "deliverable", id: d.id },
			{ kind: "pull_request", id: row.id },
			{ linkType: "pr", createdBy: "agent" },
		);
		linked++;
		const to = nextDeliverableStatus(d.status, payload.action, pr.merged, pr.draft === true);
		if (to && to !== d.status) {
			await db.update(deliverables).set({ status: to }).where(eq(deliverables.id, d.id));
			statusChanged++;
		}
	}
	for (const n of parseIssueNumbers(pr)) {
		const [i] = await db.select().from(issues).where(eq(issues.number, n)).limit(1);
		if (!i) {
			console.log(`[github-prs] ISS-${n} not found (${repo}#${pr.number})`);
			continue;
		}
		await linkComponents(
			{ kind: "issue", id: i.id },
			{ kind: "pull_request", id: row.id },
			{ linkType: "pr", createdBy: "agent" },
		);
		await logIssueEvents([{ issueId: i.id, actor: "github", type: "linked_pr", toValue: `${repo}#${pr.number}` }]);
		linked++;
		const to = nextIssueStatus(i.status, payload.action, pr.merged, pr.draft === true);
		if (to && to !== i.status) {
			await db.update(issues).set({ status: to }).where(eq(issues.id, i.id));
			await logIssueEvents([{ issueId: i.id, actor: "github", type: "status", fromValue: i.status, toValue: to }]);
			statusChanged++;
		}
	}
	return { linked, statusChanged };
}

function upsertInstallation(installation: InstallationPayload["installation"]) {
	return db
		.insert(githubInstallations)
		.values({
			installationId: installation.id,
			accountLogin: installation.account?.login ?? "",
			repoSelection: installation.repository_selection ?? "",
		})
		.onConflictDoUpdate({
			target: githubInstallations.installationId,
			set: {
				accountLogin: installation.account?.login ?? "",
				repoSelection: installation.repository_selection ?? "",
			},
		});
}

/** installation.created → mirror, installation.deleted → forget. Other
 *  installation actions (suspend, new_permissions_accepted) are no-ops. */
export async function applyInstallation(payload: InstallationPayload): Promise<{ ok: boolean }> {
	if (payload.action === "created") {
		await upsertInstallation(payload.installation);
	} else if (payload.action === "deleted") {
		await db.delete(githubInstallations).where(eq(githubInstallations.installationId, payload.installation.id));
	}
	return { ok: true };
}

/** CSRF state for redirects WE initiate to GitHub's authorize URL
 *  (/api/github/authorize): timestamp + HMAC under the webhook secret.
 *  Install-initiated callbacks (GitHub → us, no state) are instead guarded
 *  by the confirm step on the link page. */
export function makeGithubAuthState(secret: string, now = Date.now()): string {
	const ts = String(Math.floor(now / 1000));
	const sig = createHmac("sha256", secret).update(ts).digest("hex").slice(0, 32);
	return `${ts}.${sig}`;
}

export function verifyGithubAuthState(
	state: string,
	secret: string,
	maxAgeSec = 600,
	now = Date.now(),
): boolean {
	const [ts, sig] = state.split(".");
	if (!ts || !sig || !/^\d+$/.test(ts)) return false;
	if (Math.floor(now / 1000) - Number(ts) > maxAgeSec) return false;
	const expected = createHmac("sha256", secret).update(ts).digest("hex").slice(0, 32);
	const a = Buffer.from(sig, "hex");
	const b = Buffer.from(expected, "hex");
	return a.length === b.length && timingSafeEqual(a, b);
}

export type GithubIdentity = { githubId: number; login: string };

/** Exchange the user-authorization code for the GitHub user behind it.
 *  Only needs client_id/client_secret — no app private key. The user token
 *  is used once here and discarded; we store the identity, not the token. */
export async function exchangeGithubCode(code: string): Promise<GithubIdentity> {
	const clientId = process.env.GITHUB_APP_CLIENT_ID;
	const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
	if (!clientId || !clientSecret) throw new Error("GITHUB_APP_CLIENT_ID / GITHUB_APP_CLIENT_SECRET not set");
	const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "application/json" },
		body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
	});
	const tokenJson = (await tokenRes.json()) as { access_token?: string; error_description?: string };
	if (!tokenJson.access_token) {
		throw new Error(tokenJson.error_description ?? "GitHub code exchange failed");
	}
	const userRes = await fetch("https://api.github.com/user", {
		headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: "application/vnd.github+json" },
	});
	const user = (await userRes.json()) as { id?: number; login?: string };
	if (!user.id || !user.login) throw new Error("GitHub /user lookup failed");
	return { githubId: user.id, login: user.login };
}
