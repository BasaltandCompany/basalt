import type { APIEvent } from "filesystem-routing/api";
import { createFixRequest } from "~/lib/security/finding-fix";
import { reviewerDeps } from "~/lib/reviewer/deps";
import { verifyFindingToken } from "~/lib/reviewer/audit";

// Request-fix-PR from a public finding result page. Auth is the same derived
// HMAC token the page itself was opened with; wrong/missing → 404 (the page
// 404s too, so the endpoint leaks nothing). Redirects back to the page with
// the outcome in the query string — no client JS involved.
export const POST = async (event: APIEvent) => {
	const url = new URL(event.request.url);
	const id = event.params!.findingId ?? "";
	const token = url.searchParams.get("t") ?? "";
	let d: ReturnType<typeof reviewerDeps>;
	try {
		d = reviewerDeps();
	} catch {
		return redirect(id, token, "Fix requests are temporarily unavailable.");
	}
	if (!id || !verifyFindingToken(d.env.webhookSecret, id, token)) {
		return new Response("Not found", { status: 404 });
	}
	try {
		await createFixRequest(d, { kind: "reviewer_finding", reviewerFindingId: id });
	} catch (err) {
		return redirect(id, token, err instanceof Error ? err.message : String(err));
	}
	return redirect(id, token);
};

function redirect(id: string, token: string, error?: string): Response {
	const qs = new URLSearchParams({ t: token });
	if (error) qs.set("error", error.slice(0, 200));
	else qs.set("requested", "1");
	return new Response(null, { status: 303, headers: { Location: `/f/${id}?${qs}` } });
}
