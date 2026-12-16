import { Title } from "@solidjs/meta";
import { For, Show, createSignal, onSettled, createMemo, latest } from "solid-js";
import ConfirmButton from "~/components/ConfirmButton";
import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";

type PromptRow = {
	id: string;
	title: string;
	body: string;
	slug: string;
	opens: number;
	copies: number;
	createdAt: string;
};

// Prompts — text hosted at /p/<slug> with anonymous open/copy counts. List
// reads the sync pool (edits/deletes are txs, opens/copies arrive on the 3s
// poll); create stays a fetch (slug generation is a server decision).
export default function AdminPrompts() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const [promptsSig, setPromptsSig] = createSignal<PromptRow[]>([]);

	const list = createMemo(() =>
		poolSeeded("prompt")
			? (poolRows<PromptRow>("prompt")
					.slice()
					.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)) as PromptRow[])
			: promptsSig(),
	);

	async function refresh() {
		const r = await fetch("/api/prompts");
		if (r.ok) {
			const body = (await r.json()) as { prompts: PromptRow[] };
			setPromptsSig(body.prompts);
			ingestKind("prompt", body.prompts as unknown as PoolRow[], {
				reconcile: true,
				refetch: () => void refresh(),
			});
		}
	}
	onSettled(() => {
		if (typeof window === "undefined") return; // onSettled runs on the server too
		void refresh();
	});

	async function create(fd: FormData): Promise<{ error?: string; success?: string; slug?: string }> {
		const r = await fetch("/api/prompts", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: fd.get("title"), body: fd.get("body") }),
		});
		const body = (await r.json()) as { error?: string; prompt?: { slug: string } };
		if (!r.ok || !body.prompt) return { error: body.error ?? "Create failed" };
		await refresh();
		return { success: "Prompt created", slug: body.prompt.slug };
	}

	async function saveEdit(): Promise<{ error?: string; success?: string }> {
		const p = editing();
		if (!p) return { error: "Nothing to save" };
		const title = editForm().title.trim();
		const body = editForm().body.trim();
		if (!title || !body) return { error: "Title and prompt text are required" };
		try {
			await transact({
				kind: "prompt",
				rowId: p.id,
				patch: { title, body },
				label: "Prompt updated",
			});
		} catch (e) {
			// surface in the dialog — a failed save must not silently look like a no-op
			setEditError(e instanceof Error ? e.message : "Save failed — try again");
			return { error: "Save failed" };
		}
		setEditError("");
		setEditing(null);
		return { success: "Prompt updated — the /p/ link never changes" };
	}

	async function remove(p: PromptRow): Promise<{ error?: string }> {
		try {
			await transact({ kind: "prompt", rowId: p.id, op: "delete", label: "Prompt deleted" });
		} catch (e) {
			console.error("[prompts] delete failed:", e);
			return { error: e instanceof Error ? e.message : "Delete failed" };
		}
		return {};
	}

	const [copied, setCopied] = createSignal("");
	async function copyLink(p: PromptRow) {
		await navigator.clipboard.writeText(`${location.origin}/p/${p.slug}`);
		setCopied(p.id);
		setTimeout(() => setCopied(""), 1200);
	}

	// edit dialog — native <dialog>, no modal lib (links.tsx pattern)
	const [editing, setEditing] = createSignal<PromptRow | null>(null);
	const [editFormSig, setEditFormSig] = createSignal({ title: "", body: "" });
	const [editError, setEditError] = createSignal("");
	const editForm = () => editFormSig();
	let dialogRef: HTMLDialogElement | undefined;

	return (
		<Layout user={latest(user)}>
			<Title>Prompts — Basalt</Title>
			<h1 class="page-title" style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "16px", "margin-bottom": "4px" }}>
				Prompts
				<CreateDialog
					label="New prompt"
					title="Create a shareable prompt"
					submitLabel="Create prompt"
					onSubmit={create}
					renderSuccess={(result) => {
						const slug = String(result.slug ?? "");
						return (
							<div>
								<p style={{ "font-size": "13px", "margin-bottom": "8px" }}>
									Share this link — anyone with it sees the text and can copy it. Opens and copies are counted.
								</p>
								<code style={{ "font-size": "13px", "word-break": "break-all", display: "block", "margin-bottom": "12px" }}>
									{location.origin}/p/{slug}
								</code>
								<Button
									type="button"
									onClick={() => {
										void navigator.clipboard.writeText(`${location.origin}/p/${slug}`);
										setCopied(slug);
									}}
								>
									{copied() === slug ? "Copied" : "Copy link"}
								</Button>
							</div>
						);
					}}
				>
					<div class="form-group">
						<label for="prompt_title">Title (what visitors see)</label>
						<input id="prompt_title" name="title" placeholder="Manufacturing shop — custom tool builder" required />
					</div>
					<div class="form-group">
						<label for="prompt_body">Prompt text (what they copy)</label>
						<textarea id="prompt_body" name="body" rows={12} placeholder="Paste the prompt here…" required />
					</div>
				</CreateDialog>
			</h1>
			<p class="page-subtitle">
				Shareable text pages at /p/&lt;slug&gt; — human opens and Copy-button hits counted anonymously.
			</p>

			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Title</TableHead>
						<TableHead>Link</TableHead>
						<TableHead>Opens</TableHead>
						<TableHead>Copies</TableHead>
						<TableHead>Created</TableHead>
						<TableHead />
					</TableRow>
				</TableHeader>
				<TableBody>
					<For each={list()}>
						{(p) => (
							<TableRow>
								<TableCell style={{ "max-width": "280px", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>
									{p.title}
								</TableCell>
								<TableCell>
									<code style={{ "font-size": "12px" }}>/p/{p.slug}</code>
								</TableCell>
								<TableCell style={{ "font-variant-numeric": "tabular-nums" }}>{p.opens}</TableCell>
								<TableCell style={{ "font-variant-numeric": "tabular-nums" }}>{p.copies}</TableCell>
								<TableCell>{new Date(p.createdAt).toLocaleDateString()}</TableCell>
								<TableCell>
									<span style={{ display: "inline-flex", gap: "6px", "align-items": "center" }}>
										<Button variant="outline" size="sm" type="button" onClick={() => void copyLink(p)}>
											{copied() === p.id ? "Copied" : "Copy link"}
										</Button>
										<Button
											variant="outline"
											size="sm"
											type="button"
											onClick={() => {
												setEditing(p);
												setEditFormSig({ title: p.title, body: p.body });
												dialogRef?.showModal();
											}}
										>
											Edit
										</Button>
										<ConfirmButton label="Delete" danger onConfirm={() => remove(p)} />
									</span>
								</TableCell>
							</TableRow>
						)}
					</For>
				</TableBody>
			</Table>
			<Show when={list().length === 0}>
				<p class="muted" style={{ "margin-top": "16px" }}>
					No prompts yet — create one and share the /p/ link.
				</p>
			</Show>

			{/* always mounted (native <dialog> is closed by default): the Edit click
				calls showModal() synchronously — a lazily-mounted dialog's ref wouldn't
				be assigned yet, so the first click would never open it */}
			<dialog
				ref={(el) => (dialogRef = el)}
				onClose={() => setEditing(null)}
				style={{ border: "1px solid var(--border, #ddd)", "border-radius": "8px", padding: "20px", "min-width": "480px" }}
			>
					<h2 style={{ "font-size": "16px", "margin-bottom": "12px" }}>Edit prompt</h2>
					<Show when={editError()}>
						<p role="alert" style={{ color: "#a03030", "font-size": "13px", margin: "0 0 10px" }}>{editError()}</p>
					</Show>
					<div class="form-group">
						<label for="edit_prompt_title">Title</label>
						<input id="edit_prompt_title" value={editForm().title} onInput={(e) => setEditFormSig({ ...editFormSig(), title: e.currentTarget.value })} />
					</div>
					<div class="form-group">
						<label for="edit_prompt_body">Prompt text</label>
						<textarea id="edit_prompt_body" rows={12} value={editForm().body} onInput={(e) => setEditFormSig({ ...editFormSig(), body: e.currentTarget.value })} />
					</div>
					<div style={{ display: "flex", gap: "8px", "justify-content": "flex-end", "margin-top": "12px" }}>
						<Button variant="outline" type="button" onClick={() => (setEditError(""), setEditing(null), dialogRef?.close())}>
							Cancel
						</Button>
						<Button type="button" onClick={() => void saveEdit()}>
							Save
						</Button>
					</div>
				</dialog>
		</Layout>
	);
}
