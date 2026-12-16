import { Title } from "@solidjs/meta";
import { latest } from "solid-js";
import { revalidate } from "@solidjs/router";
import { createEffect, For, Show, Loading, createMemo, createSignal } from "solid-js";
import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getOutreachQuery, getVideosQuery } from "~/lib/admin-queries";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { stageLabel } from "~/db/schema";
import { videoSummary } from "~/lib/video-summary";
import { Button } from "@basaltac/ui";
import SelectField from "~/components/select-field";

// Mirrors the server's free-plan cap (dashboard/src/routes/api/upload-video.ts).
const MAX_BYTES = 50 * 1024 * 1024;

// ponytail: the ~31MB ffmpeg.wasm core loads from unpkg (pinned), cached by the
// browser after first use. MUST be the /esm/ build: Vite runs the ffmpeg worker
// as a module worker, whose fallback does `import(coreURL).default` — the umd
// build exports nothing there, so load rejects instantly (ERROR_IMPORT_FAILURE).
let ffmpegP: Promise<import("@ffmpeg/ffmpeg").FFmpeg> | null = null;

function getFFmpeg() {
	return (ffmpegP ??= (async () => {
		const { FFmpeg } = await import("@ffmpeg/ffmpeg");
		const ff = new FFmpeg();
		const base = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm";
		// Blob URLs dodge the cross-origin classic-worker restriction.
		const blobURL = async (url: string, type: string) =>
			URL.createObjectURL(new Blob([await (await fetch(url)).blob()], { type }));
		await ff.load({
			coreURL: await blobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
			wasmURL: await blobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
		});
		return ff;
	})());
}

/** H.264 mp4, ≤1080p, faststart — same encode as scripts/compress-video.sh.
 *  Returns null when still ≥49MB after the crf-32 retry. */
async function compressTo50MB(file: File, onProgress: (pct: number) => void): Promise<File | null> {
	const ff = await getFFmpeg();
	const inName = `in.${file.name.match(/\.(mp4|mov|webm)$/i)?.[1] ?? "mp4"}`;
	await ff.writeFile(inName, new Uint8Array(await file.arrayBuffer()));
	const on = (off: "on" | "off") => ff[off]("progress", ({ progress }) => onProgress(Math.min(Math.round(progress * 100), 99)));
	on("on");
	try {
		for (const crf of [28, 32]) {
			const code = await ff.exec([
				"-i", inName,
				"-vf", "scale='min(1920,iw)':-2",
				"-c:v", "libx264", "-preset", "ultrafast", "-crf", String(crf),
				"-c:a", "aac", "-b:a", "96k",
				"-movflags", "+faststart",
				"out.mp4",
			]);
			if (code !== 0) throw new Error(`ffmpeg exited ${code}`);
			const out = (await ff.readFile("out.mp4")) as Uint8Array;
			if (out.length < 49 * 1024 * 1024) {
				// TS: readFile's buffer is ArrayBufferLike; Blob wants ArrayBuffer.
				return new File([out.buffer as ArrayBuffer], file.name.replace(/\.[^.]+$/, "") + ".mp4", { type: "video/mp4" });
			}
		}
		return null;
	} finally {
		on("off");
		ff.deleteFile(inName).catch(() => {});
	}
}

