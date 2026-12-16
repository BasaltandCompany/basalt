import { Title } from "@solidjs/meta";
import { createMemo, For, Show, Loading, createSignal, createEffect, latest } from "solid-js";
import { useAction, revalidate } from "@solidjs/router";

import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import ConfirmButton from "~/components/ConfirmButton";
import {
	createIssueAction,
	createProjectForIssueAction,
	deleteIssueAction,
	getIssuesQuery,
	getProjectsForSelectQuery,
	getUsersQuery,
	getCompaniesForSelectQuery,
} from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { Card } from "@basaltac/ui";
import { Avatar, PriorityIcon, STATUS_LABEL, StatusDot } from "~/components/issue-visuals";
import SelectField from "~/components/select-field";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { ISSUE_STATUSES, type Issue } from "~/db/schema";

const STATUS_OPTIONS = ISSUE_STATUSES.map((s) => ({ value: s, label: s.replace("_", " ") }));

const PRIORITY_OPTIONS = [
	{ value: "0", label: "No priority" },
	{ value: "1", label: "Urgent" },
	{ value: "2", label: "High" },
	{ value: "3", label: "Medium" },
	{ value: "4", label: "Low" },
];

;

const COMMENT_ICON = "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z";

// "Nov 27", with the year when it isn't the current one ("May 2026")
function createdLabel(v: Date | string): string {
	const d = new Date(v);
	const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
	if (d.getFullYear() !== new Date().getFullYear()) return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
	return d.toLocaleDateString("en-US", opts);
}

