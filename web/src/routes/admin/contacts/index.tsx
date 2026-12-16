import { Title } from "@solidjs/meta";
import { revalidate, useAction } from "@solidjs/router";
import { createEffect, For, Show, Loading, createMemo, createSignal, latest } from "solid-js";
import CreateDialog from "~/components/CreateDialog";
import Layout from "~/components/Layout";
import { createPersonAction, getCompaniesQuery, getPeopleQuery } from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { ingestKind } from "~/lib/sync/sync-client";
import { transact } from "~/lib/sync/transactions";
import { poolRows, poolSeeded } from "~/lib/sync/pool";
import type { PoolRow } from "~/lib/sync/merge";
import { Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";

export default function People() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const people = createMemo(() => getPeopleQuery(), { deferStream: true });
	const companies = createMemo(() => getCompaniesQuery(), { deferStream: true });
	const createPerson = useAction(createPersonAction);

	// Pool-first people list: core person fields (name/email/isActive) render
	// from the pool once seeded; derived joins (extraEmails, companies,
	// prospects) still come from the query. Create is an optimistic tx.
	createEffect(
		() => people(),
		(data) => {
			if (!data) return;
			ingestKind(
				"person",
				data.map(({ extraEmails: _e, companies: _c, prospects: _p, ...row }) => row) as unknown as PoolRow[],
				{ reconcile: true, refetch: () => void revalidate(getPeopleQuery.key) },
			);
		},
	);
	const list = createMemo(() => {
		const src = people() ?? [];
		if (!poolSeeded("person")) return src;
		const byId = new Map(src.map((m) => [m.id, m]));
		return poolRows<(typeof src)[number]>("person").map((row) => ({
			...(byId.get(row.id) ?? {
				id: row.id,
				name: row.name,
				email: row.email,
				isActive: row.isActive,
				extraEmails: [] as string[],
				companies: [] as { id: string; name: string }[],
				prospects: [] as unknown[],
			}),
			...row,
		}));
	});

	return (
		<Layout user={latest(user)}>
			<Title>People — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "32px" }}>
				<div>
					<h1 class="page-title">People</h1>
					<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
						Every person the firm knows — one profile per human, all their addresses and history
					</p>
				</div>
				<CreateDialog
					label="New Person"
					title="Add a person"
					successMessage="Person created."
					onSubmit={async (fd) => {
						const name = String(fd.get("name") || "").trim();
						const email = String(fd.get("email") || "").trim().toLowerCase();
						if (!name || !email) return { error: "Name and email are required." };
						const id = crypto.randomUUID();
						await transact({ kind: "person", rowId: id, op: "create", label: "Create person", row: { id, name, email, isActive: true } });
						return { success: `${name} created.` };
					}}
				>
					<div class="form-group">
						<label for="name">Name</label>
						<input type="text" id="name" name="name" required placeholder="Eric Brownell" />
					</div>
					<div class="form-group">
						<label for="email">Primary email</label>
						<input type="email" id="email" name="email" required placeholder="eric@bcwforms.com" spellcheck={false} />
					</div>
					<div class="form-group">
						<label for="company_id">Company (optional)</label>
						<select id="company_id" name="company_id">
							<option value="">None</option>
							<For each={companies() ?? []}>{(c) => <option value={c.id}>{c.name}</option>}</For>
						</select>
					</div>
					<p class="muted" style={{ "font-size": "12px" }}>
						No portal invite is sent — invite from the company page when they need portal access.
					</p>
				</CreateDialog>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={list()} fallback={<p class="muted">Loading…</p>}>
					{(list) => (
						<Show when={list().length > 0} fallback={<Card class="empty">No people yet. Add one above.</Card>}>
							<Table class="table">
								<TableHeader>
									<TableRow>
										<TableHead>Person</TableHead>
										<TableHead>Primary email</TableHead>
										<TableHead>Extra addresses</TableHead>
										<TableHead>Companies</TableHead>
										<TableHead>Status</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									<For each={list()}>
										{(m) => (
											<TableRow>
												<TableCell>
																						<a href={`/admin/contacts/${m.shortId}`}>{m.name}</a>
												</TableCell>
												<TableCell class="muted">{m.email}</TableCell>
												<TableCell class="muted">
													{m.extraEmails.length > 0 ? `+${m.extraEmails.length}` : "—"}
												</TableCell>
												<TableCell class="muted">
													{m.companies.map((c) => c.name).join(", ") || "—"}
												</TableCell>
												<TableCell>
													<span class={`badge ${m.isActive ? "badge-active" : "badge-paused"}`}>
														{m.isActive ? "active" : "disabled"}
													</span>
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
