import type { APIEvent } from "filesystem-routing/api";
import { eq, sql } from "drizzle-orm";
import { db } from "~/db";
import { clientCompanyMembers, clientMembers, companies } from "~/db/schema";
import { setApproved, setCompany } from "~/lib/reviewer/ledger";
import { getCurrentUser } from "~/lib/session";

// Post-installation gate for the Basalt Reviewer GitHub App — replaces the
// old service's OAuth bounce. GitHub's "Redirect URL after installation"
// points here; the installer signs in with their normal basalt account
// (admin OR portal — same Supabase session cookie), the email is matched to
// client_members, and the installation is mapped + auto-approved.
// No session → a page that asks them to log in and reopen this exact URL.
// No client membership → install stays pending for manual approval in
// /admin/github/installations.

function page(title: string, body: string, status = 200) {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — Basalt Reviewer</title></head><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.25rem">🪨 ${title}</h1>${body}<p style="color:#666;font-size:.85rem">Basalt Reviewer · automated code + security reviews</p></body></html>`;
	return new Response(html, { status, headers: { "Content-Type": "text/html" } });
}

async function memberCompanies(email: string): Promise<{ id: string; name: string }[]> {
	const [member] = await db
		.select({ id: clientMembers.id })
		.from(clientMembers)
		.where(sql`lower(${clientMembers.email}) = ${email.toLowerCase()} and ${clientMembers.isActive}`)
		.limit(1);
	if (!member) return [];
	return db
		.select({ id: companies.id, name: companies.name })
		.from(clientCompanyMembers)
		.innerJoin(companies, eq(companies.id, clientCompanyMembers.companyId))
		.where(eq(clientCompanyMembers.memberId, member.id));
}

async function approve(installationId: number, company: { id: string; name: string }) {
	await setCompany(installationId, company.id);
	await setApproved(installationId, true);
}

export const GET = async (event: APIEvent) => {
	const url = new URL(event.request.url);
	const installationId = Number(url.searchParams.get("installation_id"));
	if (!Number.isInteger(installationId) || installationId <= 0) {
		return page("Install received", "<p>Basalt didn't receive an installation id. Reviews start once your first PR opens.</p>");
	}

	const user = await getCurrentUser();
	if (!user) {
		return page(
			"One more step",
			`<p>Sign in to your Basalt account (the portal or dashboard), then <a href="${url.pathname}?installation_id=${installationId}">reopen this page</a> to connect <b>${installationId}</b> to your company.</p><p style="color:#666">No Basalt account? Contact Basalt — your install stays queued and reviews start after manual approval.</p>`,
		);
	}
	const email = user.email ?? "";
	const list = await memberCompanies(email);
	if (list.length === 0) {
		return page("No Basalt client account", `<p><b>${email}</b> is not linked to a Basalt client company. Your install stays pending — contact Basalt to get set up.</p>`, 403);
	}

	// POST: company chosen
	if (event.request.method === "POST") {
		const form = await event.request.formData();
		const chosen = list.find((c) => c.id === String(form.get("company_id") ?? ""));
		if (!chosen) return page("Sign-in error", "<p>That company is not linked to your account.</p>", 400);
		await approve(installationId, chosen);
		return page("You're all set", `<p><b>${chosen.name}</b> is connected — Basalt reviews (security section first) will appear on every pull request. Open a PR to see the first one.</p>`);
	}

	if (list.length === 1) {
		const [company] = list;
		if (!company) return page("Install error", "<p>No company found on your account.</p>", 400);
		await approve(installationId, company);
		return page("You're all set", `<p><b>${company.name}</b> is connected — Basalt reviews (security section first) will appear on every pull request. Open a PR to see the first one.</p>`);
	}

	// multiple companies → one tap to pick
	const buttons = list.map((c) => `<button name="company_id" value="${c.id}" style="display:block;width:100%;margin:.5rem 0;padding:.6rem">${c.name}</button>`).join("");
	return new Response(
		`<!doctype html><html><head><meta charset="utf-8"><title>Choose your company — Basalt Reviewer</title></head><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Connect to which company?</h1><form method="post">${buttons}</form><p style="color:#666">Signing in as ${email}</p></body></html>`,
		{ status: 200, headers: { "Content-Type": "text/html" } },
	);
};

export const POST = GET;
