import type { APIEvent } from "filesystem-routing/api";
import { reviewerDeps } from "~/lib/reviewer/deps";
import { handleSandboxResult, verifyJobToken, type SandboxResultBody } from "~/lib/reviewer/sandbox";
import { handleFixResult, type FixResultBody } from "~/lib/reviewer/steward";
import { handleFindingFixResult, type FindingFixResultBody } from "~/lib/security/finding-fix";
import { handleAuditResult, type AuditResultBody } from "~/lib/reviewer/audit";
// Sandbox callback — ephemeral Fly Machines report deep-review results, PR
// steward fixes, and security-finding fix PRs here. Auth is the per-job HMAC
// token minted at spawn (no session, no app key ever reaches the machine).

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const POST = async (event: APIEvent) => {
	let d: ReturnType<typeof reviewerDeps>;
	try {
		d = reviewerDeps();
	} catch (e) {
		console.error("[sandbox-result] not configured:", e);
		return json({ error: "Not configured" }, 503);
	}
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(await event.request.text());
	} catch {
		return json({ error: "Bad JSON" }, 400);
	}
	// job-token check happens inside each handler, but every kind needs a
	// jobId + token — reject junk before dispatch
	if (!body.jobId || !body.jobToken || typeof body.jobId !== "string" || typeof body.jobToken !== "string") {
		return json({ error: "Unauthorized" }, 401);
	}
	if (!verifyJobToken(d.env.webhookSecret, body.jobId, body.jobToken)) {
		return json({ error: "Unauthorized" }, 401);
	}
	const kind = body.kind;
	const result =
		kind === "fix"
			? await handleFixResult(d, body as unknown as FixResultBody)
			: kind === "finding_fix"
				? await handleFindingFixResult(d.env.webhookSecret, body as unknown as FindingFixResultBody)
				: kind === "audit"
					? await handleAuditResult(d, body as unknown as AuditResultBody)
					: await handleSandboxResult(d, body as unknown as SandboxResultBody);
	return json(result, result.ok ? 200 : 401);
};
