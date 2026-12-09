import { Title } from "@solidjs/meta";
import { createMemo, createDeferred, For, Show, createSignal, latest } from "solid-js";

import PortalLayout from "~/components/PortalLayout";
import {
	getClientDocumentsQuery,
	getClientUserQuery,
	searchDocumentsQuery,
} from "~/lib/client-queries";
import type { DocumentType } from "~/db/schema";
import { Button, Card } from "@basaltac/ui";

const typeLabel: Record<DocumentType, string> = {
	link: "Link",
	file: "File",
	transcript: "Transcript",
};

export default function PortalDocuments() {
	const user = createMemo(() => getClientUserQuery(), { deferStream: true });
	const docs = createMemo(() => getClientDocumentsQuery(), {
		deferStream: true,
	});

	const [searchQuery, setSearchQuery] = createSignal("");
	// Debounce before the query flight: per-keystroke flights supersede each
	// other mid-air and the sentinel throw halts the whole reactive tree.
	const [debouncedQuery, setDebouncedQuery] = createSignal("");
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	const updateSearchQuery = (v: string) => {
		setSearchQuery(v);
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => setDebouncedQuery(v), 300);
	};
	const searchResults = createDeferred(() => {
		const q = debouncedQuery();
		if (q.trim().length < 2) return null;
		return searchDocumentsQuery(q);
	});

	const showSearch = () =>
		searchQuery().trim().length >= 2 && searchResults() !== null;

	return (
		<PortalLayout user={latest(user)}>
			<Title>Documents — Basalt Client Portal</Title>
			<h1 class="page-title">Documents</h1>
			<p class="page-subtitle">Shared files, links, and meeting transcripts</p>

			{/* Search bar */}
			<div style={{ "margin-top": "24px", "margin-bottom": "24px", position: "relative" }}>
				<input
					type="text"
					placeholder="Search documents and transcripts…"
					value={searchQuery()}
					onInput={(e) => updateSearchQuery(e.currentTarget.value)}
					style={{
						width: "100%",
						padding: "12px 16px",
						background: "var(--card)",
						border: "1px solid rgba(0,0,0,0.12)",
						"border-radius": "0px",
						color: "var(--foreground)",
						"font-size": "14px",
						outline: "none",
					}}
				/>
				<Show when={searchResults()?.length === 0 && showSearch()}>
					<div class="muted" style={{ "font-size": "13px", "margin-top": "8px", "padding-left": "4px" }}>
						No matches found. Try different keywords.
					</div>
				</Show>
			</div>

			{/* Search results OR document list */}
			<Show
				when={!showSearch()}
				fallback={
					<div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
						<div class="muted" style={{ "font-size": "13px", "margin-bottom": "4px" }}>
							{searchResults()?.length} result{searchResults()?.length === 1 ? "" : "s"} for "{searchQuery()}"
						</div>
						<For each={searchResults() ?? []}>
							{(hit) => (
								<Card style={{ display: "flex", "align-items": "flex-start", gap: "16px", padding: "20px" }}>
									<div style={{ flex: "1" }}>
										<div style={{ "font-size": "15px", "font-weight": "500" }}>
											{hit.title}
										</div>
										<Show when={hit.content_snippet}>
											<div style={{ "font-size": "13px", "margin-top": "6px", opacity: "0.7", "line-height": "1.5" }}>
												{hit.content_snippet}
											</div>
										</Show>
										<Show when={hit.description && !hit.content_snippet}>
											<div class="muted" style={{ "font-size": "13px", "margin-top": "2px" }}>
												{hit.description}
											</div>
										</Show>
										<div class="muted" style={{ "font-size": "12px", "margin-top": "4px" }}>
											{typeLabel[hit.type]}
										</div>
									</div>
									<div>
										<Show
											when={hit.type === "link" && hit.url}
											fallback={
												<Show when={hit.url}>
													<Button as="a" variant="outline" size="sm" href={`/api/download?path=${encodeURIComponent(hit.url!)}`}  download="">
														Download
													</Button>
												</Show>
											}
										>
											<Button as="a" variant="outline" size="sm" href={hit.url!} target="_blank" rel="noopener noreferrer">
												Open
											</Button>
										</Show>
									</div>
								</Card>
							)}
						</For>
					</div>
				}
			>
				<Show when={docs()} fallback={<p class="muted">Loading…</p>}>
					{(list) => (
						<Show
							when={list().length > 0}
							fallback={<Card class="empty">No documents shared yet.</Card>}
						>
							<div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
								<For each={list()}>
									{(doc) => (
										<Card style={{ display: "flex", "align-items": "center", gap: "16px", padding: "20px" }}>
											<div style={{ flex: "1" }}>
												<div style={{ "font-size": "15px", "font-weight": "500" }}>
													{doc.title}
												</div>
												<Show when={doc.description}>
													<div class="muted" style={{ "font-size": "13px", "margin-top": "2px" }}>
														{doc.description}
													</div>
												</Show>
												<div class="muted" style={{ "font-size": "12px", "margin-top": "4px" }}>
													{typeLabel[doc.type]}
													<Show when={doc.fileName}> · {doc.fileName}</Show>
													<Show when={doc.fileSize}>
														{" "}= {(doc.fileSize! / 1024).toFixed(0)}KB
													</Show>
													{" · "}{new Date(doc.createdAt).toLocaleDateString()}
												</div>
											</div>
											<div>
												<Show
													when={doc.type === "link" && doc.url}
													fallback={
														<Show when={doc.url}>
															<Button as="a" variant="outline" size="sm" href={`/api/download?path=${encodeURIComponent(doc.url!)}`}
																
																download="">
																Download
															</Button>
														</Show>
													}
												>
													<Button as="a" variant="outline" size="sm" href={doc.url!}
														target="_blank"
														rel="noopener noreferrer">
														Open
													</Button>
												</Show>
											<Show when={doc.audioPath}>
												<Button as="a" variant="outline" size="sm" href={`/api/download?path=${encodeURIComponent(doc.audioPath!)}`}
													
													download="">
													Audio
												</Button>
											</Show>
											</div>
										</Card>
									)}
								</For>
							</div>
						</Show>
					)}
				</Show>
			</Show>
		</PortalLayout>
	);
}
