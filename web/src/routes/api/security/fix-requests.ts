import type { APIEvent } from "filesystem-routing/api";
import { getAuthedClient } from "~/lib/session";
import { createFixRequest } from "~/lib/security/finding-fix";
import { reviewerDeps } from "~/lib/reviewer/deps";

// One-click fix PRs. Called from /admin/security and /admin/github/reviews.
//   POST /api/security/fix-requests
//   { "findingId": "<uuid>" }  or  { "reviewId": "<uuid>" }
// Creates a fix_requests row and spawns the sandbox; the PR lands via the
// sandbox callback. 3 attempts per target per day (createFixRequest throws).
function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const POST = async (event: APIEvent) => {
	if ((await getAuthedClient()) === null) return json({ error: "Unauthorized" }, 401);
	let body: { findingId?: string; reviewId?: string };
	try {
		body = JSON.parse(await event.request.text());
	} catch {
		return json({ error: "Bad JSON" }, 400);
	}
	const source = body.findingId ? { kind: "security_finding" as const, findingId: body.findingId } : body.reviewId ? { kind: "pr_review" as const, reviewId: body.reviewId } : null;
	if (!source) return json({ error: "findingId or reviewId required" }, 400);
	try {
		const result = await createFixRequest(reviewerDeps(), source);
		return json({ ok: true, ...result });
	} catch (err) {
		return json({ error: String(err instanceof Error ? err.message : err) }, 400);
	}
};
