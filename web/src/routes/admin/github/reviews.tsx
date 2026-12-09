import { Title } from "@solidjs/meta";
import { createMemo, latest } from "solid-js";
import { useAction } from "@solidjs/router";
import { For, Show, Loading } from "solid-js";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import { getReviewerReviewsQuery, createFixRequestAction } from "~/lib/admin-queries";
import { Button, Card } from "@basaltac/ui";

/** Basalt Reviewer's output — every automated PR review the service posted,
 *  newest first. Expand a row to read the full review; repo-write findings
 *  can be turned into a one-click fix PR. Written into reviewer_reviews by
 *  the reviewer lanes (now in-process); linked to pull_request rows via
 *  entity_links. */
export default function AdminGithubReviews() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const reviews = createMemo(() => getReviewerReviewsQuery(), { deferStream: true });
	const fix = useAction(createFixRequestAction);

	async function submitFix(reviewId: string) {
		const fd = new FormData();
		fd.set("review_id", reviewId);
		return fix(fd);
	}

	return (
		<Layout user={latest(user)}>
			<Title>PR reviews — Basalt</Title>
			<div style={{ "margin-bottom": "32px" }}>
				<h1 class="page-title">PR reviews</h1>
				<p class="page-subtitle" style={{ "margin-bottom": "0" }}>
					Automated Basalt code + security reviews across all client repos, newest first.
					Audited findings live in <a href="/admin/github/findings">findings</a>;
					install approvals and lane toggles live in <a href="/admin/github/installations">installations</a>;
					per-company views live on each company page.
				</p>
			</div>

			<Loading fallback={<p class="muted">Loading…</p>}>
				<Show
					when={reviews()?.length}
					fallback={
						<p class="muted">
							No reviews yet. Install the Basalt Reviewer GitHub App on a client repo,
							approve the installation, and reviews land here.
						</p>
					}
				>
					<div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
						<For each={reviews()}>
							{(row) => {
								const r = row.review;
								return (
									<Card style={{ padding: "14px 20px", display: "flex", "flex-direction": "column", gap: "8px" }}>
										<div style={{ display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
											<span class="mono" style={{ "font-weight": "600", "font-size": "13px" }}>
												{r.repo}#{r.prNumber}
											</span>
											<span class="badge">{r.lane}</span>
											<span class="badge">{r.status}</span>
											<Show when={row.companyName}>
												<span class="muted" style={{ "font-size": "13px" }}>{row.companyName}</span>
											</Show>
											<span class="muted" style={{ "font-size": "12px" }}>{r.model}</span>
											<Show when={r.securityCount > 0}>
												<span class="badge">🔒 {r.securityCount}</span>
											</Show>
											<Show when={r.qualityCount > 0}>
												<span class="badge">{r.qualityCount} quality</span>
											</Show>
											<Show when={r.testsFailed !== null && r.testsFailed !== undefined && r.testsFailed > 0}>
												<span class="badge">✗ {r.testsFailed} tests</span>
											</Show>
											<span class="muted" style={{ "font-size": "12px", "margin-left": "auto" }}>
												{new Date(r.createdAt).toLocaleString()}
											</span>
										</div>
										<Show when={r.body}>
											<details>
												<summary style={{ cursor: "pointer", "font-size": "13px" }} class="muted">
													Read the review
												</summary>
												<div style={{ "font-size": "13px", "white-space": "pre-wrap", "margin-top": "8px" }}>{r.body}</div>
											</details>
										</Show>
										<Show when={r.status === "posted" && r.body}>
											<div>
												<Button size="sm" onClick={() => submitFix(r.id)}>Open fix PR</Button>
											</div>
										</Show>
									</Card>
								);
							}}
						</For>
					</div>
				</Show>
			</Loading>
		</Layout>
	);
}
