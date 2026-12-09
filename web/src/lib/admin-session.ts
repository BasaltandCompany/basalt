// Server-only: admin vs portal discriminator for the engine endpoints
// (/api/tx, /api/sync). Lives apart from lib/session.ts because that module
// is client-reachable (logout lazy-imports it) and must never pull ~/db —
// the client vite build cannot resolve bun's postgres driver.
import { getAuthedClient } from "./session";

/** Admin allowlist — explicit, never "not a portal member" (any Supabase
 *  account absent from clientMembers would otherwise pass). ADMIN_EMAILS is
 *  the authority in every environment; DEV_ADMIN_EMAIL is a local-dev
 *  convenience only (production must configure ADMIN_EMAILS, else deny). */
export function adminAllowlist(): string[] {
	const devFallback = process.env.NODE_ENV === "production" ? "" : (process.env.DEV_ADMIN_EMAIL ?? "");
	const raw = process.env.ADMIN_EMAILS ?? devFallback;
	return raw
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
}

/** An mc-* session is admin iff its Supabase email is on the allowlist.
 *  The OAuth consent page signs in any Supabase user with the same mc-*
 *  cookies the engine endpoints used to trust, so the session alone proves
 *  nothing — the allowlist is the role. Unset list fails closed with a
 *  loud log rather than an open fallback. */
export async function isAdminSession(): Promise<boolean> {
	const supabase = await getAuthedClient();
	if (!supabase) return false;
	const { data } = await supabase.auth.getUser();
	const email = data.user?.email?.toLowerCase();
	if (!email) return false;
	const allow = adminAllowlist();
	if (!allow.length) {
		console.error("isAdminSession: no ADMIN_EMAILS configured — denying all engine access");
		return false;
	}
	return allow.includes(email);
}
