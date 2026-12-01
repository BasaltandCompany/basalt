// Client impersonation — admins can view the portal as one of their client's
// members to verify what clients actually see (e.g. weekly security reports).
// Rides the same mc-client-session cookie the portal already reads, so zero
// changes to query auth paths. Every start is recorded in impersonation_events.
import { getCookie, setCookie } from "~/lib/http";
import { eq } from "drizzle-orm";
import { query } from "@solidjs/router";
import { db } from "~/db";
import { clientCompanyMembers, clientMembers, impersonationEvents } from "~/db/schema";
import { getCurrentUser } from "~/lib/session";

const COOKIE_OPTS = {
	httpOnly: true,
	secure: false, // local dev, matches client-session.ts
	sameSite: "lax" as const,
	path: "/",
	// Short leash: a forgotten impersonation session shouldn't outlive the
	// verification it was minted for. Real client logins keep the 7-day TTL.
	maxAge: 60 * 60,
};

/** True when the browser holds both an admin Supabase session and a client
 *  session — i.e. the portal is being viewed via impersonation, not a real
 *  client login. Drives the banner + exit button in PortalLayout. */
export const getImpersonatingQuery = query(async () => {
	"use server";
	return !!(getCookie("mc-client-session") && (await getCurrentUser()));
}, "impersonating");

/** Mints the impersonation session and records the audit event.
 *  Returns an error string, or null on success. Caller redirects. */
export async function startImpersonation(adminEmail: string, memberId: string): Promise<string | null> {
	const [member] = await db
		.select({ id: clientMembers.id, isActive: clientMembers.isActive })
		.from(clientMembers)
		.where(eq(clientMembers.id, memberId))
		.limit(1);
	if (!member || !member.isActive) return "Member not found or inactive";

	const [membership] = await db
		.select({ companyId: clientCompanyMembers.companyId })
		.from(clientCompanyMembers)
		.where(eq(clientCompanyMembers.memberId, memberId))
		.limit(1);

	setCookie("mc-client-session", memberId, COOKIE_OPTS);
	await db.insert(impersonationEvents).values({
		adminEmail,
		memberId,
		companyId: membership?.companyId ?? null,
	});
	return null;
}

/** Drops the impersonation session. The admin's own session (mc-access-token)
 *  is untouched, so exiting lands back in the dashboard. */
export function stopImpersonation() {
	setCookie("mc-client-session", "", { ...COOKIE_OPTS, maxAge: 0 });
}
