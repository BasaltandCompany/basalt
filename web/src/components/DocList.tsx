import { createMemo } from "solid-js";
import { useNavigate, revalidate, useAction } from "@solidjs/router";
import { createEffect, For, Show, Loading, createSignal } from "solid-js";
import CreateDialog from "~/components/CreateDialog";
import { getDocsQuery, createDocAction, getIssueStatsQuery, addIssueLearningAction } from "~/lib/docs-queries";
import { ingestKind } from "~/lib/sync/sync-client";
import { poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { Button, Card } from "@basaltac/ui";
import SelectField from "~/components/select-field";

/** Shared list for the three doc tabs — same table, filtered by kind. */
export default function DocList(props: {
	kind: "post" | "newsletter" | null;
	title: string;
	subtitle: string;
	createPlaceholder: string;
}) {
	const docs = createMemo(() => getDocsQuery(), { deferStream: true });
	const create = useAction(createDocAction);
	const navigate = useNavigate();
	const [genre, setGenre] = createSignal("");
	const stats = createMemo(() => getIssueStatsQuery(), { deferStream: true });
	// Pool-first doc list (all three tabs): row fields — title/status/genre/
	// version — render from the pool once seeded, so agent drafts and status
	// appendix, a workflow). Editors keep their own autosave/version flow.
	createEffect(
		() => docs(),
		(data) => {
			if (!data) return;
			ingestKind("doc", data as unknown as PoolRow[], {
				reconcile: true,
				refetch: () => void revalidate(getDocsQuery.key),
			});
		},
	);
	const list = () => {
		const src = docs() ?? [];
		if (!poolSeeded("doc")) return src;
		return poolRows<(typeof src)[number]>("doc").filter((d) => (d.kind ?? null) === props.kind);
	};

	return (
		<>
			<div style={{ display: "flex", "align-items": "baseline", gap: "16px" }}>
				<h1 class="page-title">{props.title}</h1>
				<CreateDialog
					label="New"
					title={props.title === "Docs" ? "New doc" : `New ${props.title.replace(/s$/, "").toLowerCase()}`}
					submitLabel="Create"
					triggerClass="btn btn-primary btn-sm"
					onSubmit={async (fd) => {
						const res = (await create(fd)) as { error?: string; success?: string; id?: string; kind?: string | null };
						if (!res.error && res.id) {
							const base = res.kind === "post" ? "/admin/posts" : res.kind === "newsletter" ? "/admin/newsletters" : "/admin/docs";
							navigate(`${base}/${res.id}`);
						}
						return res;
					}}
				>
					<div class="form-group">
						<label for="doc_title">Title</label>
						<input id="doc_title" name="title" placeholder={props.createPlaceholder} autofocus />
					</div>
					<div class="form-group">
						<label for="doc_genre">Genre (optional)</label>
						{/* genre is freeform (the voice engine learns new ones) — plain input
						    plus tap-to-fill chips. The native <datalist> popup rendered
						    detached from the input on macOS, so it's gone. */}
						<input id="doc_genre" name="genre" value={genre()} onInput={(e) => setGenre(e.currentTarget.value)} />
						<div style={{ display: "flex", gap: "6px", "margin-top": "6px" }}>
							<For each={["marketing", "informational", "casual"]}>
								{(g) => (
									<Button variant="outline" size="sm" type="button"
										
										style={{ padding: "2px 10px", "font-size": "12px", opacity: genre() === g ? 1 : 0.7 }}
										onClick={() => setGenre(g)}
									>
										{g}
									</Button>
								)}
							</For>
						</div>
					</div>
					<input type="hidden" name="kind" value={props.kind ?? ""} />
				</CreateDialog>
			</div>
			<p class="page-subtitle">{props.subtitle}</p>

			<Loading fallback={<div class="muted">Loading…</div>}>
				<Show
					when={list().length > 0}
					fallback={<div class="muted">Nothing here yet.</div>}
				>
					<For each={list()}>
						{(d) => (
							<Card style={{ padding: "16px 20px", "margin-bottom": "10px" }}>
								<a href={`/admin/${props.kind ? `${props.kind}s` : "docs"}/${d.shortId ?? d.id}`} style={{ display: "block", "text-decoration": "none" }}>
									<div style={{ "font-size": "15px", "font-weight": 500, color: "var(--foreground)" }}>{d.title}</div>
								<div class="muted" style={{ "font-size": "13px", "margin-top": "4px" }}>
									{new Date(d.updatedAt).toLocaleString()} · v{d.version}
									<Show when={d.genre}> · {d.genre}</Show>
									<Show when={d.status === "draft"}> · <span style={{ color: "var(--accent, #a855f7)" }}>agent write awaiting review</span></Show>
									<Show when={d.status === "scheduled" && d.scheduledFor}> · <span style={{ color: "var(--accent, #a855f7)" }}>scheduled {new Date(d.scheduledFor!).toLocaleString()}</span></Show>
									<Show when={d.status === "published"}> · <span style={{ color: "var(--good, #22c55e)" }}>published</span></Show>
									<Show when={d.status === "final" && d.publishedAt}> · was {props.kind === "newsletter" ? "sent" : "posted"} {new Date(d.publishedAt!).toLocaleDateString()} · marked unposted</Show>
									<Show when={d.status === "failed"}> · <span style={{ color: "var(--bad, #ef4444)" }}>publish failed</span></Show>
									<Show when={d.shareToken}> · shared</Show>
								</div>
								</a>
								<Show when={props.kind === "newsletter" && d.status === "published"}>
									<div class="muted" style={{ "font-size": "12px", "margin-top": "4px" }}>
										{d.opens} opens · {stats()?.clicksByDoc[d.id] ?? 0} short-link clicks · {stats()?.requestsByDoc[d.id] ?? 0} brain requests
									</div>
									<AddLearning docId={d.id} />
								</Show>
							</Card>
						)}
					</For>
				</Show>
			</Loading>
		</>
	);
}

// Topic-tagged lesson from a sent issue's numbers — feeds the next draft via
// get_voice_lessons(topic=…). Kept tiny: one input + topic select.
function AddLearning(props: { docId: string }) {
	const add = useAction(addIssueLearningAction);
	const [msg, setMsg] = createSignal("");
	return (
		<details style={{ "margin-top": "6px" }}>
			<summary class="muted" style={{ cursor: "pointer", "font-size": "12px" }}>Add learning</summary>
			<form
				style={{ display: "flex", gap: "6px", "margin-top": "6px", "flex-wrap": "wrap" }}
				onSubmit={async (e) => {
					e.preventDefault();
					const form = e.currentTarget as HTMLFormElement;
					const res = (await add(new FormData(form))) as { error?: string; ok?: boolean };
					if (res.error) setMsg(res.error);
					else {
						setMsg("Saved.");
						form.reset();
					}
				}}
			>
				<SelectField
					name="topic"
					options={[
						{ value: "subject", label: "subject" },
						{ value: "cta", label: "cta" },
					]}
					class="doc-sched-input"
					style={{ width: "90px" }}
				/>
				<input type="hidden" name="doc_id" value={props.docId} />
				<input name="fact" placeholder="e.g. question subjects beat statement subjects, 41% vs 28% opens" style={{ flex: 1, "min-width": "260px" }} />
				<Button variant="outline" size="sm" type="submit">Save</Button>
			</form>
			<Show when={msg()}><span class="muted" style={{ "font-size": "12px" }}>{msg()}</span></Show>
		</details>
	);
}
