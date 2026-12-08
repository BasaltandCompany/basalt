const PROOF_REVIEW_PATH = /^\/portal\/proof\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Preserve only the internal proof-review destination through portal sign-in. */
export function proofReviewReturnTo(value: unknown): string | null {
	return typeof value === "string" && PROOF_REVIEW_PATH.test(value) ? value : null;
}

export function portalLoginUrl(returnTo: unknown): string {
	const path = proofReviewReturnTo(returnTo);
	return path ? `/portal/login?returnTo=${encodeURIComponent(path)}` : "/portal/login";
}
