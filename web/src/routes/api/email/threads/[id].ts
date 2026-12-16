import type { APIEvent } from "filesystem-routing/api";
import { isAdminSession } from "~/lib/admin-session";
import { resolveId } from "~/lib/short-id";
import { getPrimaryAccount, setThreadArchived, setThreadUnread, setThreadSpam, threadWithMessages, trashThread } from "~/lib/gmail";

/**
 * GET /api/email/threads/:id → { thread, messages } for the reading pane.
 */
export const GET = async (event: APIEvent) => {
	if (!(await isAdminSession())) {
		return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
	}
	const account = await getPrimaryAccount();
	if (!account) {
		return new Response(JSON.stringify({ error: "NO_ACCOUNT: connect Gmail first" }), { status: 400 });
	}
	const rid = await resolveId("email-thread", event.params!.id);
	if (!rid) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
	const full = await threadWithMessages(account, rid);
	if (!full) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
	return new Response(JSON.stringify(full), { headers: { "Content-Type": "application/json" } });
};

/**
 * POST /api/email/threads/:id  { op: "archive" | "unarchive" | "read" | "unread" | "spam" | "delete" }
 * Mirrors macro's e / shift+e / u / shift+u.
 */
export const POST = async (event: APIEvent) => {
	if (!(await isAdminSession())) {
		return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
	}
	const account = await getPrimaryAccount();
	if (!account) {
		return new Response(JSON.stringify({ error: "NO_ACCOUNT: connect Gmail first" }), { status: 400 });
	}
	const rid = await resolveId("email-thread", event.params!.id);
	if (!rid) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
	const body = (await event.request.json().catch(() => ({}))) as { op?: string };
	try {
		switch (body.op) {
			case "archive":
				await setThreadArchived(account, rid, true);
				break;
			case "unarchive":
				await setThreadArchived(account, rid, false);
				break;
			case "read":
				await setThreadUnread(account, rid, false);
				break;
			case "spam":
				await setThreadSpam(account, rid);
				break;
			case "delete":
				await trashThread(account, rid);
				break;
			case "unread":
				await setThreadUnread(account, rid, true);
				break;
			default:
				return new Response(JSON.stringify({ error: "unknown op" }), { status: 400 });
		}
		return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });
	} catch (e) {
		return new Response(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }), { status: 500 });
	}
};
