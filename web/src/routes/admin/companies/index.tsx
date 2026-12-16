import { Title } from "@solidjs/meta";
import { revalidate, useAction } from "@solidjs/router";
import { createEffect, For, Show, Loading, createMemo, createSignal, latest } from "solid-js";
import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import {
	createCompanyAction,
	getCompaniesQuery,
	getMembersQuery,
	resendInviteAction,
	toggleMemberActiveAction,
	linkMemberAction,
	getSignedInEmailsQuery,
} from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { Button, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";

export default function Companies() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const companies = createMemo(() => getCompaniesQuery(), {
		deferStream: true,
	});
	// Pool-first company list; members/invites stay actions (email workflows).
	createEffect(
		() => companies(),
		(data) => {
			if (!data) return;
			ingestKind("company", data as unknown as PoolRow[], {
				reconcile: true,
				refetch: () => void revalidate(getCompaniesQuery.key),
			});
		},
	);
	const list = createMemo(() =>
		poolSeeded("company")
			? poolRows<{ id: string; name: string; createdAt: string | Date; shortId: string }>("company").slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
			: companies(),
	);
	const members = createMemo(() => getMembersQuery(), { deferStream: true });
	const signedInEmails = createMemo(() => getSignedInEmailsQuery(), {
		deferStream: true,
	});
	// Resend only while the invite is pending (member never signed in).
	const invitePending = (email: string) =>
		!(signedInEmails() ?? []).includes(email);
	const resendInvite = useAction(resendInviteAction);
	const toggleActive = useAction(toggleMemberActiveAction);
	const linkMember = useAction(linkMemberAction);

	const [error, setError] = createSignal("");
	const [success, setSuccess] = createSignal("");
	const [resendingId, setResendingId] = createSignal<string | null>(null);

	async function handleResend(id: string) {
		setError("");
		setSuccess("");
		setResendingId(id);
		try {
			const fd = new FormData();
			fd.set("id", id);
			const result = await resendInvite(fd);
			if (result?.error) {
				setError(result.error);
			} else if (result?.success) {
				setSuccess(result.success);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to resend invite.");
		} finally {
			setResendingId(null);
		}
	}

	return (
		<Layout user={latest(user)}>
			<Title>Companies — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "32px" }}>
				<div>
					<h1 class="page-title">Companies</h1>
					<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
						Client organizations + portal access
					</p>
				</div>
				<CreateDialog
					label="New Company"
					title="Create Company"
					successMessage="Company created."
					onSubmit={async (fd) => {
						const name = String(fd.get("name") || "").trim();
						if (!name) return { error: "Company name is required." };
						const id = crypto.randomUUID();
						await transact({ kind: "company", rowId: id, op: "create", label: "Create company", row: { id, name } });
						return { success: `Company "${name}" created.` };
					}}
				>
					<div class="form-group">
						<label for="name">Company Name</label>
						<input type="text" id="name" name="name" required placeholder="Indiana University" />
					</div>
				</CreateDialog>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={list()} fallback={<p class="muted">Loading…</p>}>
					{(list) => (
						<Show when={list().length > 0} fallback={
							<Card class="empty">No companies yet. Create one above.</Card>
						}>
							<Table class="table">
								<TableHeader>
									<TableRow>
										<TableHead>Company</TableHead>
										<TableHead>Members</TableHead>
										<TableHead>Created</TableHead>
										<TableHead>Actions</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									<For each={list()}>
										{(c) => (
											<TableRow>
												<TableCell>
													<a href={`/admin/companies/${c.shortId}`}>{c.name}</a>
												</TableCell>
												<TableCell class="muted">
													{(members() ?? []).filter((m) =>
														// ponytail: member-company link shown on detail page; here just count
														false,
													).length}
												</TableCell>
												<TableCell class="muted">{new Date(c.createdAt).toLocaleDateString()}</TableCell>
												<TableCell>
													<Button as="a" variant="outline" size="sm" href={`/admin/companies/${c.shortId}`}>Manage</Button>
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

			{/* ── Members section ─────────────────────────────────── */}
			<div style={{ "margin-top": "48px" }}>
				<div class="section-heading">Portal Members</div>
				<Show when={error()}>
					<p class="login-error" style={{ "margin-top": "8px" }}>{error()}</p>
				</Show>
				<Show when={success()}>
					<p style={{ color: "#16a34a", "font-size": "13px", "margin-top": "8px" }}>{success()}</p>
				</Show>
				<Loading fallback={<p class="muted">Loading…</p>}>
					<Show when={members()} fallback={<p class="muted">Loading…</p>}>
						{(list) => (
							<Show when={list().length > 0} fallback={
								<Card class="empty">No members yet. Add them from a company detail page.</Card>
							}>
								<Table class="table">
									<TableHeader>
										<TableRow>
											<TableHead>Name</TableHead>
											<TableHead>Email</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Actions</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										<For each={list()}>
											{(m) => (
												<TableRow>
													<TableCell>{m.name}</TableCell>
													<TableCell class="muted">{m.email}</TableCell>
													<TableCell>
														<span class={`badge ${m.isActive ? "badge-active" : "badge-paused"}`}>
															{m.isActive ? "active" : "disabled"}
														</span>
													</TableCell>
													<TableCell>
														<div style={{ display: "flex", gap: "8px" }}>
															<Show when={invitePending(m.email)}>
																<Button variant="outline" size="sm" onClick={() => handleResend(m.id)} disabled={resendingId() === m.id}>{resendingId() === m.id ? "Sending…" : "Resend Invite"}</Button>
															</Show>
															<form method="post" action="/admin/companies/toggle-member">
																<input type="hidden" name="id" value={m.id} />
																<input type="hidden" name="is_active" value={String(m.isActive)} />
																<Button variant="outline" size="sm" type="submit">{m.isActive ? "Disable" : "Enable"}</Button>
															</form>
														</div>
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
			</div>

		</Layout>
	);
}
