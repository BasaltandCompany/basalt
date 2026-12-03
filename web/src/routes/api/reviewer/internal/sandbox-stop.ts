import type { APIEvent } from "filesystem-routing/api";
import { reviewerDeps } from "~/lib/reviewer/deps";
import { getPending, pendingStopped, verifyJobToken } from "~/lib/reviewer/sandbox";

// Sandbox stop-check — the runner polls this before pushing a fix.
// `@basalt stop` on the PR marks the pending job stopped in memory (webhook
// handler); this endpoint only reports. Unknown/absent job → stopped (the
// result can't be processed anyway).
export const GET = async (event: APIEvent) => {
	const { env } = reviewerDeps();
	const url = new URL(event.request.url);
	const jobId = url.searchParams.get("jobId") ?? "";
	const token = url.searchParams.get("jobToken") ?? "";
	if (!jobId || !verifyJobToken(env.webhookSecret, jobId, token)) {
		return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
	}
	return new Response(JSON.stringify({ stopped: !getPending(jobId) || pendingStopped(jobId) }), { headers: { "Content-Type": "application/json" } });
};
