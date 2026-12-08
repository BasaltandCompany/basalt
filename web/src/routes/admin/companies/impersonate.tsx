// No-JS form endpoint: the admin company page posts impersonate forms natively.
// JS-free on purpose — session minting needs a full redirect anyway.
import type { APIEvent, APIHandler } from "filesystem-routing/api";
import { redirect } from "@solidjs/web";
import { requireAdmin } from "~/lib/admin-queries";
import { getCurrentUser } from "~/lib/session";
import { startImpersonation } from "~/lib/impersonation-server";

export const POST: APIHandler = async ({ request }: APIEvent) => {
	await requireAdmin();
	const user = await getCurrentUser();
	const fd = await request.formData();
	const memberId = String(fd.get("member_id") ?? "");
	const back = String(fd.get("back") || "/admin/companies");

	if (memberId) {
		const err = await startImpersonation(user?.email ?? "unknown", memberId);
		if (!err) throw redirect("/portal");
	}
	throw redirect(back);
};
