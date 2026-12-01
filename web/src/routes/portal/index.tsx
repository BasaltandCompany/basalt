import { Title } from "@solidjs/meta";
import { createMemo } from "solid-js";
import { For, Show } from "solid-js";
import PortalLayout from "~/components/PortalLayout";
import {
	getClientDashboardQuery,
	getClientUserQuery,
	getClientValueQuery,
} from "~/lib/client-queries";
import { usd } from "~/lib/value";
import { Button, Card } from "@basaltac/ui";
import type { DeliverableStatus } from "~/db/schema";
import { projectProgress } from "~/lib/project-progress";

const statusBadge: Record<DeliverableStatus, string> = {
	planned: "badge-paused",
	in_progress: "badge-active",
	review: "badge-active",
	completed: "badge-completed",
	blocked: "badge-paused",
};

export default function PortalHome() {
	const user = createMemo(() => getClientUserQuery(), { deferStream: true });
	const data = createMemo(() => getClientDashboardQuery(), {
		deferStream: true,
	});
	const value = createMemo(() => getClientValueQuery(), { deferStream: true });

	return (
		<PortalLayout user={user()}>
			<Title>Overview — Basalt Client Portal</Title>
			<h1 class="page-title">Projects</h1>
			<p class="page-subtitle">All engagements across your companies</p>

			<Show when={data()}>
				{(d) => (
					<>
						<div class="stat-grid">
							<div class="stat-card">
								<div class="label">Projects</div>
								<div class="value">{d().projects.length}</div>
							</div>
							<div class="stat-card">
								<div class="label">Deliverables</div>
								<div class="value">{d().deliverables.length}</div>
							</div>
							<div class="stat-card">
								<div class="label">Open Invoices</div>
								<div class="value">{d().invoiceCount}</div>
							</div>
							<div class="stat-card">
								<div class="label">Hours logged · {Math.round((d().hoursThisWeek ?? 0) * 10) / 10}h this week</div>
								<div class="value">{Math.round((d().hoursTotal ?? 0) * 10) / 10}h</div>
							</div>
							<Show when={value()?.hasVisibleSavings}>
								<a href="/portal/value" style={{ "text-decoration": "none" }}>
									<div class="stat-card">
										<div class="label">Saved to date</div>
										<div class="value">{usd(value()?.savedToDate ?? 0)}</div>
									</div>
								</a>
							</Show>
						</div>

						{/* ── Projects list ────────────────────────── */}
						<div style={{ "margin-top": "32px" }}>
							<div class="section-heading">Projects</div>
							<div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
								<For each={d().projects} fallback={<Card class="empty">No projects yet.</Card>}>
								{(proj) => {
									const p = projectProgress(
										d().deliverables.filter((x) => x.projectId === proj.id),
									);
									return (
										<a href={`/portal/projects/${proj.id}`} style={{ "text-decoration": "none", color: "inherit", display: "block" }}>
											<Card style={{ padding: "20px" }}>
											<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center" }}>
												<div>
													<span style={{ "font-size": "15px", "font-weight": "500" }}>{proj.name}</span>
													<span class="muted" style={{ "font-size": "13px", "margin-left": "8px" }}>{proj.companyName}</span>
												</div>
												<span style={{ "text-transform": "capitalize", "font-size": "13px" }} class="muted">
													{proj.engagementType === "project"
														? `$${(proj.fixedPrice ?? 0).toLocaleString()} fixed`
														: `$${proj.hourlyRate}/hr`}
												</span>
											</div>
											<Show when={p.total > 0}>
												<div style={{ "margin-top": "12px", display: "flex", "align-items": "center", gap: "10px" }}>
													<div style={{ flex: "1", height: "4px", background: "rgba(128,128,128,0.2)", "border-radius": "2px", overflow: "hidden" }}>
														<div style={{ height: "100%", width: `${p.percent}%`, background: "rgba(188,156,92,1)" }} />
													</div>
													<span class="muted" style={{ "font-size": "11px", "white-space": "nowrap" }}>
														{p.completed}/{p.total} · {p.percent}%
													</span>
												</div>
											</Show>
											</Card>
										</a>
									);
								}}
								</For>
							</div>
						</div>


						{/* ── Updates ─────────────────────────────── */}
						<Show when={(d().updates ?? []).length > 0}>
							<div style={{ "margin-top": "32px" }}>
								<div class="section-heading">Updates</div>
								<div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
									<For each={d().updates}>
										{(u) => (
											<Card style={{ padding: "20px" }}>
												<div class="muted" style={{ "font-size": "12px" }}>
													{u.projectName} · {new Date(u.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
												</div>
												<Show when={u.title}>
													<div style={{ "font-size": "15px", "font-weight": 500, "margin-top": "4px" }}>{u.title}</div>
												</Show>
												<div style={{ "font-size": "14px", "line-height": "1.55", "margin-top": "6px", "white-space": "pre-line" }}>{u.body}</div>
											</Card>
										)}
									</For>
								</div>
							</div>
						</Show>

						{/* ── Deliverables ─────────────────────────── */}
						<div style={{ "margin-top": "32px" }}>
							<div class="section-heading">Deliverables</div>
							<div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
								<For each={d().deliverables} fallback={<Card class="empty">No deliverables yet.</Card>}>
									{(delv) => (
										<Card style={{ padding: "20px" }}>
											<div style={{ display: "flex", "justify-content": "space-between", "align-items": "flex-start", gap: "12px" }}>
												<div>
													<span style={{ "font-size": "15px", "font-weight": "500" }}>{delv.title}</span>
													<span class={`badge ${statusBadge[delv.status]}`} style={{ "margin-left": "8px", "text-transform": "capitalize" }}>
														{delv.status.replace("_", " ")}
													</span>
												</div>
											</div>
											<Show when={delv.description}>
												<p class="muted" style={{ "font-size": "13px", "margin-top": "6px" }}>{delv.description}</p>
											</Show>

											<Show when={delv.updates.length > 0}>
												<div style={{ "margin-top": "12px", "padding-left": "12px", "border-left": "2px solid rgba(188,156,92,0.3)" }}>
													<For each={delv.updates}>
														{(upd) => (
															<div style={{ "margin-bottom": "8px" }}>
																<div class="muted" style={{ "font-size": "11px" }}>
																	{new Date(upd.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
																</div>
																<div style={{ "font-size": "13px", "line-height": "1.5" }}>{upd.body}</div>
															</div>
														)}
													</For>
												</div>
											</Show>
										</Card>
									)}
								</For>
							</div>
						</div>

						<div style={{ "margin-top": "24px", display: "flex", gap: "12px" }}>
							<Button as="a" variant="outline" href="/portal/documents">View Documents</Button>
							<Button as="a" variant="outline" href="/portal/invoices">View Invoices</Button>
							<Button as="a" variant="outline" href="/portal/api-keys">API Keys</Button>
						</div>
					</>
				)}
			</Show>
		</PortalLayout>
	);
}
