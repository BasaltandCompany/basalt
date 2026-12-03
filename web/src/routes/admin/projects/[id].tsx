import { Title } from "@solidjs/meta";
import { createMemo, createEffect } from "solid-js";
import { useNavigate, useParams, useAction, revalidate } from "@solidjs/router";
import { For, Show, Loading, createSignal } from "solid-js";
import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import ProjectDocuments from "~/components/ProjectDocuments";
import ConfirmButton from "~/components/ConfirmButton";
import {
	createTimeEntryAction,
	deleteTimeEntryAction,
	getProjectEntriesQuery,
	getProjectQuery,
	getUserQuery,
} from "~/lib/queries";
import { createDeliverableAction, getDeliverablesQuery, deleteDeliverableAction, updateQuoteMetaAction, importQuoteToProjectAction, getProjectQuotesQuery, getProjectQuotePartsQuery, getQuotesQuery, getCompaniesForSelectQuery, postProjectUpdateAction, getProjectUpdatesQuery } from "~/lib/admin-queries";
import type { LintViolation } from "~/lib/voice-lint";
import { updateProjectAction } from "~/lib/queries";
import type { DeliverableStatus, ProjectStatus, QuoteStatus, Project } from "~/db/schema";
import { money } from "~/lib/quotes";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRow } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { Button, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";
import SelectField from "~/components/select-field";

const STATUS_OPTIONS: DeliverableStatus[] = [
	"planned",
	"in_progress",
	"review",
	"completed",
	"blocked",
];

const statusBadge: Record<DeliverableStatus, string> = {
	planned: "badge-paused",
	in_progress: "badge-active",
	review: "badge-active",
	completed: "badge-completed",
	blocked: "badge-paused",
};

const PROJECT_STATUS_OPTIONS: ProjectStatus[] = ["active", "paused", "completed"];

const quoteBadge: Record<QuoteStatus, string> = {
	draft: "badge-paused",
	sent: "badge-active",
	accepted: "badge-completed",
	rejected: "badge-paused",
};

export default function ProjectDetail() {
	const params = useParams();
	const navigate = useNavigate();
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const project = createMemo(() => getProjectQuery(params.id!), { deferStream: true });
	const entries = createMemo(() => getProjectEntriesQuery(params.id!), { deferStream: true });
	const deliverables = createMemo(() => getDeliverablesQuery(params.id!), { deferStream: true });
	const companies = createMemo(() => getCompaniesForSelectQuery(), { deferStream: true });
	const projectQuotes = createMemo(() => getProjectQuotesQuery(params.id!), { deferStream: true });
	const quoteParts = createMemo(() => getProjectQuotePartsQuery(params.id!), { deferStream: true });
	const projectUpdates = createMemo(() => getProjectUpdatesQuery(params.id!), { deferStream: true });
	const allQuotes = createMemo(() => getQuotesQuery(), { deferStream: true });
	const createEntry = useAction(createTimeEntryAction);
	const deleteEntry = useAction(deleteTimeEntryAction);
	const deleteDeliverable = useAction(deleteDeliverableAction);
	const createDeliverable = useAction(createDeliverableAction);
	const updateProject = useAction(updateProjectAction);
	// sync pool: the project row feeds the pool so the index list updates
	// instantly on edits, and status/name/date edits go through the tx engine
	createEffect(
		() => project(),
		(row) => {
			if (!row) return;
			ingestKind("project", [row as unknown as PoolRow], {
				refetch: () => void revalidate("project"),
			});
		},
	);
	const updateQuoteMeta = useAction(updateQuoteMetaAction);
	const importQuote = useAction(importQuoteToProjectAction);
	const statusForms: Record<string, HTMLFormElement> = {};
	const [error, setError] = createSignal("");
	// Guard + in-flight indicator: a second click while the action runs must
	// not submit a duplicate entry.
	const [logging, setLogging] = createSignal(false);
	const [updateDeliverableId, setUpdateDeliverableId] = createSignal<string | null>(null);

	// Status-update broadcast: post + optional stakeholder email. A voice-lint
	// block keeps the violations visible with an override, like the outbox composer.
	const postUpdate = useAction(postProjectUpdateAction);
	const [posting, setPosting] = createSignal(false);
	const [postMsg, setPostMsg] = createSignal("");
	const [postIsError, setPostIsError] = createSignal(false);
	type PostUpdateResult = { error?: string; success?: string; blocked?: "voice_lint"; violations?: LintViolation[] };
	const [postBlocked, setPostBlocked] = createSignal<PostUpdateResult | null>(null);

	async function handlePostUpdate(e: SubmitEvent) {
		e.preventDefault();
		const form = e.currentTarget as HTMLFormElement;
		setPosting(true);
		setPostMsg("");
		setPostIsError(false);
		setPostBlocked(null);
		const res = (await postUpdate(new FormData(form))) as PostUpdateResult;
		setPosting(false);
		if (res?.blocked === "voice_lint") {
			setPostBlocked(res);
			return;
		}
		if (res?.error) {
			setPostMsg(res.error);
			setPostIsError(true);
			return;
		}
		setPostMsg(res?.success ?? "Update posted.");
		form.reset();
	}
	const [statusSaving, setStatusSaving] = createSignal(false);

	const today = new Date().toISOString().slice(0, 10);
	const totalHours = () =>
		(entries() ?? []).reduce((sum, e) => sum + e.hours, 0);
	// hours linked to one deliverable (rollup on each deliverable card)
	const linkedHours = (deliverableId: string) =>
		(entries() ?? []).filter((e) => e.deliverableId === deliverableId).reduce((sum, e) => sum + e.hours, 0);
	// hours attributed to a quote line item ("part" of the quote)
	const loggedPartHours = (quoteItemId: string) =>
		(entries() ?? []).filter((e) => e.quoteItemId === quoteItemId).reduce((sum, e) => sum + e.hours, 0);
	// parts grouped by their quote, preserving the query's quote order
	const quoteGroups = () => {
		const parts = quoteParts() ?? [];
		const groups: { quoteId: string; title: string; parts: typeof parts }[] = [];
		for (const part of parts) {
			const g = groups.find((x) => x.quoteId === part.quoteId);
			if (g) g.parts.push(part);
			else groups.push({ quoteId: part.quoteId, title: part.quoteTitle, parts: [part] });
		}
		return groups;
	};
	const partName = (id: string | null) => (quoteParts() ?? []).find((p) => p.id === id)?.name;

	async function handleLog(e: Event) {
		e.preventDefault();
		if (logging()) return;
		setError("");
		setLogging(true);
		try {
			const form = e.target as HTMLFormElement;
			const fd = new FormData(form);
			fd.set("_referer", `/admin/projects/${params.id}`);
			const result = (await createEntry(fd)) as { error?: string } | undefined;
			if (result?.error) setError(result.error);
			else form.reset();
		} catch (e) {
			// A failed action (cold server, network flap) must surface inline, not
			// escape to the error boundary — the request may still have landed.
			setError(e instanceof Error && e.message ? e.message : "Couldn't reach the server — try again.");
		} finally {
			setLogging(false);
		}
	}

	async function handleStatus(id: string, current: string, status: string) {
		if (!status || status === current || statusSaving()) return;
		setStatusSaving(true);
		try {
			await transact({ kind: "project", rowId: id, patch: { status }, label: "Project status" });
		} finally {
			setStatusSaving(false);
		}
	}

	// Reversible — nothing is lost, so no confirm dialog.
	async function handleUnlink(quoteId: string) {
		const fd = new FormData();
		fd.set("id", quoteId);
		fd.set("project_id", "");
		await updateQuoteMeta(fd);
	}

	// Same action as Attach — pulls items/dates added after attaching.
	async function handleImport(quoteId: string) {
		const fd = new FormData();
		fd.set("quote_id", quoteId);
		fd.set("project_id", params.id!);
		await importQuote(fd);
	}

	const dateRange = (proj: Pick<Project, "startDate" | "endDate">) => {
		const fmt = (d: string) =>
			new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
		if (proj.startDate && proj.endDate) return ` · ${fmt(proj.startDate)} – ${fmt(proj.endDate)}`;
		if (proj.startDate) return ` · starts ${fmt(proj.startDate)}`;
		if (proj.endDate) return ` · ends ${fmt(proj.endDate)}`;
		return "";
	};

	return (
		<Layout user={user()}>
			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={project()} fallback={<p class="muted">Loading…</p>}>
					{(p) => (
						<>
							<Title>{p().name} — Basalt</Title>
							<a href="/admin/projects" class="muted" style={{ "font-size": "13px", "margin-bottom": "8px", display: "inline-block" }}>
								All Projects
							</a>
							<div style={{ display: "flex", "justify-content": "space-between", "align-items": "flex-start", gap: "16px" }}>
								<div>
									<h1 class="page-title" style={{ "margin-bottom": "0" }}>{p().name}</h1>
									<p class="page-subtitle">
										{p().companyName} · <span style={{ "text-transform": "capitalize" }}>{p().engagementType}</span>{p().engagementType === "project" ? ` · $${(p().fixedPrice ?? 0).toLocaleString()} fixed` : ` · $${p().hourlyRate}/hr`}
										{p().monthlyCapHours ? ` · ${p().monthlyCapHours}h cap` : ""}
										{dateRange(p())}
									</p>
								</div>
								<div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-shrink": 0, "padding-top": "6px" }}>
									<SelectField
										aria-label="Project status"
										value={p().status}
										options={PROJECT_STATUS_OPTIONS.map((s) => ({ value: s, label: s }))}
										onChange={(s) => handleStatus(p().id, p().status, s)}
										style={{ "font-size": "13px" }}
									/>
									<CreateDialog
										label="Edit Project"
										title="Edit Project"
										submitLabel="Save Changes"
										successMessage="Saved."
						onSubmit={async (fd) => {
							fd.set("id", p().id);
							// transactional fields ride the tx engine (optimistic, one tx);
							// company/engagement-type changes keep the action (FK + enum wiring)
							const row = poolRow<Project>("project", p().id) ?? p();
							const patch: Record<string, unknown> = {};
							const setIf = (fdKey: string, col: string, coerce: (v: string) => unknown) => {
								if (!fd.has(fdKey)) return;
								const v = String(fd.get(fdKey) ?? "");
								patch[col] = coerce(v);
							};
							setIf("name", "name", (v) => v);
							setIf("hourly_rate", "hourlyRate", Number);
							setIf("fixed_price", "fixedPrice", (v) => (v === "" ? null : Number(v)));
							setIf("monthly_cap_hours", "monthlyCapHours", (v) => (v === "" ? null : Number(v)));
							setIf("start_date", "startDate", (v) => v || null);
							setIf("end_date", "endDate", (v) => v || null);
							setIf("notes", "notes", (v) => v || null);
							if (fd.get("company_id") !== row.companyId || fd.get("engagement_type") !== row.engagementType) {
								return updateProject(fd) as Promise<{ error?: string; success?: string } | undefined>;
							}
							await transact({ kind: "project", rowId: p().id, patch, label: "Project update" });
							return { success: "Saved." };
						}}
									>
										<EditProjectForm p={p()} companies={companies() ?? []} />
									</CreateDialog>
								</div>
							</div>

							<Show when={p().notes}>
								<Card style={{ "margin-bottom": "32px" }}>
									<div class="section-heading" style={{ "margin-top": "0" }}>Scope</div>
									<p class="muted" style={{ "white-space": "pre-wrap" }}>{p().notes}</p>
								</Card>
							</Show>

							{/* Deliverables — client-visible */}
							<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "16px" }}>
								<div class="section-heading" style={{ margin: "0" }}>Deliverables</div>
								<CreateDialog
									label="Add Deliverable"
									title="Add Deliverable"
									submitLabel="Create Deliverable"
									triggerClass="btn btn-sm btn-primary"
									onSubmit={(fd) => {
										fd.set("project_id", p().id);
										return createDeliverable(fd) as Promise<{ error?: string; success?: string }>;
									}}
								>
									<div class="form-group">
										<label for="delv_title">Title</label>
										<input type="text" id="delv_title" name="title" required placeholder="Discovery & Requirements" />
									</div>
									<div class="form-group">
										<label for="delv_desc">Description</label>
										<textarea id="delv_desc" name="description" rows={2} placeholder="What does this deliverable include?" />
									</div>
								</CreateDialog>
							</div>

							<Loading fallback={<p class="muted">Loading…</p>}>
								<Show when={deliverables()} fallback={<p class="muted">Loading…</p>}>
									{(list) => (
										<Show when={list().length > 0} fallback={<Card class="empty">No deliverables yet.</Card>}>
											<div style={{ display: "flex", "flex-direction": "column", gap: "12px", "margin-bottom": "40px" }}>
												<For each={list()}>
													{(delv) => (
														<Card style={{ padding: "20px" }}>
															<div style={{ display: "flex", "justify-content": "space-between", "align-items": "flex-start", gap: "12px" }}>
																<div style={{ flex: "1" }}>
															<span style={{ "font-size": "15px", "font-weight": "500" }}>{delv.title}</span>
															<Show when={delv.number != null}>
																<span
																	class="muted"
																	style={{ "font-size": "12px", "margin-left": "8px", "font-family": "monospace" }}
																	title="Put this key in the branch name or PR title and the GitHub App links the PR here"
																>
																	DEL-{delv.number}
																</span>
															</Show>
																			<span class={`badge ${statusBadge[delv.status]}`} style={{ "margin-left": "8px", "text-transform": "capitalize" }}>
																				{delv.status.replace("_", " ")}
																			</span>
																			<Show when={linkedHours(delv.id) > 0}>
																				<span class="muted" style={{ "font-size": "12px", "margin-left": "8px" }}>
																					{linkedHours(delv.id)}h logged
																				</span>
																			</Show>
																</div>
																{/* Status changer */}
																<form method="post" action="/admin/projects/update-deliverable" style={{ display: "inline-flex", gap: "0" }} ref={(f) => (statusForms[delv.id] = f)}>
																	<input type="hidden" name="id" value={delv.id} />
																	<input type="hidden" name="_referer" value={`/admin/projects/${params.id}`} />
																	<input type="hidden" name="status" value={delv.status} />
																	<SelectField
																		value={delv.status}
																		style={{ padding: "6px 12px", "font-size": "13px" }}
																		options={STATUS_OPTIONS.map((opt) => ({ value: opt, label: opt.replace("_", " ") }))}
																		onChange={(v) => {
																			// ponytail: Kobalte's controlled value pins its hidden select, so the posted
																			// status rides this input; upgrade path = move section to transact().
																			if (!v) return;
																			const f = statusForms[delv.id];
																			const input = f?.querySelector<HTMLInputElement>('input[name="status"]');
																			if (!f || !input) return;
																			input.value = v;
																			f.requestSubmit();
																		}}
																	/>
																</form>
															</div>
													<Show when={delv.description}>
														<p class="muted" style={{ "font-size": "13px", "margin-top": "6px" }}>{delv.description}</p>
													</Show>

													{/* Linked PRs (GitHub App webhook) — chip dot follows GitHub state */}
													<Show when={delv.prs.length > 0}>
														<div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px", "margin-top": "10px" }}>
															<For each={delv.prs}>
																{(pr) => (
																	<a
																		href={pr.url}
																		target="_blank"
																		rel="noreferrer"
																		class="badge badge-paused"
																		style={{ "font-size": "12px", "text-transform": "none", display: "inline-flex", "align-items": "center", gap: "6px" }}
																	>
																		<span
																			style={{
																				width: "7px",
																				height: "7px",
																				"border-radius": "50%",
																				background: pr.merged ? "#a371f7" : pr.state === "open" ? "#3fb950" : "#8b949e",
																			}}
																		/>
																		#{pr.number} {pr.title}
																		<span class="muted">{pr.repo}</span>
																	</a>
																)}
															</For>
														</div>
													</Show>

															{/* Updates */}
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

															{/* Add update + delete */}
															<div style={{ display: "flex", gap: "8px", "margin-top": "12px", "align-items": "center" }}>
																<Show
																	when={updateDeliverableId() === delv.id}
																	fallback={
																		<Button variant="outline" size="sm" onClick={() => setUpdateDeliverableId(delv.id)}>
																			Add Update
																		</Button>
																	}
																>
																	<form method="post" action="/admin/projects/add-update" style={{ flex: "1", display: "flex", gap: "8px" }}>
																		<input type="hidden" name="deliverable_id" value={delv.id} />
																		<input type="hidden" name="_referer" value={`/admin/projects/${params.id}`} />
																		<input type="text" name="body" placeholder="Progress update…" required style={{ flex: "1", "padding": "8px 14px", "font-size": "13px" }} />
																		<Button size="sm" type="submit">Post</Button>
																		<Button variant="outline" size="sm" type="button"  onClick={() => setUpdateDeliverableId(null)}>Cancel</Button>
																	</form>
																</Show>
																<ConfirmButton
																label="Delete"
																danger
																style={{ "margin-left": "auto" }}
																onConfirm={async () => {
																	const fd = new FormData();
																	fd.set("id", delv.id);
																	return deleteDeliverable(fd);
																}}
															/>
															</div>
														</Card>
													)}
												</For>
											</div>
										</Show>
									)}
								</Show>
							</Loading>

							{/* Quotes — accepted+signed = the contract */}
							<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "16px" }}>
								<div class="section-heading" style={{ margin: "0" }}>Quotes</div>
								<CreateDialog
									label="Attach Quote"
									title="Attach Quote"
									submitLabel="Attach"
									triggerClass="btn btn-sm btn-primary"
									onSubmit={async (fd) => {
										fd.set("quote_id", String(fd.get("quote_id") || ""));
										fd.set("project_id", p().id);
										return importQuote(fd) as Promise<{ error?: string; success?: string } | undefined>;
									}}
								>
									<div class="form-group">
										<label for="attach_quote">Quote</label>
										<SelectField
											id="attach_quote"
											name="quote_id"
											required
											placeholder="Select a quote…"
											options={() =>
												(allQuotes() ?? [])
													.filter((q) => !q.projectId && q.companyId === p().companyId)
													.map((q) => ({ value: q.id, label: `${q.title} — ${money(q.totals.total)}` }))
											}
										/>
									</div>
									<p class="muted" style={{ "font-size": "12px", margin: "8px 0 0" }}>
										Only quotes with no project yet, from this project's company. Attaching links the quote, copies its start/end dates onto the project, and imports its required line items as deliverables.
									</p>
								</CreateDialog>
							</div>
							<Loading fallback={<p class="muted">Loading…</p>}>
								<Show when={projectQuotes()} fallback={<p class="muted">Loading…</p>}>
									{(list) => (
										<Show when={list().length > 0} fallback={<Card class="empty">No quotes attached.</Card>}>
											<div style={{ display: "flex", "flex-direction": "column", gap: "12px", "margin-bottom": "40px" }}>
												<For each={list()}>
													{(q) => (
															<Card style={{ padding: "20px" }}>
																<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px" }}>
																	<a href={`/admin/quotes/${q.id}`} style={{ "font-size": "15px", "font-weight": "500" }}>{q.title}</a>
																	<div style={{ display: "flex", "align-items": "center", gap: "12px" }}>
																		<span class={`badge ${quoteBadge[q.status]}`} style={{ "text-transform": "capitalize" }}>{q.status}</span>
																		<span class="mono muted" style={{ "font-size": "13px" }}>{money(q.total)}</span>
																		<Button variant="outline" size="sm" onClick={() => handleImport(q.id)}>Import</Button>
																		<Button variant="outline" size="sm" onClick={() => handleUnlink(q.id)}>Unlink</Button>
																	</div>
																</div>
																<Show when={q.startDate || q.endDate}>
																	<p class="muted" style={{ "font-size": "12px", margin: "6px 0 0" }}>
																		{[q.startDate, q.endDate].filter(Boolean).join(" → ")}
																	</p>
																</Show>
															</Card>
													)}
												</For>
											</div>
										</Show>
									)}
								</Show>
							</Loading>
							
							{/* Documents */}
							<ProjectDocuments
								projectId={params.id!}
								referer={`/admin/projects/${params.id}`}
							/>

							{/* Status update broadcast */}
							<div class="section-heading">Status Update</div>
							<Card style={{ "margin-bottom": "32px" }}>
								<form onSubmit={handlePostUpdate}>
									<input type="hidden" name="project_id" value={p().id} />
									<div class="form-group">
										<label for="update_title">Title (optional)</label>
										<input id="update_title" name="title" placeholder="Weekly update" />
									</div>
									<div class="form-group">
										<label for="update_body">Update</label>
										<textarea id="update_body" name="body" rows={4} required placeholder="What moved this week…" />
									</div>
									<div class="form-group">
										<label style={{ display: "flex", "align-items": "center", gap: "8px", cursor: "pointer" }}>
											<input type="checkbox" name="notify" checked style={{ width: "auto" }} />
											Email stakeholders
										</label>
									</div>
									<Show when={postBlocked()}>
										{(blocked) => (
											<div class="form-group">
												<p class="login-error">Voice rules flagged {blocked().violations?.length ?? 0} thing(s):</p>
												<ul style={{ "font-size": "13px", margin: "6px 0 12px", "padding-left": "20px" }}>
													<For each={blocked().violations ?? []}>{(v) => <li>{v.rule}: “{v.matched}”</li>}</For>
												</ul>
												<label style={{ display: "flex", "align-items": "center", gap: "8px", cursor: "pointer" }}>
													<input type="checkbox" name="override_lint" style={{ width: "auto" }} />
													Send anyway (override)
												</label>
											</div>
										)}
									</Show>
									<Show when={postMsg()}>
										<p class={postIsError() ? "login-error" : "muted"} style={{ "margin-bottom": "12px" }}>{postMsg()}</p>
									</Show>
									<Button type="submit" disabled={posting()}>{posting() ? "Posting…" : "Post update"}</Button>
								</form>
								<Show when={(projectUpdates() ?? []).length > 0}>
									<div style={{ "margin-top": "24px", "border-top": "1px solid rgba(0,0,0,0.08)", "padding-top": "16px" }}>
										<div class="muted" style={{ "font-size": "12px", "margin-bottom": "8px" }}>Recent updates</div>
										<For each={projectUpdates()}>
											{(u) => (
												<div style={{ "margin-bottom": "10px" }}>
													<span class="muted" style={{ "font-size": "12px" }}>{new Date(u.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
													{" · "}
													<span style={{ "font-size": "13px" }}>{u.title ?? u.body.slice(0, 80)}</span>
													<Show when={u.emailedAt}><span class="badge badge-completed" style={{ "margin-left": "8px", "font-size": "11px" }}>emailed</span></Show>
												</div>
											)}
										</For>
									</div>
								</Show>
							</Card>


							{/* Log form — admin only */}
							<div class="section-heading">Log Time</div>
							<Card style={{ "margin-bottom": "32px" }}>
								<form onSubmit={handleLog}>
									<input type="hidden" name="project_id" value={p().id} />
									<div class="form-row">
										<div class="form-group">
											<label for="entry_date">Date</label>
											<input type="date" id="entry_date" name="entry_date" value={today} required />
										</div>
										<div class="form-group">
											<label for="hours">Hours</label>
											<input type="number" id="hours" name="hours" step="0.25" min="0.25" placeholder="2.5" required />
										</div>
									</div>
									<div class="form-group">
										<label for="description">What did you do?</label>
										<textarea id="description" name="description" rows={2} required placeholder="What was accomplished…" />
									</div>
									<div class="form-group">
										<label for="deliverable_id">Deliverable (optional)</label>
										<select id="deliverable_id" name="deliverable_id" style={{ width: "100%" }}>
											<option value="">— none —</option>
											<For each={deliverables() ?? []}>{(d) => <option value={d.id}>{d.title}</option>}</For>
										</select>
									</div>
									<div class="form-group">
										<label for="quote_item_id">Quote part (optional)</label>
										<select id="quote_item_id" name="quote_item_id" style={{ width: "100%" }}>
											<option value="">— none —</option>
											<For each={quoteGroups()}>{(g) => (
												<optgroup label={g.title}>
													<For each={g.parts}>
														{(part) => <option value={part.id}>{part.name} · quoted {part.quotedHours}h</option>}
													</For>
												</optgroup>
											)}</For>
										</select>
									</div>
									<div class="form-group">
										<label style={{ display: "flex", "align-items": "center", gap: "8px", cursor: "pointer" }}>
											<input type="checkbox" name="billable" checked style={{ width: "auto" }} />
											Billable
										</label>
									</div>
									<Show when={error()}>
										<p class="login-error" style={{ "margin-bottom": "12px" }}>{error()}</p>
									</Show>
									<Button type="submit"  disabled={logging()}>
							{logging() ? "Logging…" : "Log Entry"}
						</Button>
								</form>
								{/* Per-part burn: quoted vs logged hours for every line item of
									this project's quotes */}
								<Show when={(quoteParts() ?? []).length > 0}>
									<div style={{ "margin-top": "20px", "border-top": "1px solid rgba(0,0,0,0.08)", "padding-top": "16px" }}>
										<div class="muted" style={{ "font-size": "12px", "margin-bottom": "10px" }}>Hours per quote part</div>
										<For each={quoteGroups()}>
											{(g) => (
												<div style={{ "margin-bottom": "14px" }}>
													<div class="muted" style={{ "font-size": "12px", "margin-bottom": "6px" }}>{g.title}</div>
													<For each={g.parts}>
														{(part) => {
															const logged = loggedPartHours(part.id);
															const pct = part.quotedHours > 0 ? Math.round((logged / part.quotedHours) * 100) : 0;
															return (
																<div style={{ "margin-bottom": "8px" }}>
																	<div style={{ display: "flex", "justify-content": "space-between", gap: "12px", "font-size": "13px" }}>
																		<span>{part.name}</span>
																		<span class="muted mono" style={{ "white-space": "nowrap" }}>
																			{logged}h / {part.quotedHours}h{pct !== 0 ? ` · ${pct}%` : ""}
																		</span>
																	</div>
																	<div style={{ height: "4px", background: "rgba(0,0,0,0.06)", "border-radius": "2px", "margin-top": "4px", overflow: "hidden" }}>
																		<div style={{ height: "100%", width: `${Math.min(100, pct)}%`, background: pct > 100 ? "#dc2626" : "var(--accent)", "border-radius": "2px" }} />
																	</div>
																</div>
															);
														}}
													</For>
												</div>
											)}
										</For>
									</div>
								</Show>
							</Card>

							{/* Entries */}
							<div style={{ display: "flex", "justify-content": "space-between", "align-items": "baseline" }}>
								<div class="section-heading" style={{ "margin-top": "0" }}>
									Time Entries
								</div>
								<div class="muted mono" style={{ "font-size": "13px" }}>
									Total: {totalHours()} hrs
								</div>
							</div>
							<Show
								when={(entries() ?? []).length > 0}
								fallback={<p class="empty">No entries yet.</p>}
							>
								<Table class="table">
									<TableHeader>
										<TableRow>
											<TableHead>Date</TableHead>
											<TableHead>Description</TableHead>
											<TableHead style={{ "text-align": "right" }}>Hours</TableHead>
											<TableHead></TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										<For each={entries() ?? []}>
											{(e) => (
												<TableRow>
													<TableCell class="muted" style={{ "white-space": "nowrap" }}>
														{new Date(e.entryDate).toLocaleDateString("en-US", {
															month: "short",
															day: "numeric",
															year: "numeric",
														})}
													</TableCell>
													<TableCell>
														{e.description}
														<Show when={partName(e.quoteItemId)}>
															<span class="muted" style={{ "font-size": "12px" }}> · {partName(e.quoteItemId)}</span>
														</Show>
													</TableCell>
													<TableCell class="hours" style={{ "text-align": "right" }}>{e.hours}</TableCell>
													<TableCell style={{ width: "40px" }}>
														<ConfirmButton
													label="Delete"
													class="delete-btn"
													onConfirm={async () => {
														const fd = new FormData();
														fd.set("id", e.id);
														return deleteEntry(fd);
													}}
												/>
													</TableCell>
												</TableRow>
											)}
										</For>
									</TableBody>
								</Table>
							</Show>
						</>
					)}
				</Show>
			</Loading>
		</Layout>
	);
}

