import { Title } from "@solidjs/meta";
import { useAction } from "@solidjs/router";
import { Button, Card } from "@basaltac/ui";
import { For, Show, createMemo, createSignal, latest } from "solid-js";
import Layout from "~/components/Layout";
import { revalidate } from "@solidjs/router";
import { assignAgentRunAction, getAgentRunsQuery } from "~/lib/agent-run-queries";
import { transact } from "~/lib/sync/transactions";
import { getUserQuery } from "~/lib/queries";

const fmtTokens = (n: number) => n.toLocaleString("en-US");
const fmtTime = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

export default function AgentRunsPage() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getAgentRunsQuery(), { deferStream: true });
	const assign = useAction(assignAgentRunAction);
	const [notice, setNotice] = createSignal("");

	async function submitAssign(e: Event, id: string) {
		e.preventDefault();
		const fd = new FormData(e.currentTarget as HTMLFormElement);
		fd.set("id", id);
		const res = await assign(fd);
		setNotice(res?.error ?? res?.success ?? "");
	}

	// Dismiss is a tx (status-only write). Assign stays the action — it writes
	// an entity_links attribution row + validates the target, workflow logic.
	async function markIrrelevant(id: string) {
		const res = await transact({ kind: "agent-run", rowId: id, patch: { status: "dismissed" }, label: "Run dismissed" });
		// page renders query data — refetch once the write acks
		await revalidate(getAgentRunsQuery.key);
		setNotice(res === "synced" ? "Marked not relevant." : "");
	}

	return <Layout user={latest(user)}>
		<Title>Agent work — Basalt</Title>
		<h1 class="page-title">Agent work</h1>
		<p class="page-subtitle">One Pi task at a time. Link a run to a deliverable to count its tokens, model cost and agent runtime there.</p>
		<p class="muted" style={{ "margin-bottom": "24px" }}>Runtime is elapsed agent wall time, not your hours. Overlapping agents can run at once. Cost is Pi's API-equivalent estimate, not money spent on a subscription. Nothing creates a billable time entry.</p>
		<Show when={notice()}><p role="status">{notice()}</p></Show>
		<Show when={data()}>
			{(d) => <>
				<div class="section-heading">Needs a home · {d().runs.filter((r) => r.status === "proposed").length}</div>
				<Show when={d().runs.some((r) => r.status === "proposed")} fallback={<Card class="p-6"><p class="muted">All caught up. New Pi tasks appear here if you defer the end-of-task prompt.</p></Card>}>
					<div style={{ display: "grid", gap: "12px" }}>
						<For each={d().runs.filter((r) => r.status === "proposed")}>
							{(run) => <Card class="p-6">
								<div style={{ display: "flex", "justify-content": "space-between", gap: "16px", "flex-wrap": "wrap" }}>
									<div><strong>{run.title}</strong><div class="muted">{run.workspace ?? "Pi"} · {new Date(run.endedAt).toLocaleString()}</div></div>
									<div class="mono">{fmtTime(run.elapsedMs)} · {fmtTokens(run.tokens)} tokens · ${run.apiCostUsd.toFixed(2)} API-equiv</div>
								</div>
							<form onSubmit={(e) => { void submitAssign(e, run.id); }} style={{ display: "flex", gap: "8px", "margin-top": "14px", "flex-wrap": "wrap" }}>
									<label class="sr-only" for={`target-${run.id}`}>Deliverable or project for {run.title}</label>
									<select id={`target-${run.id}`} name="target" required class="input" style={{ "min-width": "220px" }}>
										<option value="">Choose deliverable, project or issue</option>
										<For each={d().deliverables}>{(v) => <option value={`deliverable:${v.id}`}>DEL-{v.number ?? "?"} · {v.title} ({v.projectName})</option>}</For>
										<For each={d().projects}>{(p) => <option value={`project:${p.id}`}>Project · {p.name}</option>}</For>
										<For each={d().issues}>{(i) => <option value={`issue:${i.id}`}>ISS-{i.number} · {i.title}</option>}</For>
									</select>
									<Button type="submit">Link and count</Button>
								<Button type="button" onClick={() => { void markIrrelevant(run.id); }}>Not relevant</Button>
								</form>
							</Card>}
						</For>
					</div>
				</Show>
				<div class="section-heading">Linked runs</div>
				<div style={{ display: "grid", gap: "12px" }}>
					<For each={d().runs.filter((r) => r.status === "confirmed")}>
						{(run) => <Card class="p-6">
							<div style={{ display: "flex", "justify-content": "space-between", gap: "16px", "flex-wrap": "wrap" }}>
								<div><strong>{run.title}</strong><div class="muted">{run.targetName ?? "Deleted target"} · {new Date(run.endedAt).toLocaleString()}</div></div>
								<div class="mono">{fmtTime(run.elapsedMs)} · {fmtTokens(run.tokens)} tokens · ${run.apiCostUsd.toFixed(2)} API-equiv</div>
							</div>
							<details style={{ "margin-top": "12px" }}><summary>Models and token breakdown</summary>
								<For each={run.usage}>{(u) => <p class="muted">{u.provider}/{u.model}: {fmtTokens(u.input)} in · {fmtTokens(u.output)} out · {fmtTokens(u.cacheRead)} cache read · {fmtTokens(u.cacheWrite)} cache write · ${u.apiCostUsd.toFixed(2)} API-equiv</p>}</For>
							</details>
						<form onSubmit={(e) => { void submitAssign(e, run.id); }} style={{ display: "flex", gap: "8px", "margin-top": "12px", "flex-wrap": "wrap" }}>
								<label class="sr-only" for={`move-${run.id}`}>Move {run.title}</label>
								<select id={`move-${run.id}`} name="target" required class="input"><option value="">Move to…</option><For each={d().deliverables}>{(v) => <option value={`deliverable:${v.id}`}>DEL-{v.number ?? "?"} · {v.title} ({v.projectName})</option>}</For><For each={d().projects}>{(p) => <option value={`project:${p.id}`}>Project · {p.name}</option>}</For><For each={d().issues}>{(i) => <option value={`issue:${i.id}`}>ISS-{i.number} · {i.title}</option>}</For></select>
								<Button type="submit">Move</Button>
							</form>
						</Card>}
					</For>
				</div>
			</>}
		</Show>
	</Layout>;
}
