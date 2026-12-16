import { Title } from "@solidjs/meta";
import { createMemo, createSignal, latest } from "solid-js";
import { revalidate, useAction } from "@solidjs/router";
import { For, Show, Loading } from "solid-js";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getReviewerFindingsQuery, createFixRequestAction, testFixPipelineAction } from "~/lib/admin-queries";
import { transact } from "~/lib/sync/transactions";
import { Button, Card } from "@basaltac/ui";

/** Audit-lane findings — every OpenSec-style finding the PR audits proved or
 *  flagged, newest first, severity-first. resolve/reject are the human
 *  decisions; reject is terminal (the result page loses its fix button). */
export default function AdminReviewerFindings() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getReviewerFindingsQuery(), { deferStream: true });
	const fix = useAction(createFixRequestAction);
	const testPipeline = useAction(testFixPipelineAction);
	const [pipelineBusy, setPipelineBusy] = createSignal(false);
	const [pipelineResult, setPipelineResult] = createSignal("");

	async function submitPipelineTest() {
		setPipelineBusy(true);
		setPipelineResult("");
		try {
			const r = await testPipeline();
			if (!r) {
				setPipelineResult("No response from the pipeline check — check the server logs.");
				return;
			}
			setPipelineResult(`${r.ok ? "ready" : "broken"} — ${r.steps.map((s) => `${s.ok ? "✓" : "✗"} ${s.name}: ${s.detail}`).join(" · ")}`);
		} catch (err) {
			setPipelineResult(`Pipeline check failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setPipelineBusy(false);
		}
	}
	// status filter — "all" or a lifecycle status
	const [filter, setFilter] = createSignal("all");

	const visible = createMemo(() => {
		const rows = data()?.rows ?? [];
		return filter() === "all" ? rows : rows.filter((r) => r.finding.status === filter());
	});

	// resolve/reject is a tx; the fix PR stays an action (sandbox spawn).
			async function submitStatus(findingId: string, status: string) {
				await transact({ kind: "pr-finding", rowId: findingId, patch: { status }, label: `Finding ${status}` });
				// page renders query data — refetch once the write acks
				await revalidate(getReviewerFindingsQuery.key);
			}

	async function submitFix(reviewerFindingId: string) {
		const fd = new FormData();
		fd.set("reviewer_finding_id", reviewerFindingId);
		return fix(fd);
	}

	const STATUSES = ["all", "open", "proven", "fix_suggested", "fixing", "resolved", "rejected"];

	return (
		<Layout user={latest(user)}>
			<Title>Audit findings — Basalt</Title>
			<div style={{ "margin-bottom": "32px" }}>
				<h1 class="page-title">Audit findings</h1>
				<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
					Findings from the PR audit lane — proven with local PoCs when the sandbox could run them, static otherwise.
					Result pages are the unguessable /f/ links clients receive; resolve or reject here. Reviews live in{" "}
					<a href="/admin/github/reviews">reviews</a>; install approvals in <a href="/admin/github/installations">installations</a>.
				</p>
			</div>
			<div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "margin-bottom": "16px" }}>
			<For each={STATUSES}>
				{(s) => (
					<Button size="sm" variant={filter() === s ? "default" : "outline"} onClick={() => setFilter(s)}>
						{s}
					</Button>
				)}
			</For>
			<Button size="sm" variant="outline" disabled={pipelineBusy()} onClick={() => void submitPipelineTest()} title="Probes each dependency of the fix-PR pipeline and names the broken one">
				{pipelineBusy() ? "Testing pipeline…" : "Test fix pipeline"}
			</Button>
		</div>
		<Show when={pipelineResult()}>
			<p class="muted" style={{ "font-size": "12px", "margin-bottom": "16px" }}>{pipelineResult()}</p>
		</Show>
			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show
					when={visible().length}
					fallback={<p class="muted">No findings yet — they land when the audit lane posts a review.</p>}
				>
					<div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
						<For each={visible()}>
							{(row) => (
								<Card style={{ padding: "14px 20px", display: "flex", "flex-direction": "column", gap: "8px" }}>
									<div style={{ display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
										<span class="mono" style={{ "font-weight": "600", "font-size": "13px" }}>
											{row.finding.repo}
											<Show when={row.finding.prNumber}>#{row.finding.prNumber}</Show>
										</span>
										<span class="badge">
											{row.finding.severity}
											<Show when={row.finding.cwe}> · {row.finding.cwe}</Show>
										</span>
										<span class="badge">{row.finding.status}</span>
										<Show when={row.finding.staticOnly}>
											<span class="badge">static only</span>
										</Show>
										<Show when={row.companyName}>
											<span class="muted" style={{ "font-size": "13px" }}>{row.companyName}</span>
										</Show>
										<Show when={row.finding.fixRef}>
											<a href={row.finding.fixRef!} style={{ "font-size": "13px" }}>
												fix PR
											</a>
										</Show>
										<span class="muted" style={{ "font-size": "12px", "margin-left": "auto" }}>
											{new Date(row.finding.updatedAt).toLocaleString()}
										</span>
									</div>
									<div style={{ "font-weight": 600, "font-size": "14px" }}>{row.finding.title}</div>
									<details>
										<summary style={{ cursor: "pointer", "font-size": "13px" }} class="muted">
											Evidence &amp; trace
										</summary>
										<Show when={row.finding.traceMd}>
											<div style={{ "font-size": "13px", "white-space": "pre-wrap", "margin-top": "8px" }}>
												<strong>Trace:</strong> {row.finding.traceMd}
											</div>
										</Show>
										<Show when={row.finding.pocMd}>
											<div style={{ "font-size": "13px", "white-space": "pre-wrap", "margin-top": "8px" }}>
												<strong>PoC:</strong> {row.finding.pocMd}
											</div>
										</Show>
										<Show when={row.finding.evidenceMd}>
											<div style={{ "font-size": "13px", "white-space": "pre-wrap", "margin-top": "8px" }}>
												<strong>Evidence:</strong> {row.finding.evidenceMd}
											</div>
										</Show>
									</details>
									<div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
										<Show when={row.finding.status !== "resolved" && row.finding.status !== "rejected"}>
											<Button size="sm" onClick={() => submitStatus(row.finding.id, "resolved")}>
												Resolve
											</Button>
											<Button size="sm" variant="outline" onClick={() => submitStatus(row.finding.id, "rejected")}>
												Reject
											</Button>
											<Button size="sm" variant="outline" onClick={() => submitFix(row.finding.id)}>
												Open fix PR
											</Button>
										</Show>
									</div>
								</Card>
							)}
						</For>
					</div>
				</Show>
			</Loading>
		</Layout>
	);
}
