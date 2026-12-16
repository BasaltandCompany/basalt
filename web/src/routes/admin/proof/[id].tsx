import { Title } from "@solidjs/meta";
import { revalidate, useAction, useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, Show, latest } from "solid-js";
import { Badge, Button, Card, Separator } from "@basaltac/ui";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getProofQuery, proofWorkflowAction } from "~/lib/proof-queries";
import { PROOF_FIELDS, consentError, proofStage, publicationError } from "~/lib/proof";
import { ingestKind } from "~/lib/sync/sync-client";
import { poolRow } from "~/lib/sync/pool";
import { transact } from "~/lib/sync/transactions";
import type { PoolRow } from "~/lib/sync/merge";
import type { ProjectProof } from "~/db/schema";

const evidenceFields = [
	{ key: "baseline", label: "Before: the baseline", hint: "What was happening? Include units, sample size, and the source of any number.", rows: 3 },
	{ key: "result", label: "After: the observed result", hint: "What changed for the client? Separate measured results from client estimates and your contribution from other changes.", rows: 4 },
	{ key: "period", label: "Measurement period and limitations", hint: "Dates, comparable cohorts, adoption, and anything that could affect the comparison.", rows: 3 },
	{ key: "evidence", label: "Private evidence and source references", hint: "Links to reports, project updates, meeting timestamps, or source documents. These notes never appear on the public page.", rows: 3 },
] as const;

function invitationText(projectName: string) {
	return `Could you share honest feedback on our work together on ${projectName}? What improved, and what should I do better? An optional quote and publication permission are separate, and private feedback is welcome. Sign in to your Basalt portal:`;
}

