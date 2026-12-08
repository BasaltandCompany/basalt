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
	store.set(key, now);
	if (store.size > 500) for (const [k, t] of store) if (now - t >= ttlMs) store.delete(k);
	return true;
}

/** Only bot-authored PRs and a small human allowlist may move deliverable/issue
 *  state. DEL-n/ISS-n keys are guessable and branch/body text is
 *  attacker-controllable, so an external PR author on a client repo must never
 *  be able to flip another tenant's deliverable. */
export function mirrorEligibleFor(authorLogin: string | undefined, allowlist: string): boolean {
	if (!authorLogin) return false;
	if (authorLogin.endsWith("[bot]")) return true;
	const allowed = allowlist.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
	return allowed.includes(authorLogin.toLowerCase());
}
