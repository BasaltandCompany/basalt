import type { APIEvent } from "filesystem-routing/api";
import { ingestFindings, type FindingsPayload } from "~/lib/security/findings-ingest";

// Weekly security scan findings ingestion. The GitHub Actions workflow (in
// this repo: .github/workflows/weekly-security-report.yml) POSTs each
// client's findings.json here after its scan.
//   POST /api/security/findings   (x-cron-secret: CRON_SECRET)
// Upserts by (companyId, fingerprint); absent live findings flip to fixed.
function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const POST = async (event: APIEvent) => {
	const secret = process.env.CRON_SECRET;
	if (!secret) return json({ error: "Not configured" }, 503);
	if (event.request.headers.get("x-cron-secret") !== secret) return json({ error: "Unauthorized" }, 401);

	let payload: FindingsPayload;
	try {
		payload = JSON.parse(await event.request.text());
	} catch {
		return json({ error: "Bad JSON" }, 400);
	}
	if (!payload?.client?.slug || !Array.isArray(payload.findings) || !payload.date) {
		return json({ error: "Expected scan.ts findings.json payload" }, 400);
	}
	const result = await ingestFindings(payload);
	return json({ ok: true, ...result });
};
