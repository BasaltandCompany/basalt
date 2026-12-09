import { Title } from "@solidjs/meta";
import { createMemo, For, Show, latest } from "solid-js";

import Layout from "~/components/Layout";
import { getSequenceTemplatesQuery } from "~/lib/admin-queries";
import { getUserQuery } from "~/lib/queries";
import { dayMarkers } from "~/lib/sequence";

/** Read-only catalog of the multi-touch sequence templates. Rows apply these
 *  from /admin/outreach (table Sequence column); applying + advancing lives
 *  there — this page just shows what each cadence does. */
export default function AdminSequences() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const templates = createMemo(() => getSequenceTemplatesQuery(), { deferStream: true });
	return (
		<Layout user={latest(user)}>
			<Title>Sequences — Basalt</Title>
			<h1 class="page-title">Sequence templates</h1>
			<p class="page-subtitle">
				Multi-touch cadences. Apply one to a prospect row on the outreach table — completing a touch advances to the next step and re-stamps its next action. The last step repeats monthly.
			</p>
			<Show when={templates()?.length} fallback={<p class="muted">No templates — seed one with <code>bun scripts/seed-sequence-template.ts</code>.</p>}>
				<div style={{ display: "grid", gap: "16px", "max-width": "760px" }}>
					<For each={templates()}>
						{(t) => (
							<div class="card" style={{ padding: "12px 16px" }}>
								<div style={{ "font-weight": "600" }}>{t.name}</div>
								<Show when={t.description}>
									<p class="muted" style={{ "font-size": "12px", margin: "4px 0" }}>{t.description}</p>
								</Show>
								<table class="table" style={{ "margin-top": "8px" }}>
									<thead>
										<tr><th style={{ width: "48px" }}>Step</th><th style={{ width: "64px" }}>Day</th><th style={{ width: "140px" }}>Channel</th><th>Touch</th></tr>
									</thead>
									<tbody>
										<For each={t.steps}>
											{(s, i) => {
												const markers = dayMarkers(t.steps);
												const when = i() === t.steps.length - 1 ? "monthly" : `D${markers[i()]}`;
												return (
													<tr>
														<td>{i() + 1}</td>
														<td>{when}</td>
														<td>{s.channel}</td>
														<td>{s.subject ?? s.note ?? ""}</td>
													</tr>
												);
											}}
										</For>
									</tbody>
								</table>
							</div>
						)}
					</For>
				</div>
			</Show>
		</Layout>
	);
}
