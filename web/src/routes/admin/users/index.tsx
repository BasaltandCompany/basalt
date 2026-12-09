import { Title } from "@solidjs/meta";
import { createMemo, For, Show, Loading, latest } from "solid-js";
import { useAction } from "@solidjs/router";

import Layout from "~/components/Layout";
import CreateDialog from "~/components/CreateDialog";
import SelectField from "~/components/select-field";
import { revalidate } from "@solidjs/router";
import { createUserAction, getUsersQuery } from "~/lib/admin-queries";
import { transact } from "~/lib/sync/transactions";
import { getUserQuery } from "~/lib/queries";
import { Button, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@basaltac/ui";

// Internal dashboard users — the issue-assignee vocabulary (Collin + agents).
// Names are stable: issues.assignee stores the name string, so a rename
// orphans past assignments (that's why there's no rename here).
export default function Users() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const users = createMemo(() => getUsersQuery(), { deferStream: true });
	const createUser = useAction(createUserAction);

	return (
		<Layout user={latest(user)}>
			<Title>Users — Basalt</Title>
			<div style={{ display: "flex", "justify-content": "space-between", "align-items": "center", "margin-bottom": "24px" }}>
				<div>
					<h1 class="page-title">Users</h1>
					<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
						Who issues get assigned to — you and the agents. Names are permanent.
					</p>
				</div>
				<CreateDialog
					label="Add User"
					title="Add User"
					submitLabel="Add User"
					successMessage="User added."
					onSubmit={(fd) => createUser(fd) as Promise<{ error?: string } | undefined>}
				>
					<div class="form-group">
						<label for="user_name">Name</label>
						<input type="text" id="user_name" name="name" required placeholder="collin" />
					</div>
					<div class="form-group">
						<label for="user_kind">Kind</label>
						<SelectField
							id="user_kind"
							name="kind"
							value="human"
							options={[
								{ value: "human", label: "Human" },
								{ value: "agent", label: "Agent" },
							]}
						/>
					</div>
				</CreateDialog>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show when={users()} fallback={<p class="muted">Loading…</p>}>
					{(list) => (
						<Show when={list().length > 0} fallback={<Card class="empty">No users yet.</Card>}>
							<Table class="table">
								<TableHeader>
									<TableRow>
										<TableHead>Name</TableHead>
										<TableHead>Kind</TableHead>
										<TableHead>Status</TableHead>
										<TableHead> </TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									<For each={list()}>
										{(u) => (
											<TableRow>
												<TableCell style={{ "font-weight": "500" }}>{u.name}</TableCell>
												<TableCell class="muted">{u.kind}</TableCell>
												<TableCell>
													<span class={`badge ${u.active ? "badge-active" : "badge-paused"}`}>
														{u.active ? "active" : "inactive"}
													</span>
												</TableCell>
												<TableCell>
													<Button
														variant="outline"
														size="sm"
																						onClick={() => void (async () => {
																					await transact({ kind: "user", rowId: u.id, patch: { active: !u.active }, label: u.active ? "User deactivated" : "User reactivated" });
																					// page renders query data — refetch once the write acks
																					await revalidate(getUsersQuery.key);
																				})()}
													>
														{u.active ? "Deactivate" : "Reactivate"}
													</Button>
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
