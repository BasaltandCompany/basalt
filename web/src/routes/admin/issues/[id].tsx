import { Title } from "@solidjs/meta";
import { createMemo, createEffect, createSignal, For, Show, Loading, latest } from "solid-js";
import { useAction, useParams, revalidate } from "@solidjs/router";

import Layout from "~/components/Layout";
import ConfirmButton from "~/components/ConfirmButton";
import { createIssueCommentAction, createIssueAction, deleteIssueAction, getIssueQuery, getProjectsForSelectQuery, getSubIssueCandidatesQuery, getUsersQuery } from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { Button, Card } from "@basaltac/ui";
import SelectField from "~/components/select-field";
import { Avatar, PriorityIcon, PRIORITY_LABEL, StatusDot, STATUS_LABEL } from "~/components/issue-visuals";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRow } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { ISSUE_STATUSES, type Issue } from "~/db/schema";

type IssueRow = Issue & {
	projectName: string | null;
	parentNumber: number | null;
	parentTitle: string | null;
	parent: { id: string; number: number; title: string | null; shortId: string } | null;
	children: { id: string; number: number; title: string; status: string; priority: number; shortId: string }[];
	comments: { author: string; body: string; createdAt: Date }[];
	prs: { repo: string; number: number; title: string; state: string; merged: boolean; url: string }[];
	events: { actor: string | null; type: string; fromValue: string | null; toValue: string | null; createdAt: Date }[];
};


