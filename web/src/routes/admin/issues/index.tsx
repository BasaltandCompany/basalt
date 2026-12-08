import { Title } from "@solidjs/meta";
import { createMemo, For, Show, Loading, createSignal, createEffect } from "solid-js";
import { useAction, revalidate } from "@solidjs/router";

import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import ConfirmButton from "~/components/ConfirmButton";
import { createIssueAction, deleteIssueAction, getIssuesQuery, getProjectsForSelectQuery, getUsersQuery } from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";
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

const statusBadge: Record<string, string> = {
	backlog: "badge-paused",
	todo: "badge-paused",
	in_progress: "badge-active",
	in_review: "badge-active",
	done: "badge-completed",
	canceled: "badge-paused",
};

const PRIORITY_LABEL: Record<number, string> = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };

export default function Issues() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const issues = createMemo(() => getIssuesQuery(), { deferStream: true });
	const projects = createMemo(() => getProjectsForSelectQuery(), { deferStream: true });
	const users = createMemo(() => getUsersQuery(), { deferStream: true });
	const createIssue = useAction(createIssueAction);
	const deleteIssue = useAction(deleteIssueAction);
	const [filter, setFilter] = createSignal<string>("all");
	const [projectFilter, setProjectFilter] = createSignal<string>("");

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
	type IssueRow = Issue & { projectName: string | null; commentCount: number; prCount: number };
	const list = () => (poolSeeded("issue") ? poolRows<IssueRow>("issue") : issues() ?? []);
	const filtered = () => {
		const all = list();
		let rows = all;
		if (filter() === "open") rows = rows.filter((i) => !["done", "canceled"].includes(i.status));
		else if (filter() !== "all") rows = rows.filter((i) => i.status === filter());
		const pf = projectFilter();
		if (pf === "none") rows = rows.filter((i) => !i.projectId);
		else if (pf) rows = rows.filter((i) => i.projectId === pf);
		return rows;
	};

	async function handleStatus(issue: IssueRow, status: string) {
		if (status === issue.status) return;
		await transact({ kind: "issue", rowId: issue.id, patch: { status }, label: "Issue status" });
	}

	async function handlePriority(issue: IssueRow, priority: string) {
		await transact({ kind: "issue", rowId: issue.id, patch: { priority: Number(priority) }, label: "Issue priority" });
	}

	return (
		<Layout user={user()}>
			<Title>Issues — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "24px" }}>
				<div>
					<h1 class="page-title">Issues</h1>
					<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
						Internal tracker — agents and you. Not client-visible.
					</p>
				</div>
				<CreateDialog
					label="New Issue"
					title="New Issue"
					submitLabel="Create Issue"
					successMessage="Issue created."
					onSubmit={(fd) => createIssue(fd) as Promise<{ error?: string } | undefined>}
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
								options={() => (projects() ?? []).map((p) => ({ value: p.id, label: p.name }))}
							/>
						</div>
					</div>
				</CreateDialog>
			</div>

			<div style={{ display: "flex", gap: "6px", "margin-bottom": "16px", "flex-wrap": "wrap" }}>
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

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={issues()} fallback={<p class="muted">Loading…</p>}>
					{(_loaded) => (
						<Show when={filtered().length > 0} fallback={<Card class="empty">No issues here.</Card>}>
							<Table class="table">
								<TableHeader>
									<TableRow>
										<TableHead>Issue</TableHead>
										<TableHead>Project</TableHead>
										<TableHead>Assignee</TableHead>
										<TableHead>Priority</TableHead>
										<TableHead>Status</TableHead>
										<TableHead> </TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									<For each={filtered()}>
										{(issue) => (
											<TableRow>
												<TableCell>
																			<a href={`/admin/issues/${issue.id}`} style={{ "font-weight": "500" }}>
														{issue.title}
																			</a>
													<span class="mono muted" style={{ "font-size": "12px", "margin-left": "8px" }}>
														ISS-{issue.number}
													</span>
													<Show when={issue.commentCount > 0 || issue.prCount > 0}>
														<span class="muted" style={{ "font-size": "12px", "margin-left": "8px" }}>
															{[
																issue.commentCount > 0 ? `${issue.commentCount}💬` : null,
																issue.prCount > 0 ? `${issue.prCount} PR` : null,
															]
																.filter(Boolean)
																.join(" · ")}
														</span>
													</Show>
												</TableCell>
												<TableCell class="muted">{issue.projectName ?? "—"}</TableCell>
												<TableCell class="muted">{issue.assignee ?? "—"}</TableCell>
												<TableCell>
													<SelectField
														aria-label="Priority"
														value={String(issue.priority)}
														options={PRIORITY_OPTIONS}
														onChange={(v) => handlePriority(issue, v)}
														style={{ padding: "4px 8px", "font-size": "12px" }}
													/>
												</TableCell>
												<TableCell>
													<span class={`badge ${statusBadge[issue.status]}`} style={{ "margin-right": "8px", "text-transform": "capitalize" }}>
														{issue.status.replace("_", " ")}
													</span>
													<SelectField
														aria-label="Status"
														value={issue.status}
														options={STATUS_OPTIONS}
														onChange={(v) => handleStatus(issue, v)}
														style={{ padding: "4px 8px", "font-size": "12px" }}
													/>
												</TableCell>
												<TableCell>
													<ConfirmButton
														label="Delete"
														danger
														onConfirm={async () => {
															const fd = new FormData();
															fd.set("id", issue.id);
															return deleteIssue(fd);
														}}
													/>
												</TableCell>
											</TableRow>
										)}
									</For>
								</TableBody>
							</Table>
						</Show>
					)}
				</Show>
			</Loading>
		</Layout>
	);
}
