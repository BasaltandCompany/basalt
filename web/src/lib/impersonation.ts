// Client impersonation — admins can view the portal as one of their client's
// members to verify what clients actually see (e.g. weekly security reports).
// Rides the same mc-client-session cookie the portal already reads, so zero
// changes to query auth paths. Every start is recorded in impersonation_events.
// Session minting/dropping (db writes) live in impersonation-server.ts — this
// file stays importable from client components (PortalLayout banner).
import { getCookie } from "~/lib/http";
import { query } from "@solidjs/router";
import { getCurrentUser } from "~/lib/session";

/** True when the browser holds both an admin Supabase session and a client
 *  session — i.e. the portal is being viewed via impersonation, not a real
 *  client login. Drives the banner + exit button in PortalLayout. */
export const getImpersonatingQuery = query(async () => {
	"use server";
	return !!(getCookie("mc-client-session") && (await getCurrentUser()));
}, "impersonating");
