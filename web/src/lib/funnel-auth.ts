// Server-only auth gate for the funnel API routes — imported ONLY by
// routes/api/* handlers, never by client-reachable modules. It exists
// because funnels.ts (which the registry DOES pull into the client graph)
// must not import session.ts (server-only @solidjs/start/http): importing
// session.ts from a client-graph module fails start 2.2.3's build boundary.
// funnel-auth.ts itself staying out of the client graph is what keeps that
// boundary intact — verified by `bun run build` (client-bundle check).
import { checkApiKey } from "~/lib/api-key";
import { isAdminSession } from "~/lib/admin-session";

export async function funnelAuthed(request: Request) {
	return (await checkApiKey(request)) || (await isAdminSession());
}