// "2h ago" / "3d ago" / "Nov 27"
function timeAgo(v: Date | string): string {
	const s = Math.max(0, (Date.now() - new Date(v).getTime()) / 1000);
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
	if (s < 604800) return `${Math.floor(s / 86400)}d ago`;
	return new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function eventText(e: { type: string; actor: string | null; fromValue: string | null; toValue: string | null }): string {
	const who = e.actor ? `${e.actor} ` : "";
	switch (e.type) {
		case "created":
			return `${who}created this issue`;
		case "status": {
			const to = STATUS_LABEL[e.toValue ?? ""] ?? e.toValue;
			return e.fromValue
				? `${who}moved from ${STATUS_LABEL[e.fromValue] ?? e.fromValue} to ${to}`
				: `${who}set status to ${to}`;
		}
		case "priority": {
			const label = (v: string | null) => PRIORITY_LABEL[Number(v)] ?? v ?? "none";
			return e.fromValue && Number(e.fromValue) !== 0
				? `${who}changed priority from ${label(e.fromValue)} to ${label(e.toValue)}`
				: `${who}set priority to ${label(e.toValue)}`;
		}
		case "assignee": {
			if (e.toValue == null) return `${who}unassigned this issue`;
			return e.fromValue ? `${who}moved from ${e.fromValue} to ${e.toValue}` : `${who}assigned to ${e.toValue}`;
		}
		case "linked_pr":
			return `${who}linked PR ${e.toValue ?? ""}`;
		default:
			return `${who}${e.type}`;
	}
}
const STATUS_OPTIONS = ISSUE_STATUSES.map((s) => ({ value: s, label: s.replace("_", " ") }));

const PRIORITY_OPTIONS = [
	{ value: "0", label: "No priority" },
	{ value: "1", label: "Urgent" },
	{ value: "2", label: "High" },
	{ value: "3", label: "Medium" },
	{ value: "4", label: "Low" },
];

export default function IssueDetail() {
	const params = useParams();
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const users = createMemo(() => getUsersQuery(), { deferStream: true });
	const projects = createMemo(() => getProjectsForSelectQuery(), { deferStream: true });
	const issue = createMemo(() => getIssueQuery(params.id!), { deferStream: true });
	const postComment = useAction(createIssueCommentAction);
	const deleteIssue = useAction(deleteIssueAction);
	const createIssue = useAction(createIssueAction);
	const [comment, setComment] = createSignal("");
	const [posting, setPosting] = createSignal(false);
	// inline edit modes for the title/description on the left (Linear-style)
	const [editingTitle, setEditingTitle] = createSignal(false);
	const [editingDesc, setEditingDesc] = createSignal(false);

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
	// pool is keyed by uuid — a short-id URL misses, so retry with the fetched issue's uuid
	const current = () => poolRow<IssueRow>("issue", params.id!) ?? poolRow<IssueRow>("issue", issue()?.id ?? "") ?? issue();
	// activity feed: events + comments interleaved, newest first (Linear-style),
	// flattened to one render shape
	const activity = createMemo(() => {
		const loaded = issue();
		if (!loaded) return [];
		const items: { at: Date; kind: "event" | "comment"; text: string; author?: string }[] = [
			...loaded.events.map((e) => ({ at: e.createdAt, kind: "event" as const, text: eventText(e) })),
			...loaded.comments.map((c) => ({ at: c.createdAt, kind: "comment" as const, text: c.body, author: c.author })),
		];
		return items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
	});

	async function handleEdit(fd: FormData, label: string) {
		const row = current();
		if (!row) return;
	const patch: Record<string, unknown> = {};
		for (const [k, v] of fd.entries()) {
			if (k in row && k !== "id" && k !== "number") {
				// FormData stringifies everything — the tx validator wants real
				// numbers for numeric columns (priority would fail as "2")
				patch[k] = k === "priority" ? Number(v) : v === "" && (k === "assignee" || k === "projectId") ? null : v;
			}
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

	// ── Sub-issues (ISS-187) ──────────────────────────────────────────
	const candidates = createMemo(() => getSubIssueCandidatesQuery(params.id!), { deferStream: true });
	const [childTitle, setChildTitle] = createSignal("");
	// drives SelectField's reset — "" re-renders the placeholder after an attach
	const [attachValue, setAttachValue] = createSignal("");

	async function afterChildChange() {
		await revalidate(getIssueQuery.key);
		await revalidate(getSubIssueCandidatesQuery.key);
	}

	// attach/detach ride the tx API (whitelisted parentIssueId); the child row
	// isn't in this page's pool, so revalidate both queries after
	async function attachChild(childId: string) {
		if (!childId || !params.id) return;
		await transact({ kind: "issue", rowId: childId, patch: { parentIssueId: params.id }, label: "Attach sub-issue" });
		await afterChildChange();
	}

	async function detachChild(childId: string) {
		await transact({ kind: "issue", rowId: childId, patch: { parentIssueId: null }, label: "Detach sub-issue" });
		await afterChildChange();
	}

	async function deleteChild(childId: string) {
		const fd = new FormData();
		fd.set("id", childId);
		const res = await deleteIssue(fd);
		if (!res?.error) await afterChildChange();
		return res;
	}

	async function createChild(e: SubmitEvent) {
		e.preventDefault();
		const title = childTitle().trim();
		if (!title || !params.id) return;
		const fd = new FormData();
		fd.set("title", title);
		fd.set("parent_issue_id", params.id);
		const res = await createIssue(fd);
		if (!res?.error) {
			setChildTitle("");
			await afterChildChange();
		}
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

	// latest(): back-navigation must not suspend on the stale user refetch.
	return (
		<Layout user={latest(user)}>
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
												<Show
													when={editingTitle()}
													fallback={(
														<h1 class="page-title" style={{ margin: "0", cursor: "text" }} title="Click to edit" onClick={() => setEditingTitle(true)}>
															{i().title}
														</h1>
													)}
												>
													<input
														type="text"
														autofocus
														value={i().title}
														onBlur={(e) => {
															const v = e.currentTarget.value.trim();
															if (v && v !== i().title) handleEdit(one("title", v), "Issue title");
															setEditingTitle(false);
														}}
														onKeyDown={(e) => {
															if (e.key === "Enter") e.currentTarget.blur();
															if (e.key === "Escape") setEditingTitle(false);
														}}
														style={{ "font-size": "28px", "font-weight": "700", "line-height": "1.2", flex: "1", "min-width": "200px", background: "transparent", border: "1px solid var(--border)", "border-radius": "8px", padding: "4px 10px", color: "var(--foreground)" }}
													/>
</Show>
										</div>
										<div class="page-subtitle" style={{ display: "flex", "align-items": "center", gap: "10px", "flex-wrap": "wrap" }}>
												<span class="mono muted" style={{ "font-size": "13px" }}>ISS-{i().number}</span>
												<Show when={i().parentIssueId && loaded().parent}>
													<a
														href={`/admin/issues/${loaded().parent?.shortId}`}
														class="badge badge-paused"
														title={loaded().parentTitle ?? ""}
														style={{ "font-size": "12px", "text-transform": "none" }}
													>
														↳ sub-issue of ISS-{loaded().parentNumber}
													</a>
												</Show>
											<span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }} title="Click to change status">
												<StatusDot status={() => i().status} />
												<SelectField
													aria-label="Status"
													class="chip-trigger"
													value={i().status}
													options={STATUS_OPTIONS}
													onChange={(v) => handleEdit(one("status", v), "Issue status")}
												/>
											</span>
											<span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }} title="Click to change priority">
												<PriorityIcon priority={() => i().priority} />
												<SelectField
													aria-label="Priority"
													class="chip-trigger"
													value={String(i().priority)}
													options={PRIORITY_OPTIONS}
													onChange={(v) => handleEdit(one("priority", Number(v)), "Issue priority")}
												/>
											</span>
											<span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }} title="Click to change project">
												<SelectField
													aria-label="Project"
													class="chip-trigger"
													value={i().projectId ?? "none"}
													options={() => [{ value: "none", label: "No project" }, ...(projects() ?? []).map((p) => ({ value: p.id, label: p.name }))]}
													onChange={(v) => handleEdit(one("projectId", v === "none" ? null : v), "Issue project")}
												/>
											</span>
											<span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }} title="Click to change assignee">
												<Avatar name={() => i().assignee} />
												<SelectField
													aria-label="Assignee"
													class="chip-trigger"
													value={i().assignee ?? "unassigned"}
													options={() => [
														{ value: "unassigned", label: "Unassigned" },
														...(users() ?? [])
															.filter((u) => u.active || u.name === i().assignee)
															.map((u) => ({ value: u.name, label: u.kind === "agent" ? `${u.name} (agent)` : u.name })),
													]}
													onChange={(v) => handleEdit(one("assignee", v === "unassigned" ? null : v), "Issue assignee")}
												/>
											</span>
										</div>

											<Show
												when={editingDesc()}
												fallback={(
													<Card style={{ "margin-bottom": "24px", cursor: "text" }} title="Click to edit" onClick={() => setEditingDesc(true)}>
														<Show when={i().description} fallback={<p class="muted" style={{ margin: 0 }}>Add a description…</p>}>
															<p style={{ "white-space": "pre-wrap", margin: 0 }}>{i().description}</p>
															</Show>
														</Card>
												)}
											>
												<textarea
													autofocus
													rows={6}
													value={i().description ?? ""}
													onBlur={(e) => {
														const v = e.currentTarget.value;
														if (v !== (i().description ?? "")) handleEdit(one("description", v), "Issue description");
														setEditingDesc(false);
													}}
													onKeyDown={(e) => {
														if (e.key === "Escape") setEditingDesc(false);
													}}
													style={{ width: "100%", "margin-bottom": "24px", background: "transparent", border: "1px solid var(--border)", "border-radius": "8px", padding: "10px 14px", "font-size": "14px", color: "var(--foreground)", resize: "vertical" }}
												/>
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

												{/* Sub-issues (ISS-187) — rollup is display-only; the parent never auto-closes */}
												<div class="section-heading">
													Sub-issues
													<Show when={loaded().children.length > 0}>
														{" "}({loaded().children.filter((c) => c.status === "done" || c.status === "canceled").length}/{loaded().children.length} done)
													</Show>
												</div>
												<Show when={loaded().children.length > 0}>
													<div style={{ "margin-bottom": "12px" }}>
														<For each={loaded().children}>
															{(child) => (
																<div style={{ display: "flex", "align-items": "center", gap: "8px", "margin-bottom": "4px", "font-size": "13px" }}>
																	<StatusDot status={() => child.status} />
																	<a href={`/admin/issues/${child.shortId}`} class="mono muted" style={{ "font-size": "12px", flex: "none" }}>ISS-{child.number}</a>
																	<a href={`/admin/issues/${child.shortId}`} style={{ flex: "1", "min-width": "0", overflow: "hidden", "text-overflow": "ellipsis", "white-space": "nowrap" }}>{child.title}</a>
																	<PriorityIcon priority={() => child.priority} />
																	<button
																		type="button"
																		class="muted"
																		title="Detach — becomes a standalone issue"
																		style={{ background: "transparent", border: "none", cursor: "pointer", "font-size": "12px", padding: "0 4px" }}
																		onClick={() => void detachChild(child.id)}
																	>
																		Detach
																	</button>
																	<ConfirmButton
																		label="Delete"
																		danger
																		style={{ "font-size": "12px", padding: "2px 8px" }}
																		onConfirm={() => deleteChild(child.id)}
																	/>
																</div>
															)}
														</For>
													</div>
												</Show>
												<div style={{ display: "flex", gap: "6px", "align-items": "center", "margin-bottom": "24px", "flex-wrap": "wrap" }}>
													<form style={{ display: "flex", gap: "6px", flex: "1", "min-width": "220px" }} onSubmit={createChild}>
														<input
															type="text"
															placeholder="New sub-issue title…"
															value={childTitle()}
															onInput={(e) => setChildTitle(e.currentTarget.value)}
															style={{ flex: "1", padding: "6px 10px", "font-size": "13px", background: "transparent", border: "1px solid var(--border)", "border-radius": "8px", color: "var(--foreground)" }}
														/>
														<Button size="sm" type="submit" disabled={!childTitle().trim()}>Add</Button>
													</form>
													<SelectField
														aria-label="Attach existing issue as sub-issue"
														class="chip-trigger"
														value={attachValue()}
														options={() => [
															{ value: "", label: "Attach existing…" },
															...(candidates() ?? []).map((c) => ({ value: c.id, label: `ISS-${c.number} — ${c.title.slice(0, 60)}` })),
														]}
														onChange={async (v) => {
															setAttachValue("");
															if (v) await attachChild(v);
														}}
													/>
												</div>

												<div class="section-heading">Activity</div>
											<Show
												when={activity().length > 0}
												fallback={<p class="muted" style={{ "margin-bottom": "16px" }}>No activity yet.</p>}
											>
												<div style={{ "margin-bottom": "24px" }}>
													<For each={activity()}>
										{(item) => (
											<Show
												when={item.kind === "comment"}
												fallback={(
													<div style={{ "margin-bottom": "12px", "font-size": "13px", color: "var(--muted-foreground)" }}>
														{item.text}
														<span class="muted"> · {timeAgo(item.at)}</span>
													</div>
												)}
											>
												<div style={{ "margin-bottom": "12px", "padding-left": "12px", "border-left": "2px solid rgba(188,156,92,0.3)" }}>
													<div class="muted" style={{ "font-size": "11px" }}>
														{item.author} · {timeAgo(item.at)}
													</div>
													<div style={{ "font-size": "13px", "line-height": "1.5", "white-space": "pre-wrap" }}>{item.text}</div>
												</div>
											</Show>
										)}
													</For>
												</div>
											</Show>
											<form onSubmit={handlePost} style={{ display: "flex", gap: "8px", "margin-bottom": "40px" }}>
												<input type="hidden" name="issue_id" value={params.id} />
												<input
													type="text"
													name="body"
													placeholder="Leave a comment…"
													required
													value={comment()}
													onInput={(e) => setComment(e.currentTarget.value)}
													style={{ flex: "1", padding: "8px 14px", "font-size": "13px" }}
												/>
												<Button size="sm" type="submit" disabled={posting()}>Post</Button>
											</form>
<ConfirmButton
										label="Delete issue"
										danger
										style={{ "margin-bottom": "40px" }}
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
