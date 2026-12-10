import type { APIEvent } from "filesystem-routing/api";
import { and, eq } from "drizzle-orm";
import { db } from "~/db";
import { clientCompanyMembers, projects } from "~/db/schema";
import { isAdminSession } from "~/lib/admin-session";
import { getClient } from "~/lib/client-session";
import { supabaseService } from "~/lib/supabase";

/** Signed storage URL, authorized against the current company membership. */
export async function GET(event: APIEvent) {
	const path = new URL(event.request.url).searchParams.get("path");
	if (!path || path.split("/").some((part) => part === "." || part === "..")) return new Response("Invalid path", { status: 400 });
	// Admin = role on the account, not bare session — consent-page cookies
	// must fall through to the membership-scoped branch below.
	if (await isAdminSession()) return redirectToSignedUrl(path);
	const member = await getClient();
	const projectId = path.split("/")[0];
	if (!member || !/^[0-9a-f-]{36}$/i.test(projectId)) return new Response("Unauthorized", { status: 401 });
	const [project] = await db.select({ id: projects.id }).from(projects)
		.innerJoin(clientCompanyMembers, and(eq(clientCompanyMembers.companyId, projects.companyId), eq(clientCompanyMembers.memberId, member.id)))
		.where(eq(projects.id, projectId));
	if (!project || !path.startsWith(`${project.id}/`)) return new Response("File not found", { status: 404 });
	return redirectToSignedUrl(path);
}

async function redirectToSignedUrl(path: string) {
	const { data, error } = await supabaseService().storage.from("portal-docs").createSignedUrl(path, 3600);
	if (error || !data?.signedUrl) return new Response("File not found", { status: 404 });
	return new Response(null, { status: 302, headers: { Location: data.signedUrl, "Cache-Control": "no-store" } });
}
