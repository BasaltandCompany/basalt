import { Title } from "@solidjs/meta";
import { useAction, useParams } from "@solidjs/router";
import { createMemo, createSignal, Show, latest } from "solid-js";
import { Button, Card } from "@basaltac/ui";
import PortalLayout from "~/components/PortalLayout";
import { getClientUserQuery } from "~/lib/client-queries";
import { getClientProofQuery, submitProofReviewAction } from "~/lib/proof-queries";
import type { PublicationScope } from "~/lib/proof";

function ReviewForm(props: { review: NonNullable<Awaited<ReturnType<typeof getClientProofQuery>>> }) {
	const submit = useAction(submitProofReviewAction);
	// Freeze what was displayed. A changed server draft must fail stale approval.
	const draft = props.review.publicDraft;
	const [quote, setQuote] = createSignal(props.review.testimonial);
	const [scope, setScope] = createSignal<PublicationScope>(
		props.review.respondedAt ? props.review.publicationScope as PublicationScope : "private",
	);
	const [busy, setBusy] = createSignal(false);
	const [message, setMessage] = createSignal("");
	async function save(e: SubmitEvent) {
		e.preventDefault(); if (busy()) return;
		const fd = new FormData(e.currentTarget as HTMLFormElement);
		fd.set("id", props.review.id); fd.set("draft", draft);
		setBusy(true); setMessage("");
		try {
			const result = await submit(fd);
			setMessage(result?.error ?? result?.success ?? "Could not save. Please try again.");
		} catch { setMessage("Could not save. Your feedback has not been submitted. Keep this page open and try again."); }
		finally { setBusy(false); }
	}
	return <form onSubmit={save}>
		<Card>
			<h2 class="section-heading" style={{ "margin-top": "0" }}>Your honest feedback</h2>
			<p>What changed after our work together? What did not work, or should we improve? This feedback stays private, regardless of the publication choice below.</p>
			<div class="form-group" style={{ "margin-top": "16px" }}><label for="feedback">Private feedback</label><textarea id="feedback" name="feedback" rows={6} value={props.review.feedback} required maxlength={12000} /></div>
			<div class="form-group"><label for="testimonial">Optional public quote, in your own words</label><p class="muted">A quote is optional and does not need to be positive. It is not permission to publish until you choose that below.</p><textarea id="testimonial" name="testimonial" rows={4} value={quote()} onInput={(e) => setQuote(e.currentTarget.value)} maxlength={12000} /></div>
		</Card>
		<Card style={{ "margin-top": "24px" }}>
			<h2 class="section-heading" style={{ "margin-top": "0" }}>The exact proposed public copy</h2>
			<Show when={draft} fallback={<p class="muted">No case study is proposed. If you allow it, only your optional quote will be shared.</p>}><div style={{ "white-space": "pre-wrap", "overflow-wrap": "anywhere", "line-height": "1.7", "border-left": "2px solid var(--color-burnished-gold, #bc9c5c)", "padding-left": "20px" }}>{draft}</div></Show>
			<Show when={quote()}><blockquote style={{ "white-space": "pre-wrap", "margin-top": "24px" }}>{quote()}</blockquote></Show>
			<fieldset style={{ "margin-top": "24px", padding: "16px" }}>
				<legend>May Basalt publish this exact case study and optional quote?</legend>
				<label style={{ display: "block", margin: "8px 0" }}><input type="radio" name="scope" value="private" checked={scope() === "private"} onChange={() => setScope("private")} /> No. Keep my feedback and quote private.</label>
				<label style={{ display: "block", margin: "8px 0" }}><input type="radio" name="scope" value="anonymous" checked={scope() === "anonymous"} onChange={() => setScope("anonymous")} /> Yes, with attribution only as “A Basalt client”.</label>
				<label style={{ display: "block", margin: "8px 0" }}><input type="radio" name="scope" value="named" checked={scope() === "named"} onChange={() => setScope("named")} /> Yes, with attribution as {props.review.reviewerName} · {props.review.companyName}.</label>
			</fieldset>
			<p class="muted" style={{ "margin-top": "12px" }}>Anonymous attribution does not redact the text above. If it contains identifying details you do not approve, keep it private and ask Basalt to revise it. Permission covers Basalt’s public website and use of this exact copy in proposals and marketing. It does not grant permission for logos, photos, or other material.</p>
			<Show when={scope() !== "private"}><label style={{ display: "block", margin: "16px 0" }}><input type="checkbox" name="authorized" value="yes" required /> I reviewed this exact copy, including any figures, and am authorized to approve its publication for my company.</label></Show>
			<p class="muted" style={{ "margin-top": "12px" }}>You can return here and save “keep private” to withdraw the public page. This cannot recall copies already shared elsewhere.</p>
			<Button type="submit" disabled={busy()} style={{ "margin-top": "16px" }}>{busy() ? "Saving…" : scope() === "private" ? "Save private feedback / withdraw permission" : "Save feedback and publication permission"}</Button>
			<p role="status" aria-live="polite" style={{ "margin-top": "12px" }}>{message()}</p>
		</Card>
	</form>;
}

export default function ClientProof() {
	const params = useParams();
	const user = createMemo(() => getClientUserQuery(), { deferStream: true });
	const review = createMemo(() => getClientProofQuery(params.id ?? ""), { deferStream: true });
	return <PortalLayout user={latest(user)}>
		<Title>Your feedback — Basalt</Title>
		<div class="proof-review" style={{ "max-width": "780px", margin: "0 auto" }}>
			<a href="/portal" class="muted">Client portal</a>
			<h1 class="page-title" style={{ "margin-top": "16px" }}>How did the work help?</h1>
			<p class="page-subtitle">An honest response is useful. A public endorsement is entirely optional.</p>
			<Show when={review()} fallback={<p class="muted">Loading, or this review is not available to your account.</p>}>{(r) => <>
				<h2 style={{ "margin-bottom": "24px" }}>{r().projectName}</h2>
				<Show when={r().canRespond} fallback={<p>A member of your company has already responded. Their private feedback cannot be viewed or overwritten here.</p>}>
					<Show when={r().needsApproval && r().respondedAt}><p>The proposed case study changed since your last review. Any earlier permission does not cover the new copy.</p></Show>
					<ReviewForm review={r()} />
				</Show>
			</>}</Show>
		</div>
	</PortalLayout>;
}
