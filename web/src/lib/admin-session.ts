// Server-only: admin vs portal discriminator for the engine endpoints
// (/api/tx, /api/sync). Lives apart from lib/session.ts because that module
// is client-reachable (logout lazy-imports it) and must never pull ~/db —
// the client vite build cannot resolve bun's postgres driver.
import { getAuthedClient } from "./session";

/** Admin = the Supabase account itself carries the role: `app_metadata.role
 *  = "admin"` (service-role writable only — users cannot self-edit it, that
 *  is the whole point of app_metadata vs user_metadata). Read off the
 *  session via getUser, so granting/revoking admin is a dashboard/SQL flip
 *  with no env var and no deploy. No session, no role → not admin. */
export async function isAdminSession(): Promise<boolean> {
	const supabase = await getAuthedClient();
	if (!supabase) return false;
	const { data } = await supabase.auth.getUser();
	return data.user?.app_metadata?.role === "admin";
}
