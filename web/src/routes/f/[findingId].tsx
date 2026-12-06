import { Title } from "@solidjs/meta";
import { useSearchParams, useParams } from "@solidjs/router";
import { createMemo, Show } from "solid-js";
import { marked } from "marked";
import { getFindingPageQuery } from "~/lib/reviewer/findings-page";

// Public finding result page — /f/:id?t=<hmac>. Evidence-only, no chrome,
// no login: the unguessable link IS the auth. Markdown is escaped before
// parsing (agent + repo-derived text on a public page).
const SEVERITY_COLOR: Record<string, string> = {
	critical: "#d92d20",
	high: "#d92d20",
	medium: "#b54708",
	low: "#175cd3",
};

function md(text: string): string {
	const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	return (marked.parse(escaped, { async: false }) as string) || "";
}

function Section(props: { title: string; body: string }) {
	return (
		<Show when={props.body.trim()}>
			<section style={{ "margin-top": "28px" }}>
				<h2 style={{ "font-size": "15px", "text-transform": "uppercase", "letter-spacing": "0.06em", "margin-bottom": "10px" }}>{props.title}</h2>
				{/* evidence markdown is HTML-escaped before parsing — safe for innerHTML */}
				<div class="md-body" innerHTML={md(props.body)} />
			</section>
		</Show>
	);
}

export default function FindingPage() {
	const params = useParams();
	const [search] = useSearchParams();
	const data = createMemo(() => getFindingPageQuery(params.findingId!, String(search.t ?? "")), { deferStream: true });
	const token = () => String(search.t ?? "");
	const prLink = () => {
		const fr = data()?.finding;
		return fr?.prNumber && fr.repo ? `https://github.com/${fr.repo}/pull/${fr.prNumber}` : null;
	};

	return (
		<main style={{ "max-width": "760px", margin: "0 auto", padding: "48px 20px 96px" }}>
			<Title>Finding — Basalt</Title>
			<Show when={data()} fallback={<p class="muted">Not found.</p>}>
				{(d) => (
					<>
						<p class="muted" style={{ "font-size": "13px", margin: "0 0 6px" }}>
							Basalt security audit · {d().finding.repo}
							<Show when={d().finding.prNumber}> · PR #{d().finding.prNumber}</Show>
						</p>
						<h1 style={{ "margin": "0 0 12px", "font-size": "26px", "line-height": 1.25 }}>{d().finding.title}</h1>
						<div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap", "align-items": "center", "margin-bottom": "8px" }}>
							<span
								style={{
									display: "inline-block",
									padding: "2px 10px",
									"border-radius": "999px",
									"font-size": "12px",
									"font-weight": 600,
									color: "white",
									background: SEVERITY_COLOR[d().finding.severity] ?? "#475467",
								}}
							>
								{d().finding.severity}
							</span>
							<Show when={d().finding.cwe}>
								<span class="muted" style={{ "font-size": "13px" }}>
									{d().finding.cwe}
								</span>
							</Show>
							<span class="muted" style={{ "font-size": "13px" }}>
								· status: {d().finding.status}
								{d().finding.staticOnly ? " · static evidence (PoC not run)" : ""}
							</span>
						</div>
						<Show when={prLink()}>
							{(href) => (
								<p style={{ "margin-bottom": "0" }}>
									<a href={href()}>View the pull request</a>
								</p>
							)}
						</Show>

						<Section title="Source → sink trace" body={d().finding.traceMd} />
						<Section title="Proof of concept" body={d().finding.pocMd} />
						<Section title="Evidence" body={d().finding.evidenceMd} />

						<Show when={d().fixRequest?.prUrl}>
							{(href) => (
								<section style={{ "margin-top": "28px", padding: "16px", border: "1px solid var(--border, #e4e7ec)", "border-radius": "10px" }}>
									<strong>Fix PR opened</strong>
									<p class="muted" style={{ margin: "6px 0 0", "font-size": "14px" }}>
										A fix is ready for review: <a href={href()}>{href()}</a>
									</p>
								</section>
							)}
						</Show>

						<Show when={d().canRequestFix}>
							<section style={{ "margin-top": "28px", padding: "16px", border: "1px solid var(--border, #e4e7ec)", "border-radius": "10px" }}>
								<strong>Want Basalt to fix this?</strong>
								<p class="muted" style={{ margin: "6px 0 12px", "font-size": "14px" }}>
									One click opens a fix branch with a proposed patch. You review and merge — nothing lands without a human.
								</p>
								<form method="post" action={`/api/f/${d().finding.id}/request-fix?t=${token()}`}>
									<button type="submit">Request fix PR</button>
								</form>
							</section>
						</Show>
						<Show when={d().fixCapReached && !d().fixRequest?.prUrl}>
							<p class="muted" style={{ "margin-top": "20px", "font-size": "13px" }}>
								The monthly fix-PR cap for this installation ({d().fixCap}) is reached — ask Basalt to raise it, or fix from the PR review.
							</p>
						</Show>
						<Show when={search.requested === "1"}>
							<p style={{ "margin-top": "20px", "font-weight": 600 }}>Fix requested — the PR link will appear here when it opens.</p>
						</Show>
						<Show when={typeof search.error === "string" && search.error}>
							{(msg) => (
								<p class="muted" style={{ "margin-top": "20px", "font-size": "13px" }}>
									{msg()}
								</p>
							)}
						</Show>
					</>
				)}
			</Show>
		</main>
	);
}
