// Secure share detail admin API — session-guarded.
// GET    /api/secure-shares/:id → { share, items } — metadata only, never ciphertext
// PATCH  /api/secure-shares/:id {status: "open" | "closed"}
// DELETE /api/secure-shares/:id → delete share (items cascade) + best-effort storage cleanup
import type { APIEvent } from "filesystem-routing/api";
import { asc, eq } from "drizzle-orm";
import { db } from "~/db";
import { projects, secureShareItems, secureShares } from "~/db/schema";
import { supabaseService } from "~/lib/supabase";
import { SECURE_SHARE_BUCKET } from "~/lib/secure-share";
import { isAdminSession } from "~/lib/admin-session";
import { resolveId } from "~/lib/short-id";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export async function GET(event: APIEvent) {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rid = await resolveId("secure-share", event.params!.id);
	if (!rid) return json({ error: "Not found" }, 404);
	const [share] = await db
		.select({
			id: secureShares.id,
			title: secureShares.title,
			token: secureShares.token,
			status: secureShares.status,
			note: secureShares.note,
			expiresAt: secureShares.expiresAt,
			createdAt: secureShares.createdAt,
			projectName: projects.name,
		})
		.from(secureShares)
		.leftJoin(projects, eq(secureShares.projectId, projects.id))
		.where(eq(secureShares.id, rid));
	if (!share) return json({ error: "Not found" }, 404);
	const items = await db
		.select({
			id: secureShareItems.id,
			kind: secureShareItems.kind,
			label: secureShareItems.label,
			mimeType: secureShareItems.mimeType,
			sizeBytes: secureShareItems.sizeBytes,
			uploaderLabel: secureShareItems.uploaderLabel,
			createdAt: secureShareItems.createdAt,
		})
		.from(secureShareItems)
		.where(eq(secureShareItems.shareId, rid))
		.orderBy(asc(secureShareItems.createdAt));
	return json({ share, items });
}

export async function PATCH(event: APIEvent) {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rid = await resolveId("secure-share", event.params!.id);
	const body = (await event.request.json().catch(() => ({}))) as { status?: string };
	if (body.status !== "open" && body.status !== "closed") return json({ error: "status must be open or closed" }, 400);
	// unknown id keeps the old observable behavior: 200, no row touched
	if (rid) await db.update(secureShares).set({ status: body.status }).where(eq(secureShares.id, rid));
	return json({ ok: true, status: body.status });
}

export async function DELETE(event: APIEvent) {
	if (!(await isAdminSession())) return json({ error: "Unauthorized" }, 401);
	const rid = await resolveId("secure-share", event.params!.id);
	const paths = rid
		? (await db.select({ storagePath: secureShareItems.storagePath }).from(secureShareItems).where(eq(secureShareItems.shareId, rid)))
			.map((r) => r.storagePath)
			.filter((p): p is string => p !== null)
		: [];
	if (rid) await db.delete(secureShares).where(eq(secureShares.id, rid)); // items cascade
	if (paths.length > 0) {
		// best-effort — DB is gone either way; leftover ciphertext objects are inert
		await supabaseService().storage.from(SECURE_SHARE_BUCKET).remove(paths);
	}
	return json({ ok: true });
}
