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
