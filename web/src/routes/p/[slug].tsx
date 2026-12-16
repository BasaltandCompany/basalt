import { Title } from "@solidjs/meta";
import { useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, Match, Switch } from "solid-js";
import { Logo } from "~/brand/logo";
import { getPromptBySlug } from "~/lib/prompts-share";

// Public prompt page /p/<slug> — same shell as /share/[token]: logo header,
// serif title, brand max-width. The body renders in a copyable monospace
// block; opens and copies are client-beaconed (POST /api/p/<slug>/open|copy)
// so client-side navigations count and bots that never run JS don't.
export default function SharedPrompt() {
	const params = useParams();
	const prompt = createMemo(async () => getPromptBySlug(params.slug ?? ""), { deferStream: true });
	// open beacon — createEffect never runs during SSR, so this fires only after
	// client hydration: client-side navigations count, crawler/prefetcher loads don't
	createEffect(
		() => params.slug,
		(slug) => {
			fetch(`/api/p/${slug}/open`, { method: "POST" }).catch(() => {});
		},
	);

	// One Title outside the branches — under streaming SSR a branch title leaves
	// the fallback's tag in <head> first and browsers keep the first title
	// (hydration never re-applies solid-meta's reactive text). Solid 2: effect writes.
	const title = () => (prompt() ? `${prompt()!.title} — Basalt` : "Not found — Basalt");
	createEffect(
		() => title(),
		(t) => {
			document.title = t;
		},
	);

	const [copied, setCopied] = createSignal(false);
	async function copy() {
		const p = prompt();
		if (!p || typeof navigator === "undefined") return;
		await navigator.clipboard.writeText(p.body);
		setCopied(true);
		setTimeout(() => setCopied(false), 1200);
		// fire-and-forget — the copy must never wait on the count
		fetch(`/api/p/${params.slug}/copy`, { method: "POST" }).catch(() => {});
	}

	return (
		<div class="flex min-h-screen flex-col bg-background text-foreground">
			<Title>{title()}</Title>
			<header class="flex items-center border-b border-border px-6 py-5">
				<a href="/" aria-label="Basalt & Company home">
					<Logo variant="word" redDot suffix="& Company" class="text-[20px]" />
				</a>
			</header>
			<main class="mx-auto w-full max-w-[720px] flex-1 px-6 py-16">
				<Switch fallback={null}>
					<Match when={!prompt()}>
						<p class="text-sm text-muted-foreground">This prompt link is invalid or was removed.</p>
					</Match>
					<Match when={prompt()}>
						<h1 class="serif-display font-serif text-3xl leading-tight">{prompt()!.title}</h1>
						<div class="mt-8">
							<div class="mb-2 flex justify-end">
								<button
									type="button"
									onClick={copy}
									class="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted/40"
								>
									{copied() ? "Copied" : "Copy"}
								</button>
							</div>
							<pre class="overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/20 p-4 font-mono text-[13px] leading-relaxed">
								{prompt()!.body}
							</pre>
						</div>
					</Match>
				</Switch>
			</main>
		</div>
	);
}
