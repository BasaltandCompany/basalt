// POST /api/security/notify   (x-cron-secret: CRON_SECRET)
// Body: { "company_id": "...", "week_of": "YYYY-MM-DD" }
// Called by the weekly scan workflow right after deliver.ts lands the report
// row — emails the company's active portal members via Resend (notify.ts).
import type { APIEvent } from "filesystem-routing/api";
import { sendSecurityReportEmail } from "~/lib/notify";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const POST = async (event: APIEvent) => {
	const secret = process.env.CRON_SECRET;
	if (!secret) return json({ error: "Not configured" }, 503);
	if (event.request.headers.get("x-cron-secret") !== secret) return json({ error: "Unauthorized" }, 401);

	let body: { company_id?: string; week_of?: string };
	try {
		body = await event.request.json();
	} catch {
		return json({ error: "Bad JSON" }, 400);
	}
	const companyId = String(body.company_id || "");
	const weekOf = String(body.week_of || "");
	if (!companyId || !/^\d{4}-\d{2}-\d{2}$/.test(weekOf)) return json({ error: "company_id and week_of (YYYY-MM-DD) required" }, 400);

	const result = await sendSecurityReportEmail({ companyId, weekOf });
	return json(result, result.ok ? 200 : 500);
};
