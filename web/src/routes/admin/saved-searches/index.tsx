import { Title } from "@solidjs/meta";
import { createMemo, createSignal, For, Show, latest } from "solid-js";
import { useNavigate, revalidate } from "@solidjs/router";

import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getSavedSearchesQuery } from "~/lib/admin-queries";
import { transact } from "~/lib/sync/transactions";
import { Button } from "@basaltac/ui";

// Saved searches — the Prospeo rails that replaced Sales Navigator. Each row
// is one /search-person filter payload; runs land person cards on the outreach
// board. Run now spends 1 credit per 25-result page.

type SavedSearch = {
	id: string;
	name: string;
	filters: Record<string, unknown>;
	enabled: boolean;
	intervalDays: number;
	maxPages: number;
	nextPage: number;
	lastRunAt: string | null;
	lastResult: string | null;
};

function SearchRow(props: { search: SavedSearch }) {
	const s = () => props.search;
	const [editing, setEditing] = createSignal(false);
	const [filtersText, setFiltersText] = createSignal("");
	const [intervalDays, setIntervalDays] = createSignal(String(s().intervalDays));
	const [maxPages, setMaxPages] = createSignal(String(s().maxPages));
	const [busy, setBusy] = createSignal("");
	const [note, setNote] = createSignal("");

	async function post(body: Record<string, unknown>) {
		const r = await fetch("/api/saved-searches", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: s().id, ...body }),
		});
		const d = (await r.json()) as { error?: string; run?: { imported: number; credits: number; error?: string } };
		if (!r.ok) throw new Error(d.error ?? "request failed");
		return d;
	}

	async function runNow() {
		setBusy("run");
		setNote("");
		try {
			const d = await post({ action: "run" });
			const run = d.run!;
			setNote(run.error ? `error: ${run.error}` : `${run.imported} imported · ${run.credits} credits spent`);
			await revalidate(getSavedSearchesQuery.key);
		} catch (e) {
			setNote(e instanceof Error ? e.message : "run failed");
		} finally {
			setBusy("");
		}
	}

	async function save() {
		setBusy("save");
		setNote("");
		try {
			const patch: Record<string, unknown> = {
				action: "update",
				intervalDays: Number(intervalDays()) || undefined,
				maxPages: Number(maxPages()) || undefined,
			};
			if (filtersText()) patch.filters = JSON.parse(filtersText());
			await post(patch);
			setEditing(false);
			setNote("saved");
			await revalidate(getSavedSearchesQuery.key);
		} catch (e) {
			setNote(e instanceof Error ? e.message : "save failed");
		} finally {
			setBusy("");
		}
	}

	// Enable/pause is a tx — instant badge swap; "run now" stays a fetch
	// (it spends Prospeo credits, a workflow).
	async function toggle() {
		setNote("");
		await transact({ kind: "saved-search", rowId: s().id, patch: { enabled: !s().enabled }, label: s().enabled ? "Search paused" : "Search enabled" });
		// page renders query props — refetch once the write acks
		await revalidate(getSavedSearchesQuery.key);
	}

	return (
		<div class="card" style={{ padding: "14px 16px", "margin-bottom": "12px" }}>
			<div style={{ display: "flex", "align-items": "center", gap: "10px", "flex-wrap": "wrap" }}>
				<strong style={{ "font-size": "14px" }}>{s().name}</strong>
				<span class="badge" style={{ "white-space": "nowrap" }}>{s().enabled ? "enabled" : "paused"}</span>
				<span class="muted" style={{ "font-size": "12px" }}>
					every {s().intervalDays}d · {s().maxPages} pages/run · next page {s().nextPage}
				</span>
				<div style={{ "margin-left": "auto", display: "flex", gap: "6px" }}>
					<Button variant="outline" size="sm" type="button" disabled={busy() !== ""} onClick={() => void toggle()}>
						{s().enabled ? "Pause" : "Enable"}
					</Button>
					<Button variant="outline" size="sm" type="button" disabled={busy() !== ""} onClick={() => setEditing(!editing())}>
						{editing() ? "Close" : "Edit"}
					</Button>
					<Button size="sm" type="button" disabled={busy() !== ""} onClick={() => void runNow()}>
						{busy() === "run" ? "Running…" : "Run now"}
					</Button>
				</div>
			</div>
			<div class="muted" style={{ "font-size": "12px", "margin-top": "6px" }}>
				last run: <Show when={s().lastRunAt} fallback="never">{new Date(s().lastRunAt!).toLocaleString()}</Show>
				<Show when={s().lastResult}> — {s().lastResult}</Show>
			</div>
			<Show when={note()}>
				<div class="muted" style={{ "font-size": "12px", "margin-top": "4px", color: note().startsWith("error") ? "var(--red)" : undefined }}>
					{note()}
				</div>
			</Show>
			<Show when={editing()}>
				<div style={{ "margin-top": "10px", display: "grid", gap: "8px" }}>
					<div style={{ display: "flex", gap: "10px" }}>
						<label style={{ "font-size": "12px" }}>
							interval (days){" "}
							<input type="number" min="1" value={intervalDays()} onInput={(e) => setIntervalDays(e.currentTarget.value)} style={{ width: "70px" }} />
						</label>
						<label style={{ "font-size": "12px" }}>
							pages per run{" "}
							<input type="number" min="1" max="50" value={maxPages()} onInput={(e) => setMaxPages(e.currentTarget.value)} style={{ width: "70px" }} />
						</label>
					</div>
					<label style={{ "font-size": "12px" }}>
						Prospeo /search-person filters (JSON — the dashboard's "Search API" export pastes straight in)
						<textarea
							class="muted"
							style={{ width: "100%", "min-height": "140px", "font-family": "monospace", "font-size": "12px" }}
							value={filtersText() || JSON.stringify(s().filters, null, 2)}
							onInput={(e) => setFiltersText(e.currentTarget.value)}
							spellcheck={false}
						/>
					</label>
					<div>
						<Button size="sm" type="button" disabled={busy() !== ""} onClick={() => void save()}>
							{busy() === "save" ? "Saving…" : "Save"}
						</Button>
					</div>
				</div>
			</Show>
		</div>
	);
}

export default function SavedSearches() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const searches = createMemo(() => getSavedSearchesQuery(), { deferStream: true });
	const navigate = useNavigate();

	return (
		<Layout user={latest(user)}>
			<Title>Saved searches — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "16px" }}>
				<div>
					<h1 class="page-title">Saved Searches</h1>
					<p class="page-subtitle">
						Prospeo rails that feed the outreach board — director-level people, filtered to your ICP.{" "}
						<a href="#" onClick={(e) => { e.preventDefault(); void navigate("/admin/outreach"); }}>← back to outreach</a>
					</p>
				</div>
			</div>
			<Show when={searches()} fallback={<p class="muted">Loading…</p>}>
				<For each={searches()}>{(s) => <SearchRow search={s as unknown as SavedSearch} />}</For>
			</Show>
			<p class="muted" style={{ "font-size": "12px", "margin-top": "12px" }}>
				Runs land on the outreach board as <strong>candidate</strong> person rows — nothing is auto-approved or invited.
				Revealing an email costs 1 credit, a phone number 10; both are buttons on each card.
			</p>
		</Layout>
	);
}
