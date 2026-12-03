import { Title } from "@solidjs/meta";
import { useParams } from "@solidjs/router";
import { createMemo, Show } from "solid-js";
import { Page } from "~/components/site";
import { getPublicProofQuery } from "~/lib/proof-queries";

export default function PublicProof() {
	const params = useParams();
	const proof = createMemo(() => getPublicProofQuery(params.id ?? ""), { deferStream: true });
	return <Page title="Client results | Basalt & Company" description="Client-approved results from a Basalt engagement.">
		<article class="mx-auto max-w-3xl px-6 py-20 md:py-28">
			<p class="font-sans text-xs uppercase tracking-[0.2em] text-signal">Client-approved proof</p>
			<h1 class="mt-4 font-serif text-4xl leading-tight md:text-5xl">Work, in the client’s words.</h1>
			<Show when={proof()} fallback={<p class="mt-8 text-muted-foreground">This proof is not available for public viewing.</p>}>{(p) => <>
				<Show when={p().body}><div class="mt-10 whitespace-pre-wrap break-words text-lg leading-relaxed">{p().body}</div></Show>
				<Show when={p().testimonial}><blockquote class="mt-10 border-l border-signal pl-6 font-serif text-2xl leading-relaxed whitespace-pre-wrap break-words">{p().testimonial}</blockquote></Show>
				<p class="mt-6 text-sm text-muted-foreground">{p().attribution}{p().companyName ? ` · ${p().companyName}` : ""}</p>
			</>}</Show>
			<a href="/contact" class="mt-12 inline-block border-b border-signal pb-1">Talk about your workflow</a>
		</article>
	</Page>;
}
