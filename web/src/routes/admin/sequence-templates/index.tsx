import { Title } from "@solidjs/meta";
import { createMemo, createSignal, For, Show, latest } from "solid-js";

import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getSequenceTemplatesQuery } from "~/lib/admin-queries";
import { Button } from "@basaltac/ui";
import { TOUCH_CHANNELS, type SequenceTouch } from "~/db/schema";

// Sequence scripts — the multi-touch cadence editor. Each step's `body` is the
// copy Collin actually works from (email text, call script, LinkedIn message);
// the outreach board's Today queue renders it on due cards. Keeping this
// current is the "sequences stay up to date" half of ISS-178.

type Template = {
	id: string;
	name: string;
	description: string | null;
	steps: SequenceTouch[];
};

function StepRow(props: { step: SequenceTouch; onChange: (s: SequenceTouch) => void; index: number }) {
	const s = () => props.step;
	const set = (patch: Partial<SequenceTouch>) => props.onChange({ ...s(), ...patch });
	return (
		<div style={{ border: "1px solid var(--border)", "border-radius": "6px", padding: "10px", "margin-bottom": "8px" }}>
			<div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
				<span class="muted" style={{ "font-size": "12px" }}>#{props.index + 1}</span>
				<select value={s().channel} onChange={(e) => set({ channel: e.currentTarget.value as SequenceTouch["channel"] })}>
					<For each={TOUCH_CHANNELS}>{(c) => <option value={c}>{c}</option>}</For>
				</select>
				<label class="muted" style={{ "font-size": "12px" }}>
					+<input
						type="number"
						min="0"
						max="365"
						value={s().dayOffset}
						onInput={(e) => set({ dayOffset: Math.max(0, Number(e.currentTarget.value) || 0) })}
						style={{ width: "56px" }}
					/>{" "}days
				</label>
				<input
					type="text"
					placeholder="Subject / label"
					value={s().subject ?? ""}
					onInput={(e) => set({ subject: e.currentTarget.value || undefined })}
					style={{ flex: "1", "min-width": "160px" }}
				/>
			</div>
			<input
				type="text"
				placeholder="Short note (lands on the card as the next action)"
				value={s().note ?? ""}
				onInput={(e) => set({ note: e.currentTarget.value || undefined })}
				style={{ width: "100%", "margin-top": "6px" }}
			/>
			<textarea
				placeholder="The actual copy — email text, call script, LinkedIn message (rendered on due cards)"
				value={s().body ?? ""}
				onInput={(e) => set({ body: e.currentTarget.value || undefined })}
				spellcheck={false}
				style={{ width: "100%", "min-height": "90px", "margin-top": "6px", "font-size": "13px" }}
			/>
		</div>
	);
}

function TemplateCard(props: { template: Template }) {
	const t = () => props.template;
	const [steps, setSteps] = createSignal<SequenceTouch[]>(t().steps);
	const [description, setDescription] = createSignal(t().description ?? "");
	const [busy, setBusy] = createSignal(false);
	const [note, setNote] = createSignal("");

	async function save() {
		setBusy(true);
		setNote("");
		try {
			const r = await fetch("/api/sequence-templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id: t().id, description: description(), steps: steps() }),
			});
			const d = (await r.json()) as { error?: string };
			setNote(r.ok ? "saved" : (d.error ?? "save failed"));
		} catch {
			setNote("save failed — check your connection");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div class="card" style={{ padding: "14px 16px", "margin-bottom": "14px" }}>
			<div style={{ display: "flex", "align-items": "baseline", gap: "10px" }}>
				<strong style={{ "font-size": "14px" }}>{t().name}</strong>
				<span class="muted" style={{ "font-size": "12px" }}>{steps().length} steps · last step repeats monthly</span>
				<div style={{ "margin-left": "auto", display: "flex", gap: "6px", "align-items": "center" }}>
					<Show when={note()}>
						<span class="muted" style={{ "font-size": "12px" }}>{note()}</span>
					</Show>
					<Button size="sm" type="button" disabled={busy()} onClick={() => void save()}>
						{busy() ? "Saving…" : "Save"}
					</Button>
				</div>
			</div>
			<input
				type="text"
				placeholder="Description"
				value={description()}
				onInput={(e) => setDescription(e.currentTarget.value)}
				style={{ width: "100%", "margin-top": "8px" }}
			/>
			<div style={{ "margin-top": "10px" }}>
				<For each={steps()}>
					{(step, i) => (
						<StepRow
							step={step}
							index={i()}
							onChange={(s) => setSteps((prev) => prev.map((p, j) => (j === i() ? s : p)))}
						/>
					)}
				</For>
			</div>
			<Button
				variant="outline"
				size="sm"
				type="button"
				onClick={() => setSteps((prev) => [...prev, { channel: "email", dayOffset: 7 }])}
			>
				Add step
			</Button>
		</div>
	);
}

export default function SequenceTemplates() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const templates = createMemo(() => getSequenceTemplatesQuery(), { deferStream: true });

	return (
		<Layout user={latest(user)}>
			<Title>Sequence scripts — Basalt</Title>
			<div style={{ "margin-bottom": "16px" }}>
				<h1 class="page-title">Sequence Scripts</h1>
				<p class="page-subtitle">
					The multi-touch cadences and their actual copy. Due cards on the{" "}
					<a href="/admin/outreach">outreach board</a> render the current step's body, so edits here change what you work from tomorrow.
				</p>
			</div>
			<Show when={templates()} fallback={<p class="muted">Loading…</p>}>
				<For each={templates()}>{(t) => <TemplateCard template={t} />}</For>
			</Show>
		</Layout>
	);
}
