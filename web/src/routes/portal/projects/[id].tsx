import { Title } from "@solidjs/meta";
import { useParams } from "@solidjs/router";
import { createMemo } from "solid-js";
import { For, Show } from "solid-js";
import PortalLayout from "~/components/PortalLayout";
import { getClientProjectQuery, getClientUserQuery } from "~/lib/client-queries";
import { projectProgress, DELIVERABLE_WEIGHTS } from "~/lib/project-progress";
import { usd } from "~/lib/value";
import { Card } from "@basaltac/ui";
import type { DeliverableStatus } from "~/db/schema";

const statusBadge: Record<DeliverableStatus, string> = {
	planned: "badge-paused",
	in_progress: "badge-active",
	review: "badge-active",
	completed: "badge-completed",
	blocked: "badge-paused",
};

const GOLD = "rgba(188,156,92,1)";
const RED = "#c0392b";

// Shipment-tracker node styling by stage weight: filled gold → partial →
// outlined. Blocked breaks the line in red instead of reading as "not started".
function nodeStyle(status: DeliverableStatus): { bg: string; border: string } {
	if (status === "blocked") return { bg: RED, border: RED };
	if (status === "planned") return { bg: "transparent", border: "rgba(128,128,128,0.5)" };
	const w = DELIVERABLE_WEIGHTS[status];
	return { bg: w >= 1 ? GOLD : `rgba(188,156,92,${w})`, border: GOLD };
}