export default function AdminVideos() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const outreach = createMemo(() => getOutreachQuery(), { deferStream: true });
	const videoRows = createMemo(() => getVideosQuery(), { deferStream: true });
	// Pool: video rows render from the pool once seeded — beacon-driven watch
	// status (unwatched → watching → watched) arrives via the 3s poll, so cards
	// update live without a refetch. Uploads stay a workflow endpoint.
	createEffect(
		() => videoRows(),
		(data) => {
			if (!data) return;
			ingestKind(
				"video",
				data.map((r) => r.video) as unknown as PoolRow[],
				{ reconcile: true, refetch: () => void revalidate(getVideosQuery.key) },
			);
		},
	);
	const list = createMemo(() => {
		const src = videoRows() ?? [];
		if (!poolSeeded("video")) return src;
		const byProspect = new Map(src.map((r) => [r.video.prospectId, r]));
		const prospects = new Map((outreach()?.all ?? []).map((p) => [p.id, p] as const));
		return poolRows<(typeof src)[number]["video"]>("video").map((v) => {
			const q = byProspect.get(v.prospectId);
			const p = v.prospectId ? prospects.get(v.prospectId) : undefined;
			return { video: v, company: p?.company ?? q?.company ?? null, stage: p?.stage ?? q?.stage ?? null };
		});
	});
	// Progress text renders inside the submit button while it's truthy.
	const [busy, setBusy] = createSignal("");

	/** Returns the action result; errors come back as { error } so the dialog
	 *  shows them inline (the picked file stays selected for a retry). */
	async function handleLink(form: HTMLFormElement): Promise<{ error?: string; success?: string }> {
		const file = (form.elements.namedItem("video_file") as HTMLInputElement).files?.[0];
		if (file) {
			let uploadFile = file;
			if (file.size > MAX_BYTES) {
				// Free plan rejects >50MB at upload — compress in the browser first.
				try {
					const out = await compressTo50MB(file, (pct) => setBusy(`Compressing ${pct}%…`));
					if (out) uploadFile = out;
					else {
						// Still ≥49MB at crf 32 — a raw upload can't clear the 50MB cap
						// either, so don't waste 12s on a guaranteed 413.
						return {
							error:
								`"${file.name}" is too long/dense to fit under 50MB even at low quality — export a shorter clip from Cap, or run scripts/compress-video.sh locally.`,
						};
					}
				} catch (err) {
					// Raw upload can't pass the cap from here — surface why instead of
					// silently 413-ing (the HAR showed load failing in ~100ms).
					ffmpegP = null; // a rejected load must not poison the next attempt
					return {
						error: `Browser compression failed (${err instanceof Error ? err.message : "unknown error"}) — run scripts/compress-video.sh on this file instead.`,
					};
				}
			}
			// Stream the file to storage first; the action gets the public URL.
			setBusy(`Uploading ${uploadFile.name}…`);
			const up = await fetch(`/api/upload-video?name=${encodeURIComponent(uploadFile.name)}`, {
				method: "POST",
				headers: { "Content-Type": uploadFile.type || "video/mp4" },
				body: uploadFile,
			});
			const data = (await up.json().catch(() => ({}))) as { url?: string; error?: string };
			if (!up.ok || !data.url) {
				setBusy("");
				return { error: data.error ?? "Upload failed." };
			}
			(form.elements.namedItem("video_url") as HTMLInputElement).value = data.url;
			setBusy("");
		}
		// The upload (above) is the workflow; the row write is a tx. Same upsert
		// semantics as setProspectVideo: replace existing → update, none → create,
		// empty url → delete.
		const fd = new FormData(form);
		fd.delete("video_file");
		const prospectId = String(fd.get("id") || "");
		const url = String(fd.get("video_url") || "").trim();
		const description = String(fd.get("video_description") || "").trim() || null;
		if (!prospectId) return { error: "id is required" };
		const prospect = (outreach()?.all ?? []).find((p) => p.id === prospectId);
		const existing = prospect?.video;
		setBusy("Saving…");
		let res: { error?: string; success?: string };
		if (!url) {
			if (existing) await transact({ kind: "video", rowId: existing.id, op: "delete", label: "Remove video" });
			res = { success: "Video cleared." };
		} else if (existing) {
			await transact({ kind: "video", rowId: existing.id, patch: { url, description }, label: "Save video" });
			res = { success: "Video saved." };
		} else {
			const id = crypto.randomUUID();
			await transact({
				kind: "video",
				rowId: id,
				op: "create",
				label: "Save video",
				row: { id, title: prospect?.company ?? "Video", url, description, prospectId },
			});
			res = { success: "Video saved." };
		}
		setBusy("");
		return res;
	}

	return (
		<Layout user={latest(user)}>
			<Title>Videos — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "gap": "16px", "margin-bottom": "32px" }}>
				<div>
					<h1 class="page-title">Outreach Videos</h1>
					<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
						Videos linked to prospects. Copy the email link for sends (tracked); use test to preview without polluting metrics.
					</p>
				</div>
				<CreateDialog
					label="Link a video"
					title="Link a video to a prospect"
					submitLabel="Save video"
					submitText={() => busy() || "Save video"}
					onSubmit={(_fd, form) => handleLink(form)}
				>
					<div class="form-group">
						<label for="video_prospect">Prospect</label>
						<SelectField
							id="video_prospect"
							name="id"
							required
							options={() =>
								(outreach()?.all ?? []).map((p) => ({
									value: p.id,
									label: `${p.company}${p.video ? " (replaces current)" : ""}`,
								}))
							}
						/>
					</div>
					<div class="form-group">
						<label for="video_file">Video file</label>
						<input type="file" id="video_file" name="video_file" accept="video/mp4,video/quicktime,video/webm" />
					</div>
					<div class="form-group">
						<label for="video_url">Video URL</label>
						<input type="url" id="video_url" name="video_url" placeholder="cap.so link, mp4 URL, or pick a file above" spellcheck={false} />
					</div>
					<div class="form-group">
						<label for="video_description">Description</label>
						<input type="text" id="video_description" name="video_description" placeholder="What it shows / why it exists" />
					</div>
				</CreateDialog>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
			<Show
				when={list().length > 0}
				fallback={<p class="muted">No videos yet — link one above or add a Video URL on a prospect's card.</p>}
			>
				<div style={{ display: "grid", gap: "16px", "max-width": "640px" }}>
					<For each={list()}>
						{({ video: v, company, stage }) => (
							<div class="board-card">
								<div style={{ display: "flex", "align-items": "baseline", gap: "6px" }}>
									<span style={{ "font-weight": "600", "font-size": "13px" }}>{company ?? v.title}</span>
									<span class="badge" style={{ color: "var(--muted-foreground)", "margin-left": "auto" }}>{stageLabel(stage ?? v.status)}</span>
								</div>
								<Show when={v.description}>
									<p class="muted" style={{ "font-size": "12px", margin: "4px 0" }}>{v.description}</p>
								</Show>
								<div style={{ "font-size": "12px", margin: "5px 0" }}>
									<a href={v.url} target="_blank" rel="noreferrer">video ↗</a>{" "}
									<Button variant="outline" size="sm" type="button"
										
										onClick={() => navigator.clipboard.writeText(`${location.origin}/v/${v.shortId}`)}
									>
										copy email link
									</Button>{" "}
									<a href={`/v/${v.shortId}?test=1`} target="_blank" rel="noreferrer">test ↗</a>
								</div>
								<Show
									when={videoSummary(v)}
									fallback={<div class="muted" style={{ "font-size": "12px" }}>not opened yet</div>}
								>
									<div class="muted" style={{ "font-size": "12px" }}>{videoSummary(v)}</div>
								</Show>
							</div>
						)}
					</For>
				</div>
			</Show>
		</Loading>
		</Layout>
	);
}
