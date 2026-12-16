import { Title } from "@solidjs/meta";
import { revalidate, useAction, useNavigate, useSearchParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, Show, latest } from "solid-js";
import { Button, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getProofQueueQuery, proofWorkflowAction } from "~/lib/proof-queries";
import { proofStage } from "~/lib/proof";
import { ingestKind } from "~/lib/sync/sync-client";
import { poolRow } from "~/lib/sync/pool";
import { transact } from "~/lib/sync/transactions";
import type { PoolRow } from "~/lib/sync/merge";
import type { ProjectProof } from "~/db/schema";

export default function ProofQueue() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getProofQueueQuery(), { deferStream: true });
	const workflow = useAction(proofWorkflowAction);
	const navigate = useNavigate();
	const [search] = useSearchParams();
	const [busy, setBusy] = createSignal("");
	const [error, setError] = createSignal("");
	const [dueOnly, setDueOnly] = createSignal(false);
	const today = new Date().toISOString().slice(0, 10);
	createEffect(() => data(), (rows) => {
		if (rows) ingestKind("proof", rows.flatMap((r) => r.proof ? [r.proof as unknown as PoolRow] : []), { reconcile: true, refetch: () => void revalidate(getProofQueueQuery.key) });
	});
	const rows = () => (data() ?? []).map((r) => ({ ...r, proof: r.proof ? { ...(poolRow<ProjectProof>("proof", r.proof.id) ?? r.proof), shortId: r.proof.shortId } : null }));
	const due = (row: ReturnType<typeof rows>[number]) => !row.proof || !!row.proof.followUpOn && row.proof.followUpOn <= today;
	const visible = () => rows().filter((r) => (!search.project || r.project.id === search.project || r.shortId === search.project) && (!dueOnly() || due(r)));
	async function start(projectId: string) {
		if (busy()) return;
		setBusy(projectId); setError("");
		try {
			const id = crypto.randomUUID();
			let createdId: string = id;
			const outcome = await transact({ kind: "proof", rowId: id, row: { id, projectId }, label: "Create proof", commit: async () => {
				const fd = new FormData(); fd.set("op", "create"); fd.set("id", id); fd.set("projectId", projectId);
				const result = await workflow(fd);
				if (result && "id" in result) createdId = result.id;
				return Response.json(result, { status: result && "error" in result && result.error ? 400 : 200 });
			} });
			if (outcome === "synced") navigate(`/admin/proof/${createdId}`);
			else setError("Could not create proof. Your project was not changed.");
		} catch { setError("Could not create proof. Please try again."); }
		finally { setBusy(""); }
	}
	return <Layout user={latest(user)}>
		<Title>Client proof — Basalt</Title>
		<h1 class="page-title">Client proof</h1>
		<p class="page-subtitle">Capture the before. Measure the after. Let the client decide what can be shared.</p>
		<Card style={{ background: "transparent", border: "none", "margin-bottom": "24px" }}>
			<div class="section-heading" style={{ "margin-top": "0" }}>An engagement is not finished at the invoice</div>
			<p>Record one meaningful baseline at kickoff, check the result after people use the work, then ask for honest feedback. Publication is optional and requires the client’s approval of the exact copy.</p>
			<p class="muted" style={{ "margin-top": "12px" }}>Every project appears here, even without a proof record. Missing baselines and dated follow-ups stay visible. No automatic emails or public reviews.</p>
		</Card>
		<div style={{ display: "flex", gap: "16px", "align-items": "center", "margin-bottom": "16px" }}>
			<label><input type="checkbox" checked={dueOnly()} onChange={(e) => setDueOnly(e.currentTarget.checked)} /> Needs attention ({rows().filter(due).length})</label>
			<Show when={search.project}><a href="/admin/proof">Show all projects</a></Show>
		</div>
		<Show when={error()}><p role="alert">{error()}</p></Show>
		<Table><TableHeader><TableRow><TableHead>Project</TableHead><TableHead>Next step</TableHead><TableHead>Follow-up</TableHead><TableHead>Action</TableHead></TableRow></TableHeader>
			<TableBody><For each={visible()}>{(r) => <TableRow>
				<TableCell><a href={`/admin/projects/${r.shortId}`}>{r.project.name}</a><div class="muted">{r.companyName} · {r.project.status}</div></TableCell>
				<TableCell>{proofStage(r.proof, r.project.companyId)}</TableCell>
				<TableCell>{r.proof?.followUpOn ?? (r.proof ? "Not scheduled" : "At kickoff")}<Show when={r.proof && due(r)}><strong> · Due</strong></Show></TableCell>
				<TableCell><Show when={r.proof} fallback={<Button type="button" disabled={!!busy()} onClick={() => void start(r.project.id)}>{busy() === r.project.id ? "Creating…" : "Capture baseline"}</Button>}>{(p) => <a href={`/admin/proof/${r.proof!.shortId}`}>Open proof</a>}</Show></TableCell>
			</TableRow>}</For></TableBody>
		</Table>
		<Show when={data() && visible().length === 0}><p class="muted">No projects match this view.</p></Show>
	</Layout>;
}