export default function PortalProject() {
	const params = useParams();
	const user = createMemo(() => getClientUserQuery(), { deferStream: true });
	const data = createMemo(() => getClientProjectQuery(params.id ?? ""), { deferStream: true });

	return (
		<PortalLayout user={user()}>
			<Title>Project — Basalt Client Portal</Title>
			<Show when={data()} fallback={<p class="muted">Loading…</p>}>
				{(d) => {
					const progress = () => projectProgress(d().deliverables);
					return (
						<div style={{ "max-width": "820px", margin: "0 auto" }}>
							<a href="/portal" class="muted" style={{ "font-size": "13px", "text-decoration": "none" }}>
								← All projects
							</a>
							<h1 class="page-title" style={{ "margin-bottom": "4px" }}>{d().project.name}</h1>
							<p class="page-subtitle">
								{d().project.companyName}
								{" · "}
								<span style={{ "text-transform": "capitalize" }}>
									{d().project.engagementType === "project"
										? `$${(d().project.fixedPrice ?? 0).toLocaleString()} fixed`
										: `$${d().project.hourlyRate}/hr`}
								</span>
							</p>

							<Show when={progress().total > 0}>
								<Card style={{ padding: "24px", "margin-top": "24px" }}>
									<div style={{ display: "flex", "justify-content": "space-between", "align-items": "baseline" }}>
										<div>
											<div class="muted" style={{ "font-size": "12px", "text-transform": "uppercase", "letter-spacing": "0.05em" }}>
												Progress
											</div>
											<div style={{ "font-size": "14px", "margin-top": "2px" }}>
												{progress().completed} of {progress().total} complete
												<Show when={progress().blocked > 0}>
													<span class="badge badge-paused" style={{ "margin-left": "8px", color: RED }}>
														{progress().blocked} blocked
													</span>
												</Show>
											</div>
										</div>
										<div style={{ "font-size": "34px", "font-weight": "600", "line-height": "1" }}>
											{progress().percent}%
										</div>
									</div>

									{/* the track: fill bar + one node per deliverable in plan order */}
									<div style={{ "margin-top": "18px", position: "relative" }}>
										<div style={{ height: "4px", background: "rgba(128,128,128,0.2)", "border-radius": "2px", overflow: "hidden" }}>
											<div style={{ height: "100%", width: `${progress().percent}%`, background: GOLD, transition: "width 0.4s ease" }} />
										</div>
										<div style={{ display: "flex", "margin-top": "10px", gap: "4px" }}>
											<For each={d().deliverables}>
												{(delv) => {
													const s = nodeStyle(delv.status);
													return (
														<div style={{ flex: "1", "min-width": "0", display: "flex", "flex-direction": "column", "align-items": "center", gap: "6px" }} title={`${delv.title} — ${delv.status.replace("_", " ")}`}>
															<div
																style={{
																	width: "12px",
																	height: "12px",
																	"border-radius": "50%",
																	background: s.bg,
																	border: `2px solid ${s.border}`,
																	"box-sizing": "border-box",
																}}
															/>
															<div class="muted" style={{ "font-size": "11px", "white-space": "nowrap", overflow: "hidden", "text-overflow": "ellipsis", "max-width": "100%" }}>
																{delv.title}
															</div>
														</div>
													);
												}}
											</For>
										</div>
									</div>
								</Card>
							</Show>

							<div style={{ display: "flex", "flex-direction": "column", gap: "12px", "margin-top": "24px" }}>
								<div class="section-heading">Deliverables</div>
								<For each={d().deliverables} fallback={<Card class="empty">No deliverables yet.</Card>}>
									{(delv) => (
										<Card style={{ padding: "20px" }}>
											<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px" }}>
												<div>
													<span style={{ "font-size": "15px", "font-weight": "500" }}>{delv.title}</span>
													<span class={`badge ${statusBadge[delv.status]}`} style={{ "margin-left": "8px", "text-transform": "capitalize" }}>
														{delv.status.replace("_", " ")}
													</span>
												</div>
												<Show when={delv.hours > 0}>
													<span class="mono muted" style={{ "font-size": "12px" }}>{Math.round(delv.hours * 10) / 10}h logged</span>
												</Show>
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

							{/* ── Updates ─────────────────────────────── */}
							<Show when={d().updates.length > 0}>
								<div style={{ "margin-top": "32px" }}>
									<div class="section-heading">Project updates</div>
									<div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
										<For each={d().updates}>
											{(u) => (
												<Card style={{ padding: "20px" }}>
													<div class="muted" style={{ "font-size": "12px" }}>
														{new Date(u.createdAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
													</div>
													<Show when={u.title}>
														<div style={{ "font-size": "14px", "font-weight": "500", "margin-top": "4px" }}>{u.title}</div>
													</Show>
													<div style={{ "font-size": "13px", "line-height": "1.6", "margin-top": "6px", "white-space": "pre-wrap" }}>{u.body}</div>
												</Card>
											)}
										</For>
									</div>
								</div>
							</Show>

							{/* ── Related: everything else about this project ── */}
							<Show when={d().quotes.length > 0 || d().invoices.length > 0 || d().documents.length > 0}>
								<div style={{ "margin-top": "32px" }}>
									<div class="section-heading">Related</div>
									<Card style={{ padding: "16px 20px" }}>
										<Show when={d().quotes.length > 0}>
											<div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center" }}>
												<span class="muted" style={{ "font-size": "12px", width: "80px" }}>Quotes</span>
												<For each={d().quotes}>
													{(q) => (
														<a href={`/portal/quotes/${q.id}`} class={`badge ${q.status === "accepted" ? "badge-completed" : "badge-active"}`} style={{ "text-decoration": "none", "text-transform": "capitalize" }}>
															{q.title} · {q.status}
														</a>
													)}
												</For>
											</div>
										</Show>
										<Show when={d().invoices.length > 0}>
											<div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center", "margin-top": d().quotes.length > 0 ? "10px" : "0" }}>
												<span class="muted" style={{ "font-size": "12px", width: "80px" }}>Invoices</span>
												<For each={d().invoices}>
													{(inv) => (
														<a href="/portal/invoices" class={`badge ${inv.status === "paid" ? "badge-completed" : "badge-active"}`} style={{ "text-decoration": "none", "text-transform": "capitalize" }}>
															{inv.number} · {usd(inv.amount)} · {inv.status}
														</a>
													)}
												</For>
											</div>
										</Show>
										<Show when={d().documents.length > 0}>
											<div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center", "margin-top": d().quotes.length > 0 || d().invoices.length > 0 ? "10px" : "0" }}>
												<span class="muted" style={{ "font-size": "12px", width: "80px" }}>Documents</span>
												<For each={d().documents}>
													{(doc) => (
														<a href="/portal/documents" class="badge badge-active" style={{ "text-decoration": "none" }}>
															{doc.title}
														</a>
													)}
												</For>
											</div>
										</Show>
									</Card>
								</div>
							</Show>
						</div>
					);
				}}
			</Show>
		</PortalLayout>
	);
}
