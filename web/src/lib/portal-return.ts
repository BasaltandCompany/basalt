const PROOF_REVIEW_PATH = /^\/portal\/proof\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Preserve only the internal proof-review destination through portal sign-in. */
export function proofReviewReturnTo(value: unknown): string | null {
	return typeof value === "string" && PROOF_REVIEW_PATH.test(value) ? value : null;
}

export function portalLoginUrl(returnTo: unknown): string {
	const path = proofReviewReturnTo(returnTo);
	return path ? `/portal/login?returnTo=${encodeURIComponent(path)}` : "/portal/login";
}

const RETURN_TO_KEY = "portal-returnTo";

/** Persist the validated proof path across the recovery-email round trip.
 *  Storage access can throw (Safari private mode, blocked settings) — the
 *  recovery flow must keep working without it, so every op is guarded. */
export function storeReturnTo(path: string): void {
	try {
		localStorage.setItem(RETURN_TO_KEY, JSON.stringify({ path, exp: Date.now() + 15 * 60_000 }));
	} catch {}
}

export function readReturnTo(): string | null {
	try {
		const stored = JSON.parse(localStorage.getItem(RETURN_TO_KEY) || "null");
		const path = proofReviewReturnTo(stored?.path);
		if (path && typeof stored.exp === "number" && stored.exp > Date.now()) return path;
		localStorage.removeItem(RETURN_TO_KEY);
	} catch {}
	return null;
}

export function clearReturnTo(): void {
	try {
		localStorage.removeItem(RETURN_TO_KEY);
	} catch {}
}