export default function ProofDetail() {
	const params = useParams();
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getProofQuery(params.id ?? ""), { deferStream: true });
	const workflow = useAction(proofWorkflowAction);
	const [busy, setBusy] = createSignal(false);
	const [message, setMessage] = createSignal("");
	createEffect(() => data(), (row) => { if (row) ingestKind("proof", [row as unknown as PoolRow], { refetch: () => void revalidate(getProofQuery.key) }); });
	const proof = () => { const row = data(); return row ? { ...row, ...(poolRow<ProjectProof>("proof", row.id) ?? {}) } : null; };
	async function save(e: SubmitEvent, label: string) {
		e.preventDefault(); if (busy()) return;
		const p = proof(); if (!p) return;
		const fd = new FormData(e.currentTarget as HTMLFormElement);
		// Only send fields this form actually contains — forms are per-stage now.
		const patch = Object.fromEntries(PROOF_FIELDS.filter((key) => fd.has(key)).map((key) => [key, key === "followUpOn" ? String(fd.get(key) ?? "") || null : String(fd.get(key) ?? "")]));
		setBusy(true); setMessage("");
		try {
			const outcome = await transact({ kind: "proof", rowId: p.id, patch, label });
			setMessage(outcome === "synced" ? "Saved. Changes to claims or evidence withdraw any public page until reviewed and republished." : "Save failed. Check the error and keep this page open.");
			if (outcome === "synced") await revalidate(getProofQuery.key);
		} catch { setMessage("Save failed. Please keep your edits and try again."); }
		finally { setBusy(false); }
	}
	async function run(op: string, verified = false) {
		const p = proof(); if (!p || busy()) return;
		setBusy(true); setMessage("");
		try {
			let result: { error?: string; success?: string } | undefined;
			const patch = op === "request" ? { requestedAt: new Date().toISOString() } : { publishedAt: op === "publish" ? new Date().toISOString() : null };
			await transact({ kind: "proof", rowId: p.id, patch, label: "Proof review", commit: async () => {
				const fd = new FormData(); fd.set("id", p.id); fd.set("op", op); if (verified) fd.set("verified", "yes");
				result = await workflow(fd);
				return Response.json(result, { status: result?.error ? 400 : 200 });
			} });
			setMessage(result?.error ?? result?.success ?? "Request failed. Please try again.");
			await revalidate(getProofQuery.key);
		} catch { setMessage("Request failed. Nothing was emailed. Please try again."); }
		finally { setBusy(false); }
	}
	async function copyInvitation() {
		const p = proof(); if (!p) return;
		try {
			await navigator.clipboard.writeText(`${invitationText(p.projectName)} ${location.origin}/portal/proof/${p.shortId}`);
			setMessage("Invitation copied. Send it to the client when you are ready.");
		} catch { setMessage("Clipboard unavailable. Copy the client review link shown below."); }
	}
	return <Layout user={latest(user)}>
		<Title>Project proof — Basalt</Title>
		<a href="/admin/proof" class="muted">All client proof</a>
		<Show when={proof()} fallback={<p class="muted">Loading, or proof record not found.</p>}>{(p) => {
			const approved = !consentError(p(), p().companyId);
			const steps = [
				{ n: "01", label: "Baseline", done: !!p().baseline.trim() },
				{ n: "02", label: "Result", done: !!p().result.trim() },
				{ n: "03", label: "Feedback", done: !!p().respondedAt },
				{ n: "04", label: "Approval", done: approved },
				{ n: "05", label: "Published", done: !!(p().publishedAt && !publicationError(p(), p().companyId)) },
			];
			return <>
				<h1 class="page-title" style={{ "margin-top": "16px", "margin-bottom": "4px" }}>{p().projectName}</h1>
				<p class="page-subtitle" style={{ "margin-bottom": "16px" }}>{p().companyName} · {proofStage(p(), p().companyId)}{p().followUpOn ? ` · next check ${p().followUpOn}` : ""}</p>
				<div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "align-items": "center", "margin-bottom": "24px" }}>
					<For each={steps}>{(s) => <Badge variant={s.done ? "default" : "outline"}>{s.n} {s.label}{s.done ? " ✓" : ""}</Badge>}</For>
				</div>
				<div role="status" aria-live="polite" style={{ "margin-bottom": "16px" }}>{message()}</div>
				<div class="proof-detail" style={{ display: "grid", "grid-template-columns": "repeat(auto-fit, minmax(min(100%, 380px), 1fr))", gap: "24px" }}>
					<div style={{ display: "flex", "flex-direction": "column", gap: "24px" }}>
						<form onSubmit={(e) => void save(e, "Save evidence")}>
							<Card>
								<h2 class="section-heading" style={{ "margin-top": "0" }}>01 · Capture the evidence</h2>
								<p class="muted" style={{ "margin-top": "0" }}>Record the before and after while you still remember the details. Everything here stays private.</p>
								<Separator style={{ margin: "16px 0" }} />
								<For each={evidenceFields}>{(f) => <div class="form-group">
									<label for={f.key}>{f.label}</label>
									<p class="muted" id={`${f.key}-hint`} style={{ "font-size": "12px", "margin-bottom": "8px", "text-transform": "none", "letter-spacing": "0" }}>{f.hint}</p>
									<textarea id={f.key} name={f.key} value={p()[f.key]} rows={f.rows} maxlength={12000} aria-describedby={`${f.key}-hint`} />
								</div>}</For>
								<div class="form-group"><label for="followUpOn">Next result check or follow-up</label><input id="followUpOn" name="followUpOn" type="date" value={p().followUpOn ?? ""} /></div>
								<Button type="submit" disabled={busy()}>{busy() ? "Working…" : "Save evidence"}</Button>
							</Card>
						</form>
						<form onSubmit={(e) => void save(e, "Save public draft")}>
							<Card>
								<h2 class="section-heading" style={{ "margin-top": "0" }}>02 · Propose the public copy</h2>
								<p class="muted" style={{ "margin-top": "0" }}>Write only what you can support. This text is shown verbatim, not rendered as HTML. For anonymous permission, remove names and identifying details here before requesting approval. Do not put private evidence links in this draft.</p>
								<Separator style={{ margin: "16px 0" }} />
								<div class="form-group">
									<label for="publicDraft">Proposed case study (optional for a testimonial-only review)</label>
									<textarea id="publicDraft" name="publicDraft" value={p().publicDraft} rows={10} maxlength={12000} />
								</div>
								<Button type="submit" disabled={busy()}>{busy() ? "Working…" : "Save public draft"}</Button>
							</Card>
						</form>
					</div>
					<div style={{ display: "flex", "flex-direction": "column", gap: "24px" }}>
						<Card>
							<h2 class="section-heading" style={{ "margin-top": "0" }}>03 · Ask the client for honest feedback</h2>
							<div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap", margin: "12px 0" }}>
								<Show when={p().respondedAt} fallback={<Show when={p().requestedAt} fallback={<Badge variant="outline">Not requested yet</Badge>}><Badge>Requested {new Date(p().requestedAt!).toLocaleDateString()} · awaiting response</Badge></Show>}>
									<Badge>Responded {new Date(p().respondedAt!).toLocaleDateString()}</Badge>
								</Show>
							</div>
							<p>Ask after they have used the work. Feedback can be critical, private, or public. No positive review is required.</p>
							<Separator style={{ margin: "16px 0" }} />
							<p class="muted" style={{ "margin-top": "0", "font-size": "12px" }}>THE INVITATION THEY RECEIVE (copy and send it yourself — nothing is emailed automatically)</p>
							<p style={{ "white-space": "pre-wrap", "font-size": "13px", border: "1px solid var(--border)", padding: "12px", "margin-top": "8px" }}>{invitationText(p().projectName)} <a href={`/portal/proof/${p().shortId}`}>/portal/proof/{p().shortId}</a></p>
							<div style={{ display: "flex", gap: "12px", "flex-wrap": "wrap", "margin-top": "16px" }}>
								<Button type="button" variant="outline" disabled={busy()} onClick={() => void copyInvitation()}>Copy invitation</Button>
								<Button type="button" disabled={busy()} onClick={() => void run("request")}>{p().requestedAt ? "Mark follow-up sent (re-opens review, 7-day reminder)" : "Open client review"}</Button>
							</div>
							<p class="muted" style={{ "margin-top": "12px" }}>Opening review creates a seven-day follow-up, not an email send. The client needs an active portal account — invite the contact from Client Contacts first.</p>
						</Card>
						<Show when={p().respondedAt}><Card>
							<h2 class="section-heading" style={{ "margin-top": "0" }}>Client’s original response</h2>
							<p class="muted">{p().reviewerName} · {new Date(p().respondedAt!).toLocaleDateString()} · {p().publicationScope}</p>
							<h3>Private feedback</h3><p style={{ "white-space": "pre-wrap" }}>{p().feedback}</p>
							<Show when={p().testimonial}><h3>Client-written quote</h3><blockquote style={{ "white-space": "pre-wrap" }}>{p().testimonial}</blockquote></Show>
							<p class="muted">Client text is read-only here. The client can correct it or withdraw permission from the same review page.</p>
						</Card></Show>
						<Card>
							<h2 class="section-heading" style={{ "margin-top": "0" }}>04 · Client approval</h2>
							<Show when={approved} fallback={<p class="muted" style={{ "margin-top": "8px" }}>{consentError(p(), p().companyId)}</p>}>
								<div style={{ display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" }}>
									<Badge>Approved · {p().publicationScope}</Badge>
									<span class="muted">{p().reviewerName} · {new Date(p().approvedAt!).toLocaleDateString()}</span>
								</div>
								<p class="muted" style={{ "margin-top": "12px" }}>The exact approved copy is pinned. Editing claims or evidence withdraws any public page until the client approves again.</p>
							</Show>
						</Card>
						<Card>
							<h2 class="section-heading" style={{ "margin-top": "0" }}>05 · Publish deliberately</h2>
							<Show when={!approved || (p().publicDraft.trim() && [p().baseline, p().result, p().period, p().evidence].some((v) => !v.trim()))} fallback={<p>Verify the claims and check anonymous copy for identifying details before publishing.</p>}>
								<p class="muted" style={{ "margin-top": "8px" }}>{publicationError(p(), p().companyId)}</p>
							</Show>
							<form onSubmit={(e) => { e.preventDefault(); void run("publish", new FormData(e.currentTarget).get("verified") === "yes"); }}>
								<label style={{ display: "block", margin: "16px 0" }}><input type="checkbox" name="verified" value="yes" required /> I checked the claims against the evidence and the copy respects the client’s permission.</label>
								<Button type="submit" disabled={busy() || !!publicationError(p(), p().companyId)}>Publish approved copy</Button>
							</form>
							<Show when={p().publishedAt && !publicationError(p(), p().companyId)}><p style={{ "margin-top": "12px" }}><a href={`/proof/${p().shortId}`} target="_blank" rel="noreferrer">View public proof</a></p><Button type="button" variant="outline" disabled={busy()} onClick={() => void run("unpublish")}>Withdraw public page</Button></Show>
						</Card>
					</div>
				</div>
			</>;
		}}</Show>
	</Layout>;
}
