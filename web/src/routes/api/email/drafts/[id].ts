import type { APIEvent } from "filesystem-routing/api";
import { eq, inArray, sql } from "drizzle-orm";
import { isAdminSession } from "~/lib/admin-session";
import { db } from "~/db";
import { emailOutbox } from "~/db/schema";
import { sendOutboxDraft, saveDraftBody, scheduleOutboxDraft, unscheduleOutboxDraft } from "~/lib/email-outbox";
import { listTextVersions, getTextVersionDiff, deleteTextVersions } from "~/lib/crdt-text-db";
import { resolveId } from "~/lib/short-id";

/**
 * /api/email/drafts/:id
 * GET  ?versions=1           → tracked-version list (no content)
 * GET  ?diff=N               → word-diff of version N vs N-1
 * PUT  { body?, subject?, to?, cc?, bcc? } → update draft (body is CRDT-tracked)
 * POST { op: "send", body? }             → lint-gated send (agent drafts → pair)
 * POST { op: "schedule", sendAt, body?, overrideLint? } → lint-gated schedule
 * POST { op: "unschedule" }              → back to plain draft
 * POST { op: "discard" }                 → delete
 */
function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export const GET = async (event: APIEvent) => {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rid = await resolveId("email-draft", event.params!.id);
	if (!rid) return json({ error: "Not found" }, 404);
	const url = new URL(event.request.url);
	if (url.searchParams.has("versions")) {
		return json({ versions: await listTextVersions("email_draft", rid) });
	}
	const diffVer = Number(url.searchParams.get("diff"));
	if (Number.isInteger(diffVer) && diffVer > 0) {
		const diff = await getTextVersionDiff("email_draft", rid, diffVer);
		if (!diff) return json({ error: "Not found" }, 404);
		return json(diff);
	}
	return json({ error: "Missing ?versions or ?diff" }, 400);
};

export const PUT = async (event: APIEvent) => {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rid = await resolveId("email-draft", event.params!.id);
	if (!rid) return json({ error: "not found" }, 404);
	const body = (await event.request.json().catch(() => ({}))) as Record<string, string | undefined>;
	let version: number | null = null;
	if (body.body !== undefined) {
		version = await saveDraftBody(rid, body.body);
		if (version === null) return json({ error: "not found" }, 404);
	}
	if (body.signature !== undefined && !["", "full", "plain", "none"].includes(body.signature)) return json({ error: "invalid signature" }, 400);
	if (body.signatureText !== undefined && typeof body.signatureText !== "string") return json({ error: "invalid signatureText" }, 400);
	// drizzle throws "No values to set" on an empty set — a body-only autosave
	// (the common case) has no meta fields, so skip the update entirely
	const meta = {
		...(body.subject ? { subject: body.subject } : {}),
		...(body.to ? { toEmail: body.to } : {}),
		// empty string clears the field — unlike to/subject there is no
		// "required" state to protect
		...(body.cc !== undefined ? { ccEmail: body.cc || null } : {}),
		...(body.bcc !== undefined ? { bccEmail: body.bcc || null } : {}),
		// '' clears to auto (null): campaign → plain, else full
		...(body.signature !== undefined ? { signature: body.signature || null } : {}),
		// per-draft footer override; '' clears back to the branded variant
		...(body.signatureText !== undefined ? { signatureText: body.signatureText || null } : {}),
	};
	if (Object.keys(meta).length === 0) {
		// body-only autosave: nothing else to set — still return the full row so
		// the client's pool merge carries the final monotonic version
		const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, rid));
		return json(row ?? { ok: true, version });
	}
	// meta-only writes bump version too — it's the row's monotonic sync token
	// (pool mergeRowDecision strictly-greater guard), not just a body count
	const [row] = await db
		.update(emailOutbox)
		.set({ ...meta, version: sql`${emailOutbox.version} + 1` })
		.where(eq(emailOutbox.id, rid))
		.returning();
	// row.version is the final monotonic row version (meta bump and/or tracked
	// body version) — the autosave client baselines every saved field on it
	return json(row ?? { error: "not found" }, row ? 200 : 404);
};

export const POST = async (event: APIEvent) => {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rid = await resolveId("email-draft", event.params!.id);
	if (!rid) return json({ error: "not found" }, 404);
	const body = (await event.request.json().catch(() => ({}))) as {
		op?: string;
		body?: string;
		overrideLint?: boolean;
		sendAt?: string;
	};
	if (body.op === "send") return json(await sendOutboxDraft(rid, body.body, { overrideLint: body.overrideLint === true }));
	if (body.op === "schedule") {
		if (!body.sendAt) return json({ error: "sendAt required" }, 400);
		return json(
			await scheduleOutboxDraft(rid, new Date(body.sendAt), {
				body: body.body,
				overrideLint: body.overrideLint === true,
			}),
		);
	}
	if (body.op === "unschedule") return json({ ok: await unscheduleOutboxDraft(rid) });
	if (body.op === "discard") {
		await deleteTextVersions("email_draft", rid);
		await db.delete(emailOutbox).where(eq(emailOutbox.id, rid));
		return json({ ok: true });
	}
	return json({ error: "unknown op" }, 400);
};
