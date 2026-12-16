import { Title } from "@solidjs/meta";
import { createMemo, createSignal, latest } from "solid-js";
import { revalidate, useAction } from "@solidjs/router";
import { For, Show, Loading, createMemo as memo } from "solid-js";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getSecurityFindingsQuery, createFixRequestAction, fixAllOpenFindingsAction, testFixPipelineAction } from "~/lib/admin-queries";
import { transact } from "~/lib/sync/transactions";
import { Button, Card } from "@basaltac/ui";
import { toast } from "~/lib/toast";

/** Weekly security audit — every deduped finding from the scan workflow,
 *  grouped by company, severity-first. Human decisions (accepted /
 *  false-positive) survive future scans; repo-scoped findings can open a
 *  fix PR with one click. */
export default function AdminSecurity() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getSecurityFindingsQuery(), { deferStream: true });
	const fix = useAction(createFixRequestAction);
	const runFixAll = useAction(fixAllOpenFindingsAction);
	const testPipeline = useAction(testFixPipelineAction);
	const [pipelineBusy, setPipelineBusy] = createSignal(false);

	async function submitPipelineTest() {
		setPipelineBusy(true);
		try {
			const r = await testPipeline();
			if (!r) {
				toast("No response from the pipeline check — check the server logs.", "error");
				return;
			}
			const lines = r.steps.map((s) => `${s.ok ? "✓" : "✗"} ${s.name}: ${s.detail}`);
			toast(lines.join(" · "), r.ok ? "success" : "error");
		} catch (err) {
			toast(`Pipeline check failed: ${err instanceof Error ? err.message : String(err)}`, "error");
		} finally {
			setPipelineBusy(false);
		}
	}
	// company filter — "all" or a company id
	const [company, setCompany] = createSignal("all");

	const companies = memo(() => {
		const seen = new Map<string, string>();
		for (const r of data()?.findings ?? []) if (r.companyName && r.finding.companyId) seen.set(r.finding.companyId, r.companyName);
		return [...seen.entries()].map(([id, name]) => ({ id, name }));
	});

	const visible = memo(() => {
		const rows = data()?.findings ?? [];
		return company() === "all" ? rows : rows.filter((r) => r.finding.companyId === company());
	});

	// Status decision is a tx (resolvedAt rides so fixed stamps instantly);
			// fix + fix-all stay actions — they spawn sandbox runners.
			async function submitStatus(findingId: string, status: string) {
				await transact({
					kind: "security-finding",
					rowId: findingId,
					patch: { status, resolvedAt: status === "fixed" ? new Date().toISOString() : null },
					label: `Finding ${status}`,
				});
				// page renders query data — refetch once the write acks
				await revalidate(getSecurityFindingsQuery.key);
			}

	const [busyId, setBusyId] = createSignal<string | null>(null);
	const [fixError, setFixError] = createSignal<string | null>(null);

	async function submitFix(findingId: string) {
		setBusyId(findingId);
		setFixError(null);
		try {
			const fd = new FormData();
			fd.set("finding_id", findingId);
			const result = await fix(fd);
			if (result?.error) setFixError(result.error);
			return result;
		} finally {
			setBusyId(null);
		}
	}

	// Fix-all feedback: the action can take a while (spawns up to 5 sandboxes)
	// and its success/error message is the only signal anything happened.
	const [fixAllBusy, setFixAllBusy] = createSignal(false);

	async function submitFixAll() {
		setFixAllBusy(true);
		try {
			const fd = new FormData();
			fd.set("company_id", company());
			const result = await runFixAll(fd);
			if (result?.error) toast(result.error, "error");
			else if (result?.success) toast(result.success, "success");
			else toast("No response from the fix action — check the server logs.", "error");
		} catch (err) {
			console.error("fix-all failed", err);
			toast("Could not start fixes — check the server logs.", "error");
		} finally {
			setFixAllBusy(false);
		}
	}

	// Fix-request state for this finding, from the recent-requests list the
	// query already loads. Live: the sandbox callback revalidates the page.
	const fixState = (findingId: string): string | undefined => {
		const j = (data()?.fixRequests ?? []).find((r) => r.findingId === findingId);
		if (!j) return undefined;
		if (j.status === "queued" || j.status === "running") return "fix running…";
		if (j.status === "failed") return `fix failed — ${(j.error ?? "sandbox error").slice(0, 80)}`;
		if (j.status === "cant_fix") return "agent couldn't fix — needs a human";
		if (j.status === "stopped") return "fix stopped";
		return undefined; // opened → the PR link shows instead
	};

	// Severity as ascending bars (critical = 4 filled) — no emojis.
	function SeverityBars(props: { severity: string }) {
		const filled = { critical: 4, high: 3, medium: 2, low: 1, info: 0 }[props.severity] ?? 2;
		return (
			<span
				title={`Severity: ${props.severity}`}
				aria-label={`Severity: ${props.severity}`}
				style={{ display: "inline-flex", gap: "2px", "align-items": "flex-end", height: "13px" }}
			>
				<For each={[0, 1, 2, 3]}>
					{(i) => (
						<span
							style={{
								width: "4px",
								height: `${5 + i * 3}px`,
								"border-radius": "1px",
								background: i < filled ? "currentColor" : "color-mix(in srgb, currentColor 18%, transparent)",
							}}
						/>
					)}
				</For>
			</span>
		);
	}

	return (
		<Layout user={latest(user)}>
			<Title>Security — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "16px", "margin-bottom": "32px", "flex-wrap": "wrap" }}>
				<div>
					<h1 class="page-title">Security</h1>
						<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
							Weekly audit findings across all client repos, sites, and infra.
						</p>
				</div>
				<select value={company()} onChange={(e) => setCompany(e.currentTarget.value)} style={{ "font-size": "13px", padding: "6px 10px" }} aria-label="Filter by company">
					<option value="all">All companies</option>
					<For each={companies()}>{(c) => <option value={c.id}>{c.name}</option>}</For>
				</select>
				<Show when={company() !== "all"}>
					<Button disabled={fixAllBusy()} onClick={submitFixAll}>
						{fixAllBusy() ? "Starting fixes…" : "Fix open findings"}
					</Button>
				</Show>
				<Button
					variant="outline"
					disabled={pipelineBusy()}
					onClick={() => void submitPipelineTest()}
					title="Probes each dependency of the fix-PR pipeline and names the broken one"
				>
					{pipelineBusy() ? "Testing pipeline…" : "Test fix pipeline"}
				</Button>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show
					when={visible().length}
					fallback={
						<p class="muted">
							No findings yet — the weekly workflow (Mondays 13:00 UTC) POSTs each
							client's scan results here. Trigger one from Actions → weekly-security-report.
						</p>
					}
				>
					<div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
						<For each={visible()}>
							{(row) => (
								<Card style={{ padding: "14px 20px", display: "flex", "flex-direction": "column", gap: "8px" }}>
									<div style={{ display: "flex", "align-items": "center", gap: "10px", "flex-wrap": "wrap" }}>
											<SeverityBars severity={row.finding.severity} />
										<strong style={{ "font-size": "14px" }}>{row.finding.title}</strong>
										<Show when={row.finding.kev}>
											<span class="badge">KEV — actively exploited</span>
										</Show>
										<span class="badge">{row.finding.tool}</span>
										<span class="badge">{row.finding.severity}</span>
										<Show when={row.companyName}>
											<span class="muted" style={{ "font-size": "13px" }}>{row.companyName}</span>
										</Show>
										<span class="muted" style={{ "font-size": "12px", "margin-left": "auto" }}>
											{row.finding.where} · seen {new Date(row.finding.lastSeenAt).toLocaleDateString()}
										</span>
									</div>
									<details>
										<summary style={{ cursor: "pointer", "font-size": "13px" }} class="muted">
											What this is and how to fix it
										</summary>
										<div style={{ "font-size": "13px", "white-space": "pre-wrap", "margin-top": "8px", display: "flex", "flex-direction": "column", gap: "8px" }}>
											<Show when={row.finding.detail}>
												<p style={{ margin: 0 }}>{row.finding.detail}</p>
											</Show>
											<Show when={row.finding.fixText}>
												<div>
													<p class="muted" style={{ margin: "0 0 4px", "font-size": "12px" }}>FIX</p>
													<pre class="mono" style={{ margin: 0, "white-space": "pre-wrap", background: "rgba(128,128,128,0.08)", padding: "8px 12px", "border-radius": "6px", "font-size": "12px" }}>{row.finding.fixText}</pre>
												</div>
											</Show>
										</div>
									</details>
									<div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
										<select
											value={row.finding.status}
											onChange={(e) => submitStatus(row.finding.id, e.currentTarget.value)}
											style={{ "font-size": "13px", padding: "4px 8px" }}
											aria-label={`Status for ${row.finding.title}`}
										>
											<For each={data()!.statuses}>
												{(s) => <option value={s}>{s === "new" ? "new this week" : s === "false_positive" ? "false positive" : s}</option>}
											</For>
										</select>
										<Show when={row.finding.prUrl}>
											<a href={row.finding.prUrl!} target="_blank" rel="noreferrer" class="mono" style={{ "font-size": "12px" }}>
												fix PR →
											</a>
										</Show>
											<Show
												when={fixState(row.finding.id)}
												fallback={
													<Button size="sm" disabled={busyId() === row.finding.id} onClick={() => submitFix(row.finding.id)} style={{ "margin-left": "auto" }}>
														{busyId() === row.finding.id ? "Starting…" : "Open fix PR"}
													</Button>
												}
											>
												<span class="badge" style={{ "margin-left": "auto" }}>{fixState(row.finding.id)}</span>
											</Show>
											<Show when={fixError()}>
												<span class="muted" style={{ "font-size": "12px" }}>{fixError()}</span>
											</Show>
									</div>
								</Card>
							)}
						</For>
					</div>
				</Show>
			</Loading>

			<Show when={data()?.reports.length}>
				<div class="section-heading" style={{ "margin-top": "32px" }}>Latest client reports</div>
				<div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
					<For each={data()!.reports}>
						{(r) => (
							<Card style={{ padding: "12px 20px", display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
								<strong style={{ "font-size": "13px" }}>{r.companyName}</strong>
								<span class="muted" style={{ "font-size": "12px" }}>{r.report.weekOf}</span>
								<Show when={r.report.verdict}>
									<span class="muted" style={{ "font-size": "12px" }}>{r.report.verdict}</span>
								</Show>
								<span style={{ "margin-left": "auto", display: "flex", gap: "12px", "font-size": "12px" }}>
												<a target="_blank" rel="noreferrer" href={`/api/security-report?path=${encodeURIComponent(r.report.htmlPath)}`}>HTML</a>
												<a target="_blank" rel="noreferrer" href={`/api/security-report?path=${encodeURIComponent(r.report.pdfPath)}&download=1`}>PDF</a>
								</span>
							</Card>
						)}
					</For>
				</div>
			</Show>

			<Show when={data()?.fixRequests.length}>
				<div class="section-heading" style={{ "margin-top": "32px" }}>Recent fix PRs</div>
				<div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
					<For each={data()!.fixRequests}>
						{(j) => (
							<Card style={{ padding: "12px 20px", display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
								<span class="mono" style={{ "font-weight": "600", "font-size": "13px" }}>{j.repo}</span>
								<span class="badge">{j.status}</span>
								<Show when={j.prUrl}>
									<a href={j.prUrl!} target="_blank" rel="noreferrer" style={{ "font-size": "12px" }}>view PR →</a>
								</Show>
								<Show when={j.error}>
									<span class="muted" style={{ "font-size": "12px" }}>{j.error}</span>
								</Show>
								<span class="muted" style={{ "font-size": "12px", "margin-left": "auto" }}>{new Date(j.createdAt).toLocaleString()}</span>
							</Card>
						)}
					</For>
				</div>
			</Show>
		</Layout>
	);
}