// Edit dialog body — own signal so the conditional pricing fields follow the
// type select the same way the New Project dialog does. Re-mounts on every
// dialog open, so values always start from the live project row.
function EditProjectForm(props: { p: Project; companies: { id: string; name: string }[] }) {
	const [type, setType] = createSignal(props.p.engagementType);
	const isHourly = () => type() !== "project";
	return (
		<>
			<div class="form-group">
				<label for="edit_name">Project Name</label>
				<input type="text" id="edit_name" name="name" required value={props.p.name} />
			</div>
			<div class="form-group">
				<label for="edit_company">Company</label>
				<SelectField
					id="edit_company"
					name="company_id"
					required
					value={props.p.companyId}
					options={props.companies.map((c) => ({ value: c.id, label: c.name }))}
				/>
			</div>
			<div class="form-row">
				<div class="form-group">
					<label for="edit_type">Engagement Type</label>
					<SelectField
						id="edit_type"
						name="engagement_type"
						value={type()}
						onChange={setType}
						options={[
							{ value: "hourly", label: "Hourly" },
							{ value: "retainer", label: "Retainer (monthly cap)" },
							{ value: "project", label: "Project (fixed price)" },
						]}
					/>
				</div>
				<Show when={isHourly()}>
					<div class="form-group">
						<label for="edit_hourly_rate">Hourly Rate ($)</label>
						<input type="number" id="edit_hourly_rate" name="hourly_rate" step="1" min="0" value={String(props.p.hourlyRate)} />
					</div>
				</Show>
				<Show when={!isHourly()}>
					<div class="form-group">
						<label for="edit_fixed_price">Fixed Price ($)</label>
						<input type="number" id="edit_fixed_price" name="fixed_price" step="100" min="0" required value={String(props.p.fixedPrice ?? "")} />
					</div>
				</Show>
				<Show when={type() === "retainer"}>
					<div class="form-group">
						<label for="edit_cap">Monthly Cap (hours)</label>
						<input
							type="number"
							id="edit_cap"
							name="monthly_cap_hours"
							step="1"
							min="0"
							value={props.p.monthlyCapHours != null ? String(props.p.monthlyCapHours) : ""}
							placeholder="Leave blank if uncapped"
						/>
					</div>
				</Show>
			</div>
			<div class="form-row">
				<div class="form-group">
					<label for="edit_status">Status</label>
					<SelectField
						id="edit_status"
						name="status"
						value={props.p.status}
						options={PROJECT_STATUS_OPTIONS.map((s) => ({ value: s, label: s }))}
					/>
				</div>
				<div class="form-group">
					<label for="edit_start">Start Date</label>
					<input type="date" id="edit_start" name="start_date" value={props.p.startDate ?? ""} />
				</div>
				<div class="form-group">
					<label for="edit_end">End Date</label>
					<input type="date" id="edit_end" name="end_date" value={props.p.endDate ?? ""} />
				</div>
			</div>
			<div class="form-group">
				<label for="edit_notes">Scope / Notes</label>
				<textarea id="edit_notes" name="notes" rows={3}>{props.p.notes ?? ""}</textarea>
			</div>
		</>
	);
}