export default function Issues() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const issues = createMemo(() => getIssuesQuery(), { deferStream: true });
	const projects = createMemo(() => getProjectsForSelectQuery(), { deferStream: true });
	const users = createMemo(() => getUsersQuery(), { deferStream: true });
	const companies = createMemo(() => getCompaniesForSelectQuery(), { deferStream: true });
	const createIssue = useAction(createIssueAction);
	const createProjectForIssue = useAction(createProjectForIssueAction);
	const deleteIssue = useAction(deleteIssueAction);
	const [filter, setFilter] = createSignal<string>("all");
	const [projectFilter, setProjectFilter] = createSignal<string>("");
	const [sort, setSort] = createSignal<string>("priority");
	const [newProject, setNewProject] = createSignal(false);

	// sync pool: the list renders from the pool once seeded, so status moves and
	// agent edits appear here instantly
	createEffect(
		() => issues(),
		(list) => {
			if (!list) return;
			ingestKind("issue", list as unknown as PoolRow[], {
				reconcile: true,
				refetch: () => void revalidate("admin-issues"),
			});
		},
	);
	type IssueRow = Issue & { projectName: string | null; parentNumber: number | null; commentCount: number; prCount: number; shortId: string };
	const list = () => (poolSeeded("issue") ? poolRows<IssueRow>("issue") : issues() ?? []);
	// pool rows carry parentIssueId but not the query-only parentNumber join —
	// resolve the ↳ chip through the pool's own id→number map
	const parentNumberOf = (issue: IssueRow): number | null => {
		if (issue.parentNumber) return issue.parentNumber;
		if (!issue.parentIssueId) return null;
		return poolRows<IssueRow>("issue").find((r) => r.id === issue.parentIssueId)?.number ?? null;
	};
	const [view, setView] = createSignal<string>("all");
	const filtered = () => {
		const all = list();
		let rows = all;
		if (filter() === "open") rows = rows.filter((i) => !["done", "canceled"].includes(i.status));
		else if (filter() !== "all") rows = rows.filter((i) => i.status === filter());
		const pf = projectFilter();
		if (pf === "none") rows = rows.filter((i) => !i.projectId);
		else if (pf) rows = rows.filter((i) => i.projectId === pf);
		// Linear-style views.
		// "Created" matches the auth email stamped into issues.createdBy.
		// "Assigned" is keyed off the users table because issues.assignee stores a
		// NAME and users has no email link to auth. Solo-shop identity convention
		// (same one createIssueCommentAction uses for comment authors): the human
		// is the kind="human" row. If none exists, show nothing rather than silently
		// widening to every issue.
		if (view() === "assigned") {
			// latest(): stale-while-revalidate reads — a 5s-stale query refetching on
			// back-navigation must not suspend the page back into its loading state
			// when settled data (or the pool) can render right now.
			const me = (latest(users) ?? []).find((u) => u.kind === "human")?.name;
			rows = me ? rows.filter((i) => i.assignee === me) : [];
		} else if (view() === "created") {
			const email = latest(user)?.email;
			if (email) rows = rows.filter((i) => i.createdBy === email);
		}
		if (sort() === "priority") {
			const rank = (p: number) => (p >= 1 && p <= 4 ? p : 99); // urgent → low, none last
			rows = [...rows].sort(
				(a, b) => rank(a.priority) - rank(b.priority) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
			);
		}
		return rows;
	};
	// Linear board grouping: urgent actives on top, everything else active, then
	// finished work. A specific status chip filters to one flat group.
	const groups = createMemo(() => {
		const rows = filtered();
		const isDone = (i: IssueRow) => i.status === "done" || i.status === "canceled";
		if (filter() !== "all" && filter() !== "open") {
			return [{ label: filter() === "all" ? "All issues" : STATUS_LABEL[filter()] ?? filter(), rows }];
		}
		const out: { label: string; rows: IssueRow[] }[] = [
			{ label: "Urgent issues", rows: rows.filter((i) => i.priority === 1 && !isDone(i)) },
			{ label: "Other active", rows: rows.filter((i) => i.priority !== 1 && !isDone(i)) },
		];
		const finished = rows.filter(isDone);
		if (finished.length) out.push({ label: "Done & canceled", rows: finished });
		return out;
	});

	async function handleStatus(issue: IssueRow, status: string) {
		if (status === issue.status) return;
		await transact({ kind: "issue", rowId: issue.id, patch: { status }, label: "Issue status" });
	}

	async function handlePriority(issue: IssueRow, priority: string) {
		await transact({ kind: "issue", rowId: issue.id, patch: { priority: Number(priority) }, label: "Issue priority" });
	}

	async function handleProject(issue: IssueRow, projectId: string) {
		const v = projectId || null;
		if ((issue.projectId ?? null) === v) return;
		await transact({ kind: "issue", rowId: issue.id, patch: { projectId: v }, label: "Issue project" });
	}

	return (
		<Layout user={latest(user)}>
			<Title>Issues — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "24px" }}>
				<h1 class="page-title" style={{ "margin-bottom": "0" }}>
					Issues
				</h1>
				<CreateDialog
					label="New Issue"
					title="New Issue"
					submitLabel="Create Issue"
					successMessage="Issue created."
					onSubmit={async (fd) => {
						if (fd.get("project_id") === "__new__") {
							const created = await createProjectForIssue(fd);
							if (created?.error) return created;
							if (created?.projectId) {
								fd.set("project_id", String(created.projectId));
								setNewProject(false);
							}
						}
						return createIssue(fd) as Promise<{ error?: string } | undefined>;
					}}
				>
					<div class="form-group">
						<label for="issue_title">Title</label>
						<input type="text" id="issue_title" name="title" required placeholder="Fix the sync race on stage moves" />
					</div>
					<div class="form-group">
						<label for="issue_desc">Description</label>
						<textarea id="issue_desc" name="description" rows={3} placeholder="What needs doing?" />
					</div>
					<div class="form-row">
						<div class="form-group">
							<label for="issue_status">Status</label>
							<SelectField id="issue_status" name="status" value="backlog" options={STATUS_OPTIONS} />
						</div>
						<div class="form-group">
							<label for="issue_priority">Priority</label>
							<SelectField id="issue_priority" name="priority" value="0" options={PRIORITY_OPTIONS} />
						</div>
					</div>
					<div class="form-row">
						<div class="form-group">
							<label for="issue_assignee">Assignee</label>
							<SelectField
								id="issue_assignee"
								name="assignee"
								placeholder="Unassigned"
								options={() => (users() ?? []).filter((u) => u.active).map((u) => ({ value: u.name, label: u.kind === "agent" ? `${u.name} (agent)` : u.name }))}
							/>
						</div>
						<div class="form-group">
							<label for="issue_project">Project (optional)</label>
							<SelectField
								id="issue_project"
								name="project_id"
								placeholder="No project…"
								options={() => [{ value: "__new__", label: "＋ New project…" }, ...(projects() ?? []).map((p) => ({ value: p.id, label: p.name }))]}
								onChange={(v) => setNewProject(v === "__new__")}
							/>
						</div>
					</div>
					<Show when={newProject()}>
						<div class="form-row">
							<div class="form-group">
								<label for="issue_new_project_name">New project name</label>
								<input type="text" id="issue_new_project_name" name="new_project_name" placeholder="Website revamp" />
							</div>
							<div class="form-group">
								<label for="issue_new_project_company">Company</label>
								<SelectField
									id="issue_new_project_company"
									name="new_project_company"
									placeholder="Client…"
									options={() => (companies() ?? []).map((c) => ({ value: c.id, label: c.name }))}
								/>
							</div>
						</div>
					</Show>
				</CreateDialog>
			</div>

			<div style={{ display: "flex", gap: "6px", "margin-bottom": "12px" }}>
				<For each={["all", "assigned", "created"]}>
					{(v) => (
						<button
							class={`badge ${view() === v ? "badge-active" : "badge-paused"}`}
							style={{ cursor: "pointer", border: "none" }}
							onClick={() => setView(v)}
						>
							{v === "all" ? "All issues" : v === "assigned" ? "Assigned to me" : "Created by me"}
						</button>
					)}
				</For>
			</div>

			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", gap: "12px", "margin-bottom": "16px", "flex-wrap": "wrap" }}>
				<div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
					<For each={["all", "open", ...ISSUE_STATUSES]}>
						{(f) => (
							<button
								class={`badge ${filter() === f ? "badge-active" : "badge-paused"}`}
								style={{ cursor: "pointer", border: "none", "text-transform": "capitalize" }}
								onClick={() => setFilter(f)}
							>
								{f.replace("_", " ")}
							</button>
						)}
					</For>
				</div>
				<div style={{ display: "flex", gap: "6px", "align-items": "center", "margin-left": "auto" }}>
					<SelectField
						aria-label="Sort"
						value={sort()}
						options={[
							{ value: "priority", label: "Priority first" },
							{ value: "recent", label: "Recently updated" },
						]}
						onChange={(v) => setSort(v)}
						style={{ "max-width": "180px" }}
					/>
					<SelectField
						aria-label="Filter by project"
						value={projectFilter() || null}
						options={() => [
							{ value: "", label: "All projects" },
							{ value: "none", label: "No project" },
							...(projects() ?? []).map((p) => ({ value: p.id, label: p.name })),
						]}
						onChange={(v) => setProjectFilter(v)}
						style={{ "max-width": "200px" }}
					/>
				</div>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={issues()} fallback={<p class="muted">Loading…</p>}>
					{(_loaded) => (
						<>
						<For each={groups()}>
							{(group) => (
								<Show when={group.rows.length > 0} fallback={null}>
									<div class="section-heading" style={{ "margin-top": "20px", display: "flex", gap: "8px", "align-items": "baseline" }}>
										{group.label}
										<span class="muted" style={{ "font-size": "12px", "text-transform": "none", "letter-spacing": "0" }}>{group.rows.length}</span>
									</div>
									<div>
										<For each={group.rows}>
											{(issue) => (
												<div
													style={{
														display: "flex",
														"align-items": "center",
														gap: "10px",
														padding: "8px 12px",
														"border-bottom": "1px solid var(--border)",
													}}
												>
												<span class="mono muted" style={{ "font-size": "12px", flex: "none" }}>
													ISS-{issue.number}
												</span>
												<Show when={parentNumberOf(issue)}>
													<span class="mono muted" style={{ "font-size": "11px", flex: "none" }} title="Sub-issue of this parent">
														↳ ISS-{parentNumberOf(issue)}
													</span>
												</Show>
																<a href={`/admin/issues/${issue.shortId}`} style={{ "font-weight": "500", flex: "1 1 120px", "min-width": "120px" }}>
																	{issue.title}
																</a>
													<Show when={issue.commentCount > 0}>
														<span class="muted" style={{ display: "inline-flex", "align-items": "center", gap: "3px", "font-size": "12px", flex: "none" }}>
															<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
																<path d={COMMENT_ICON} />
															</svg>
															{issue.commentCount}
														</span>
													</Show>
													<Show when={issue.prCount > 0}>
														<span class="mono muted" style={{ "font-size": "12px", flex: "none" }}>
															{issue.prCount} PR
														</span>
													</Show>
													<div style={{ "margin-left": "auto", display: "flex", "align-items": "center", gap: "10px", flex: "none" }}>
																<SelectField
																	aria-label="Project"
																								value={issue.projectId ?? "none"}
																								options={() => [{ value: "none", label: "—" }, ...(projects() ?? []).map((p) => ({ value: p.id, label: p.name }))]}
																								placeholder="—"
																								onChange={(v) => handleProject(issue, v === "none" ? "" : v)}
																	style={{ padding: "2px 6px", "font-size": "12px", height: "24px", width: "130px", background: "transparent", "border-color": "transparent" }}
																/>
														<Avatar name={() => issue.assignee} />
														<div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
															<PriorityIcon priority={() => issue.priority} />
															<SelectField
																aria-label="Priority"
																value={String(issue.priority)}
																options={PRIORITY_OPTIONS}
																onChange={(v) => handlePriority(issue, v)}
																style={{ padding: "3px 6px", "font-size": "12px", width: "92px" }}
															/>
														</div>
														<div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
															<StatusDot status={() => issue.status} />
															<SelectField
																aria-label="Status"
																value={issue.status}
																options={STATUS_OPTIONS}
																onChange={(v) => handleStatus(issue, v)}
																style={{ padding: "3px 6px", "font-size": "12px", width: "104px" }}
															/>
														</div>
														<span class="muted" style={{ "font-size": "12px", "white-space": "nowrap", width: "52px", "text-align": "right" }}>
															{createdLabel(issue.createdAt)}
														</span>
														<ConfirmButton
															label="Delete"
															danger
															onConfirm={async () => {
																const fd = new FormData();
																fd.set("id", issue.id);
																return deleteIssue(fd);
															}}
														/>
													</div>
												</div>
											)}
										</For>
									</div>
										</Show>
									)}
								</For>
								<Show when={filtered().length === 0}>
									<Card class="empty">No issues here.</Card>
								</Show>
							</>
						)}
					</Show>
				</Loading>
			</Layout>
	);
}
