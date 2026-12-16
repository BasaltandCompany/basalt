import { Title } from "@solidjs/meta";
import { createMemo, For, Show } from "solid-js";
import { Page } from "~/components/site";
import { getPublishedProofsQuery } from "~/lib/proof-queries";

export default function PublishedProofs() {
	const proofs = createMemo(() => getPublishedProofsQuery(), { deferStream: true });
	return <Page title="Case studies | Basalt & Company" description="Client-approved case studies from Basalt engagements.">
		<main class="mx-auto max-w-6xl px-6 pt-20 pb-24">
			<Show when={(proofs() ?? []).length > 0} fallback={
				<a href="/case-study" class="group block max-w-3xl border border-border p-8 transition-colors hover:bg-muted/20">
					<p class="font-sans text-xs uppercase tracking-[0.2em] text-signal">Case study / OmniSOC + REN-ISAC · Indiana University</p>
					<h1 class="mt-6 font-serif text-3xl leading-tight sm:text-4xl">A four-person team. Twice the <em>merged PRs</em>.</h1>
					<p class="mt-4 max-w-xl font-sans text-base leading-relaxed text-muted-foreground">How OmniSOC's security operations center more than doubled merged PRs per week with a safely sandboxed AI agent harness for on-prem systems.</p>
					<span class="mt-6 inline-block border-b border-signal pb-1 font-sans text-sm">Read the case study</span>
				</a>
			}>
				<div class="border-t border-border">
					<For each={proofs()}>{(proof, index) => <a href={`/proof/${proof.shortId}`} class="group grid gap-6 border-b border-border py-10 transition-colors hover:bg-muted/20 md:grid-cols-[1fr_2fr] md:px-6">
							<div><p class="font-sans text-xs uppercase tracking-[0.2em] text-signal">{String(index() + 1).padStart(2, "0")} / Case study</p><p class="mt-3 font-sans text-sm text-muted-foreground">{proof.attribution}{proof.companyName ? ` · ${proof.companyName}` : ""}</p></div>
							<div><Show when={proof.testimonial} fallback={<p class="font-serif text-2xl leading-relaxed">Read the case study.</p>}><blockquote class="font-serif text-2xl leading-relaxed">“{proof.testimonial}”</blockquote></Show><span class="mt-5 inline-block border-b border-signal pb-1 font-sans text-sm">Read the case study</span></div>
					</a>}</For>
				</div>
			</Show>
		</main>
	</Page>;
}
