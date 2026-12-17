import { getCookie, setCookie } from "~/lib/http";
import { and, eq, sql } from "drizzle-orm";
import { db, raw } from "~/db";
import { clientMembers } from "~/db/schema";
import { supabaseAdmin } from "./supabase";
import { signClientSession, verifyClientSession } from "./client-session-token";

const COOKIE_NAME = "mc-client-session";
const COOKIE_OPTS = {
	httpOnly: true,
	secure: process.env.NODE_ENV === "production",
	sameSite: "lax" as const,
	path: "/",
	maxAge: 60 * 60 * 24 * 7,
};

export type ClientMemberSession = {
	id: string;
	name: string;
	email: string;
};

/** Returns the authenticated member record, or null. */
export async function getClient(): Promise<ClientMemberSession | null> {
	const memberId = verifyClientSession(getCookie(COOKIE_NAME), process.env.SUPABASE_SERVICE_KEY ?? "");
	if (!memberId) return null;

	const [member] = await db
		.select({
			id: clientMembers.id,
			name: clientMembers.name,
			email: clientMembers.email,
		})
		.from(clientMembers)
		.where(and(eq(clientMembers.id, memberId), eq(clientMembers.isActive, true)))
		.limit(1);

	return member ?? null;
}

export async function clientSignIn(email: string, password: string) {
	const emailLower = email.toLowerCase();
	// Supabase Auth is the password gate; this lookup authorizes that the Supabase
	// user maps to a real, active portal member before issuing a session.
	const [row] = await db
		.select({ id: clientMembers.id, isActive: clientMembers.isActive })
		.from(clientMembers)
		.where(eq(clientMembers.email, emailLower))
		.limit(1);

	if (!row || !row.isActive) return { error: "Invalid credentials" };

	// Never-confirmed members have no usable password, but GoTrue checks the
	// password before email confirmation, so a wrong guess returns plain
	// invalid_credentials — detect the setup state up front instead.
	const [authUser] = await raw<{ email_confirmed_at: string | null }>(
		sql`select email_confirmed_at from auth.users where lower(email) = ${emailLower} limit 1`,
	);
	if (authUser && !authUser.email_confirmed_at)
		return { error: "Looks like you haven't set a password yet.", needsSetup: true };

	try {
		const { error } = await supabaseAdmin().auth.signInWithPassword({
			email: emailLower,
			password,
		});
		if (error) {
			return { error: "Invalid credentials" };
		}
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		if (msg.includes("aborted") || msg.includes("timeout"))
			return { error: "Request timed out. Please try again." };
		return { error: "Something went wrong. Please try again." };
	}

	setClientSessionCookie(row.id);
	return { error: null };
}

/** Issues the portal session cookie (login + invite activation). */
export function setClientSessionCookie(memberId: string) {
	setCookie(COOKIE_NAME, signClientSession(memberId, process.env.SUPABASE_SERVICE_KEY ?? ""), COOKIE_OPTS);
}

export async function clientSignOut() {
	setCookie(COOKIE_NAME, "", { ...COOKIE_OPTS, maxAge: 0 });
}
