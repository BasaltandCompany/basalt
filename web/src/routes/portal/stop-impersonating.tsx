// No-JS form endpoint for the impersonation banner's exit button.
// No auth gate: dropping the client cookie is always safe, and the admin's own
// session is untouched, so exiting lands back in the dashboard.
import type { APIEvent, APIHandler } from "filesystem-routing/api";
import { redirect } from "@solidjs/web";
import { stopImpersonation } from "~/lib/impersonation-server";

export const POST: APIHandler = async (_: APIEvent) => {
	stopImpersonation();
	throw redirect("/admin");
};
