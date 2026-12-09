// Server-only: admin vs portal discriminator for the engine endpoints
// (/api/tx, /api/sync). Lives apart from lib/session.ts because that module
// is client-reachable (logout lazy-imports it) and must never pull ~/db —
// the client vite build cannot resolve bun's postgres driver.
import { getAuthedClient } from "./session";
import { getCookie } from "~/lib/http";
import { verifyClientSession } from "./client-session-token";
import { db } from "~/db";
import { clientMembers } from "~/db/schema";
import { eq } from "drizzle-orm";

/** Admin vs portal discriminator. An mc-* session alone is NOT enough: the
 *  OAuth consent page signs in any Supabase user (portal members included)
 *  with those same cookies. Admin = mc-admin marker cookie from /admin/login
 *  bound to the CURRENT user id (a shared browser must not let account B's
 *  tokens ride account A's marker), or — for pre-marker admin sessions — a
 *  Supabase email that is not a portal member. An admin whose email also
 *  exists as a portal member re-logs in via /admin/login to pick up the
 *  marker. */
export async function isAdminSession(): Promise<boolean> {
	const supabase = await getAuthedClient();
	if (!supabase) return false;
	const { data } = await supabase.auth.getUser();
	const user = data.user;
	if (!user) return false;
	const marker = verifyClientSession(getCookie("mc-admin"), process.env.SUPABASE_SERVICE_KEY ?? "");
	if (marker && marker === user.id) return true;
	const email = user.email?.toLowerCase();
	if (!email) return false;
	const [member] = await db.select({ id: clientMembers.id }).from(clientMembers).where(eq(clientMembers.email, email)).limit(1);
	return !member;
}
