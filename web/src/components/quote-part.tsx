// Quote "parts" = quote line items. Shared by the dashboard and project-page
// Log Time forms: the part selector (grouped per quote) and the per-part burn
// summary (logged vs quoted hours).
import { For } from "solid-js";

export type QuotePart = {
	id: string;
	quoteId: string;
	quoteTitle: string;
	name: string;
	quotedHours: number;
};

export type PartGroup = { quoteId: string; title: string; parts: QuotePart[] };

/** Group parts by their quote, preserving the query's quote order. */
export function groupQuoteParts(parts: QuotePart[]): PartGroup[] {
	const groups: PartGroup[] = [];
	for (const part of parts) {
		const g = groups.find((x) => x.quoteId === part.quoteId);
		if (g) g.parts.push(part);
		else groups.push({ quoteId: part.quoteId, title: part.quoteTitle, parts: [part] });
	}
	return groups;
}

/** Hours attributed to one quote part across a list of time entries. */
export function loggedPartHours(
	entries: { quoteItemId: string | null; hours: number }[] | null | undefined,
	quoteItemId: string,
): number {
	return (entries ?? []).filter((e) => e.quoteItemId === quoteItemId).reduce((sum, e) => sum + e.hours, 0);
}

export function QuotePartSelect(props: {
	groups: () => PartGroup[];
	disabled?: boolean;
	/** true while the parts query is in flight — shows a loading placeholder */
	loading?: boolean;
	ref?: (el: HTMLSelectElement) => void;
}) {
	const placeholder = () => (props.disabled ? (props.loading ? "loading…" : "pick a project first") : "— none —");
	return (
		<div class="form-group">
			<label for="quote_item_id">Quote part (optional)</label>
			<select id="quote_item_id" name="quote_item_id" disabled={props.disabled} ref={(el) => props.ref?.(el)} style={{ width: "100%" }}>
				<option value="">{placeholder()}</option>
				<For each={props.groups()}>
					{(g) => (
						<optgroup label={g.title}>
							<For each={g.parts}>
								{(part) => <option value={part.id}>{part.name} · quoted {part.quotedHours}h</option>}
							</For>
						</optgroup>
					)}
				</For>
			</select>
		</div>
	);
}


/** Summed doubles render artifacts like 0.30000000000000004 — trim them. */
export function fmtHours(n: number): string {
	const s = n.toFixed(2);
	return s.endsWith(".00") ? s.slice(0, -3) : s.endsWith("0") ? s.slice(0, -1) : s;
}

export function QuotePartBurn(props: { groups: () => PartGroup[]; logged: (id: string) => number }) {
	return (
		<div style={{ "margin-top": "20px", "border-top": "1px solid rgba(0,0,0,0.08)", "padding-top": "16px" }}>
			<div class="muted" style={{ "font-size": "12px", "margin-bottom": "10px" }}>Hours per quote part</div>
			<For each={props.groups()}>
				{(g) => (
					<div style={{ "margin-bottom": "14px" }}>
						<div class="muted" style={{ "font-size": "12px", "margin-bottom": "6px" }}>{g.title}</div>
						<For each={g.parts}>
							{(part) => {
								// For item bodies run once — keep reactive reads in getters so
								// the bars update when entries change without recreating rows.
								const logged = () => props.logged(part.id);
								const pct = () => (part.quotedHours > 0 ? Math.round((logged() / part.quotedHours) * 100) : 0);
								return (
									<div style={{ "margin-bottom": "8px" }}>
										<div style={{ display: "flex", "justify-content": "space-between", gap: "12px", "font-size": "13px" }}>
											<span>{part.name}</span>
											<span class="muted mono" style={{ "white-space": "nowrap" }}>
												{fmtHours(logged())}h / {part.quotedHours}h{pct() !== 0 ? ` · ${pct()}%` : ""}
											</span>
										</div>
										<div style={{ height: "4px", background: "rgba(0,0,0,0.06)", "border-radius": "2px", "margin-top": "4px", overflow: "hidden" }}>
											<div style={{ height: "100%", width: `${Math.min(100, pct())}%`, background: pct() > 100 ? "#dc2626" : "var(--accent)", "border-radius": "2px" }} />
										</div>
									</div>
								);
							}}
						</For>
					</div>
				)}
			</For>
		</div>
	);
}
