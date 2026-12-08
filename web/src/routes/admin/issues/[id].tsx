import { Title } from "@solidjs/meta";
import { createMemo, createEffect, createSignal, For, Show, Loading } from "solid-js";
import { useAction, useParams, revalidate } from "@solidjs/router";

import Layout from "~/components/Layout";
import ConfirmButton from "~/components/ConfirmButton";
import { createIssueCommentAction, deleteIssueAction, getIssueQuery, getUsersQuery } from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { Button, Card } from "@basaltac/ui";
import SelectField from "~/components/select-field";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRow } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { ISSUE_STATUSES, type Issue } from "~/db/schema";

type IssueRow = Issue & { projectName: string | null; comments: { author: string; body: string; createdAt: Date }[]; prs: { repo: string; number: number; title: string; state: string; merged: boolean; url: string }[] };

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

export default function IssueDetail() {
	const params = useParams();
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const users = createMemo(() => getUsersQuery(), { deferStream: true });
	const issue = createMemo(() => getIssueQuery(params.id!), { deferStream: true });
	const postComment = useAction(createIssueCommentAction);
	const deleteIssue = useAction(deleteIssueAction);
	const [comment, setComment] = createSignal("");
	const [posting, setPosting] = createSignal(false);

	// sync pool: field edits paint instantly and other clients (agents) see them
	createEffect(
		() => issue(),
		(row) => {
			if (!row) return;
			ingestKind("issue", [row as unknown as PoolRow], {
				refetch: () => void revalidate("admin-issue"),
			});
		},
	);
	const current = () => poolRow<IssueRow>("issue", params.id!) ?? issue();

	async function handleEdit(fd: FormData, label: string) {
		const row = current();
		if (!row) return;
	const patch: Record<string, unknown> = {};
		for (const [k, v] of fd.entries()) {
			if (k in row && k !== "id" && k !== "number") patch[k] = v === "" && k === "assignee" ? null : v;
		}
		if (!Object.keys(patch).length) return;
		await transact({ kind: "issue", rowId: row.id, patch, label });
	}

	// single-field patch helper for the sidebar editors
	function one(key: string, value: unknown): FormData {
		const fd = new FormData();
		fd.set(key, String(value ?? ""));
		return fd;
	}


	async function handlePost(e: SubmitEvent) {
		e.preventDefault();
		const form = e.currentTarget as HTMLFormElement;
		if (!comment().trim() || posting()) return;
		setPosting(true);
		try {
			const fd = new FormData(form);
			fd.set("_referer", `/admin/issues/${params.id}`);
			await postComment(fd);
			setComment("");
		} finally {
			setPosting(false);
		}
	}

	return (
		<Layout user={user()}>
			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={issue()} fallback={<p class="muted">Issue not found.</p>}>
					{(loaded) => (
						<>
							<Title>{loaded().title} — Basalt</Title>
							<a href="/admin/issues" class="muted" style={{ "font-size": "13px", "margin-bottom": "8px", display: "inline-block" }}>
								All Issues
							</a>
							<Show when={current()} fallback={<p class="muted">Loading…</p>}>
								{(i) => (
									<div style={{ display: "flex", gap: "24px", "align-items": "flex-start" }}>
										<div style={{ flex: "1", "min-width": "0" }}>
											<div style={{ display: "flex", "align-items": "center", gap: "10px", "flex-wrap": "wrap" }}>
												<h1 class="page-title" style={{ margin: "0" }}>{i().title}</h1>
												<span class="mono muted" style={{ "font-size": "13px" }}>ISS-{i().number}</span>
												<span class={`badge ${statusBadge[i().status]}`} style={{ "text-transform": "capitalize" }}>
													{i().status.replace("_", " ")}
												</span>
												{i().priority > 0 && (
													<span class="badge badge-paused">{["", "Urgent", "High", "Medium", "Low"][i().priority]}</span>
												)}
											</div>
											<p class="page-subtitle">
												{[
													i().projectName ?? null,
													i().assignee ? `assigned to ${i().assignee}` : "unassigned",
												]
													.filter(Boolean)
													.join(" · ")}
											</p>

											<Show when={i().description}>
												<Card style={{ "margin-bottom": "24px" }}>
													<p style={{ "white-space": "pre-wrap", margin: 0 }}>{i().description}</p>
												</Card>
											</Show>

											{/* Linked PRs (GitHub App webhook matches ISS-<n>) */}
											<Show when={loaded().prs.length > 0}>
												<div class="section-heading">Pull Requests</div>
												<div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px", "margin-bottom": "24px" }}>
													<For each={loaded().prs}>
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

											<div class="section-heading">Comments</div>
											<Show
												when={loaded().comments.length > 0}
												fallback={<p class="muted" style={{ "margin-bottom": "16px" }}>No comments yet.</p>}
											>
												<div style={{ "margin-bottom": "24px" }}>
													<For each={loaded().comments}>
														{(c) => (
															<div style={{ "margin-bottom": "12px", "padding-left": "12px", "border-left": "2px solid rgba(188,156,92,0.3)" }}>
																<div class="muted" style={{ "font-size": "11px" }}>
																	{c.author} · {new Date(c.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
																</div>
																<div style={{ "font-size": "13px", "line-height": "1.5", "white-space": "pre-wrap" }}>{c.body}</div>
															</div>
														)}
													</For>
												</div>
											</Show>
											<form onSubmit={handlePost} style={{ display: "flex", gap: "8px", "margin-bottom": "40px" }}>
												<input type="hidden" name="issue_id" value={params.id} />
												<input
													type="text"
													name="body"
													placeholder="Add a comment…"
													required
													value={comment()}
													onInput={(e) => setComment(e.currentTarget.value)}
													style={{ flex: "1", padding: "8px 14px", "font-size": "13px" }}
												/>
												<Button size="sm" type="submit" disabled={posting()}>Post</Button>
											</form>
										</div>

										<div style={{ width: "260px", "flex-shrink": "0" }}>
											<Card style={{ padding: "16px" }}>
									<div class="form-group">
										<label for="d_status">Status</label>
										<SelectField
											id="d_status"
											value={i().status}
											options={STATUS_OPTIONS}
											onChange={(v) => handleEdit(one("status", v), "Issue status")}
										/>
									</div>
									<div class="form-group">
										<label for="d_priority">Priority</label>
										<SelectField
											id="d_priority"
											value={String(i().priority)}
											options={PRIORITY_OPTIONS}
											onChange={(v) => handleEdit(one("priority", Number(v)), "Issue priority")}
										/>
									</div>
									<div class="form-group">
										<label for="d_assignee">Assignee</label>
										<SelectField
											id="d_assignee"
											aria-label="Assignee"
											value={i().assignee ?? "unassigned"}
											options={() => [
												{ value: "unassigned", label: "Unassigned" },
												...(users() ?? [])
													.filter((u) => u.active || u.name === i().assignee)
													.map((u) => ({ value: u.name, label: u.kind === "agent" ? `${u.name} (agent)` : u.name })),
											]}
											onChange={(v) => handleEdit(one("assignee", v === "unassigned" ? null : v), "Issue assignee")}
										/>
									</div>
									<div class="form-group">
										<label for="d_title">Title</label>
										<input
											type="text"
											id="d_title"
											value={i().title}
											onBlur={(e) => {
											const v = e.currentTarget.value.trim();
											if (v && v !== i().title) handleEdit(one("title", v), "Issue title");
											}}
										/>
									</div>
									<div class="form-group">
										<label for="d_desc">Description</label>
										<textarea
											id="d_desc"
											rows={5}
											value={i().description ?? ""}
											onBlur={(e) => {
											const v = e.currentTarget.value;
											if (v !== (i().description ?? "")) handleEdit(one("description", v), "Issue description");
											}}
										/>
									</div>
											</Card>
											<ConfirmButton
												label="Delete issue"
												danger
												style={{ "margin-top": "12px", width: "100%" }}
												onConfirm={async () => {
													const fd = new FormData();
													fd.set("id", i().id);
													const res = await deleteIssue(fd);
													if (!res?.error) window.location.href = "/admin/issues";
													return res;
												}}
											/>
										</div>
									</div>
								)}
							</Show>
						</>
					)}
				</Show>
			</Loading>
		</Layout>
	);
}
