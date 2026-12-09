import { Title } from "@solidjs/meta";
import { createMemo, latest } from "solid-js";
import { useAction } from "@solidjs/router";
import { For, Show, Loading } from "solid-js";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getReviewerInstallationsQuery, updateReviewerInstallationAction } from "~/lib/admin-queries";
import { Button, Card } from "@basaltac/ui";

/** Reviewer installations — approve, map to a client company, and toggle the
 *  steward + approval-policy lanes. This is the old reviewer service's
 *  Basic-auth /admin, folded into the dashboard. */
export default function AdminGithubInstallations() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getReviewerInstallationsQuery(), { deferStream: true });
	const update = useAction(updateReviewerInstallationAction);

	async function submit(installationId: number, field: string, value?: string) {
		const fd = new FormData();
		fd.set("installation_id", String(installationId));
		fd.set("field", field);
		if (value !== undefined) fd.set("value", value);
		return update(fd);
	}

	return (
		<Layout user={latest(user)}>
			<Title>Reviewer installations — Basalt</Title>
			<div style={{ "margin-bottom": "32px" }}>
				<h1 class="page-title">Reviewer installations</h1>
				<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
					Approve installs, map them to client companies, and toggle the PR Steward
					(auto-fix) and approval-policy lanes. Audited findings land in <a href="/admin/github/findings">findings</a>.
					Installers can also self-approve by
					signing in with a client account at the post-install link.
				</p>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show
					when={data()?.installs.length}
					fallback={
						<p class="muted">
							No installations yet — install the Basalt Reviewer GitHub App on a client
							repo and it appears here.
						</p>
					}
				>
					<div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
						<For each={data()!.installs}>
							{(i) => (
								<Card style={{ padding: "14px 20px", display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
									<span class="mono" style={{ "font-weight": "600", "font-size": "13px" }}>{i.accountLogin || `install ${i.installationId}`}</span>
									<span class="badge">{i.approved ? "approved" : "pending approval"}</span>
									<Show when={!i.enabled}>
										<span class="badge">disabled</span>
									</Show>
									<Show when={i.steward}>
										<span class="badge">steward</span>
									</Show>
									<Show when={i.audits}>
										<span class="badge">weekly deep audits</span>
									</Show>
									<Show when={i.approvalsMode !== "off"}>
										<span class="badge">approvals: {i.approvalsMode}</span>
									</Show>
									<span style={{ display: "flex", gap: "8px", "margin-left": "auto", "align-items": "center", "flex-wrap": "wrap" }}>
										<Show
											when={i.approved}
											fallback={<Button onClick={() => submit(i.installationId, "approve")}>Approve</Button>}
										>
											<Button variant="secondary" onClick={() => submit(i.installationId, "enabled", i.enabled ? "0" : "1")}>
												{i.enabled ? "Disable" : "Enable"}
											</Button>
										</Show>
										<Button variant="secondary" onClick={() => submit(i.installationId, "audits", i.audits ? "0" : "1")}>
											Deep audits {i.audits ? "off" : "weekly"}
										</Button>
										<Button variant="secondary" onClick={() => submit(i.installationId, "steward", i.steward ? "0" : "1")}>
											Steward {i.steward ? "off" : "on"}
										</Button>
										<select
											value={i.approvalsMode}
											onChange={(e) => submit(i.installationId, "approvalsMode", e.currentTarget.value)}
											style={{ "font-size": "13px", padding: "4px 8px" }}
											aria-label={`Approvals mode for ${i.accountLogin}`}
										>
											<option value="off">approvals off</option>
											<option value="observe">approvals observe</option>
											<option value="active">approvals active</option>
										</select>
										<select
											value={i.companyId ?? ""}
											onChange={(e) => submit(i.installationId, "companyId", e.currentTarget.value)}
											style={{ "font-size": "13px", padding: "4px 8px" }}
											aria-label={`Company for ${i.accountLogin}`}
										>
											<option value="">— no company —</option>
											<For each={data()!.companies}>{(c) => <option value={c.id}>{c.name}</option>}</For>
										</select>
									</span>
								</Card>
							)}
						</For>
					</div>
				</Show>
			</Loading>
			<p class="muted" style={{ "margin-top": "32px", "font-size": "13px" }}>
				Reviews land in <a href="/admin/github/reviews">PR reviews</a>; weekly audit
				findings in <a href="/admin/security">Security</a>.
			</p>
		</Layout>
	);
}
