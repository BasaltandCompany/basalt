// Server-only half of impersonation: session minting + audit writes.
// Split from impersonation.ts because these plain (non-"use server") functions
// use db, and the client bundle imports impersonation.ts for the banner query —
// keeping db (→ import "bun") in the client graph breaks the build.
import { eq } from "drizzle-orm";
import { db } from "~/db";
import { clientCompanyMembers, clientMembers, impersonationEvents } from "~/db/schema";
import { setCookie } from "~/lib/http";

const COOKIE_OPTS = {
	httpOnly: true,
	secure: false, // local dev, matches client-session.ts
	sameSite: "lax" as const,
	path: "/",
	// Short leash: a forgotten impersonation session shouldn't outlive the
	// verification it was minted for. Real client logins keep the 7-day TTL.
	maxAge: 60 * 60,
};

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
