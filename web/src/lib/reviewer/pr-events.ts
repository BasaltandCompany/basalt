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

/** Deliverable/issue mirror eligibility: EXACT login match against the
 *  configured list (rename-proof bot logins + human allowlist), with an
 *  optional [bot] suffix normalized on both sides — GitHub appends [bot] to
 *  app identities. No generic [bot]-suffix trust: third-party bots a client
 *  installs (dependabot) must not move state keyed on guessable DEL-n/ISS-n. */
export function mirrorEligibleFor(authorLogin: string | undefined, mirrorLogins: string): boolean {
	if (!authorLogin) return false;
	const norm = (s: string) => s.trim().toLowerCase().replace(/\[bot\]$/, "");
	const allowed = mirrorLogins.split(",").map(norm).filter(Boolean);
	return allowed.includes(norm(authorLogin));
}
