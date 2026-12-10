import type { APIEvent } from "filesystem-routing/api";
import { isAdminSession } from "~/lib/admin-session";
import { computeWaveform } from "~/lib/waveform";

/** Waveform peaks for the meeting draft editor's scrub bar. Auth: admin
 *  session (same as /api/download). Logic lives in lib/waveform.ts — the
 *  editor page consumes it via getWaveformQuery, since a relative fetch()
 *  to this route throws ERR_INVALID_URL during SSR. */
export async function GET(event: APIEvent) {
	// Role check, not session check — consent-page cookies are valid sessions.
	if (!(await isAdminSession())) {
		return new Response("Unauthorized", { status: 401 });
	}

	const path = new URL(event.request.url).searchParams.get("path");
	if (!path) return new Response("Missing path", { status: 400 });

	const wave = await computeWaveform(path);
	if (!wave) return new Response("Audio not found", { status: 404 });
	return Response.json(wave, { headers: { "cache-control": "private, max-age=3600" } });
}
