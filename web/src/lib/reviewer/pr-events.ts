// pull_request webhook routing decisions. Pure module — testable without a
// server or DB.
/** Which pull_request actions run the review lanes. Force-pushes (rebase/
 *  amend) often skip `synchronize` server-side and surface as `edited`
 *  carrying `changes.head_sha` — those count as head updates too. */
export function prLanesRun(action: string, headChanged: boolean): boolean {
	return ["opened", "reopened", "synchronize"].includes(action) || (action === "edited" && headChanged);
}

/** True when an edited payload carries a head_sha change. */
export function headChangedOnEdit(payload: unknown): boolean {
	if (typeof payload !== "object" || payload === null) return false;
	const c = (payload as { changes?: { head_sha?: unknown } }).changes;
	return !!c && typeof c === "object" && "head_sha" in c;
}

/** Idempotency against double-delivery: the GitHub App's hook AND the org-level
 *  webhook both hit this endpoint, so every event arrives twice and the lanes
 *  (spawned sandboxes, comments) would run twice. Returns false when the same
 *  logical event was already claimed within the TTL window. */
export function claimEvent(store: Map<string, number>, key: string, now: number, ttlMs = 60_000): boolean {
	const prev = store.get(key);
	if (prev !== undefined && now - prev < ttlMs) return false;
	// Sweep expired claims first, so the capacity guard never evicts a LIVE
	// claim under a burst. Only if the store is still at capacity after the
	// sweep does the oldest claim go (memory wins; a re-executed event in a
	// >1000-key burst is a hazard we accept).
	if (store.size > 500) for (const [k, t] of store) if (now - t >= ttlMs) store.delete(k);
	if (store.size >= 1000) {
		const oldest = store.keys().next().value;
		if (oldest !== undefined) store.delete(oldest);
	}
	store.set(key, now);
	return true;
}

/** Deliverable/issue mirror eligibility, two-axis: the login must match the
 *  allowlist AND the identity type must fit it — app bot-logins (from
 *  REVIEWER_BOT_LOGIN) only count for GitHub "Bot" identities, human
 *  allowlist logins (REVIEWER_MIRROR_LOGINS) only for non-Bot identities.
 *  That closes slug-squatting: after an app rename the legacy slug becomes
 *  claimable as a regular User, and a User can never match a bot login.
 *  [bot] suffixes are normalized on both sides (GitHub appends [bot]). */
export function mirrorEligibleFor(
	author: { login?: string; type?: string } | undefined,
	botLogins: string,
	humanAllowlist: string,
): boolean {
	const login = author?.login;
	if (!login) return false;
	const norm = (s: string) => s.trim().toLowerCase().replace(/\[bot\]$/, "");
	const isBot = author?.type === "Bot";
	const list = isBot ? botLogins : humanAllowlist;
	const allowed = list.split(",").map(norm).filter(Boolean);
	return allowed.includes(norm(login));
}
