import { Title } from "@solidjs/meta";
import { useParams } from "@solidjs/router";
import { createMemo, latest } from "solid-js";
import { For, Show } from "solid-js";
import PortalLayout from "~/components/PortalLayout";
import { getClientProjectQuery, getClientUserQuery } from "~/lib/client-queries";
import { projectProgress, DELIVERABLE_WEIGHTS } from "~/lib/project-progress";
import { usd } from "~/lib/value";
import { Card, Progress, ProgressTracker, type ProgressTrackerItem } from "@basaltac/ui";
import type { DeliverableStatus } from "~/db/schema";

const statusBadge: Record<DeliverableStatus, string> = {
	planned: "badge-paused",
	in_progress: "badge-active",
	review: "badge-active",
	completed: "badge-completed",
	blocked: "badge-paused",
};

// Status reads from the fill itself: full = complete, 3/4 = review, 1/2 = in
// progress, empty = planned. Red ring is reserved for blocked — attention,
// not progress.
const trackerItems = (deliverables: { title: string; status: DeliverableStatus }[]): ProgressTrackerItem[] =>
	deliverables.map((d) => ({
		label: d.title,
		value: DELIVERABLE_WEIGHTS[d.status] * 100,
		variant: d.status === "blocked" ? ("destructive" as const) : undefined,
	}));

type ActivityItem = { at: number; kind: "update" | "time"; title: string; text: string; when: string };

function ActivityRow(props: { a: ActivityItem }) {
	return (
		<div style={{ "margin-top": "12px" }}>
			<div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
				<span
					class={`badge ${props.a.kind === "update" ? "badge-active" : "badge-paused"}`}
					style={{ "font-size": "11px" }}
				>
				{props.a.kind === "update" ? "update" : "work log"}
				</span>
				<span style={{ "font-size": "13px", "font-weight": "500" }}>{props.a.title}</span>
				<span class="muted" style={{ "font-size": "12px" }}>{props.a.when}</span>
			</div>
			<div style={{ "font-size": "13px", "line-height": "1.5", "margin-top": "4px" }}>{props.a.text}</div>
		</div>
	);
}

export default function PortalProject() {
	const params = useParams();
	const user = createMemo(() => getClientUserQuery(), { deferStream: true });
	const data = createMemo(() => getClientProjectQuery(params.id ?? ""), { deferStream: true });

	return (
		<PortalLayout user={latest(user)}>
			<Title>Project — Basalt Client Portal</Title>
			<Show when={data()} fallback={<p class="muted">Loading…</p>}>
				{(d) => {
					const progress = () => projectProgress(d().deliverables);
					// Newest-first feed of deliverable notes + time marked to a deliverable.
					const activity = (): ActivityItem[] => {
						const titles = new Map(d().deliverables.map((x) => [x.id, x.title]));
						const items: ActivityItem[] = [];
						for (const delv of d().deliverables)
							for (const u of delv.updates)
								items.push({
									at: +new Date(u.createdAt),
									kind: "update",
									title: titles.get(u.deliverableId) ?? "Deliverable",
									text: u.body,
									when: new Date(u.createdAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
								});
						for (const t of d().timeEntries)
							items.push({
								at: +new Date(t.entryDate),
								kind: "time",
								title: titles.get(t.deliverableId ?? "") ?? "Deliverable",
								text: t.description?.trim() || "Work logged",
								when: new Date(t.entryDate).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
							});
						return items.sort((a, b) => b.at - a.at);
					};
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
							<Show when={d().proof}>{(proof) => <Card style={{ "margin-top": "24px" }}><a href={`/portal/proof/${proof().shortId}`}>Share feedback or review publication permission</a><p class="muted">Honest feedback stays private unless you explicitly approve the proposed public copy.</p></Card>}</Show>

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
												<span class="badge badge-paused text-destructive" style={{ "margin-left": "8px" }}>
													{progress().blocked} blocked
												</span>
											</Show>
											</div>
											</div>
											<div style={{ "font-size": "34px", "font-weight": "600", "line-height": "1" }}>
											{progress().percent}%
										</div>
									</div>

									{/* fill bar + one node per deliverable in plan order */}
									<Progress value={progress().percent} class="mt-4" />
									<ProgressTracker items={trackerItems(d().deliverables)} class="mt-2.5" />
								</Card>
							</Show>

							{/* ── Activity: latest at a glance, scrollable history under it ── */}
							<Show when={activity().length > 0}>
								<Card style={{ padding: "24px", "margin-top": "12px" }}>
									<div class="muted" style={{ "font-size": "12px", "text-transform": "uppercase", "letter-spacing": "0.05em" }}>
										Latest update
									</div>
									<ActivityRow a={activity()[0]} />
									<Show when={activity().length > 1}>
										<div style={{ "margin-top": "20px", "padding-top": "16px", "border-top": "1px solid rgba(250,250,250,0.1)", "max-height": "260px", "overflow-y": "auto", "padding-right": "4px" }}>
											<For each={activity().slice(1)}>{(a) => <ActivityRow a={a} />}</For>
										</div>
									</Show>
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
															<a href={`/portal/quotes/${q.shortId}`} class={`badge ${q.status === "accepted" ? "badge-completed" : "badge-active"}`} style={{ "text-decoration": "none", "text-transform": "capitalize" }}>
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
