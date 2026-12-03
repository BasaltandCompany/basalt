// Render the PR review body + inline comments from parsed findings.
// Security findings always lead — that's the brand touchpoint.

import type { Finding, ReviewJson } from "./parse";

export const FOOTER =
	"\n\n---\n<img src=\"https://basalt.ac/logo-email.png\" width=\"18\" valign=\"absmiddle\" alt=\"\" /> " +
	"Automated review by **Basalt & Company** · security findings are advisory, not an audit · " +
	"[open the dashboard](https://basalt.ac/portal) for live findings & fixes.";

// No emoji markers — plain text severity keeps reviews looking professional on GitHub.

export function renderInlineBody(f: Finding): string {
	return `**[${f.category} · ${f.severity}]** ${f.comment}`;
}

/** Un-mappable findings fold into the summary body (GitHub would 422 on a
 *  bad position). `folded` renders under their own heading. */
export function renderReview(
	review: ReviewJson,
	opts: { folded: Finding[]; skippedFiles: string[]; lane: "fast" | "deep"; testReport?: string | null },
): string {
	const security = review.findings.filter((f) => f.category === "security");
	const quality = review.findings.filter((f) => f.category === "quality");
	const parts: string[] = [];

	if (opts.lane === "deep") {
		parts.push("## Test results\n");
		parts.push(opts.testReport?.trim() || "No test suite was found — this review is diff-only.");
		parts.push("");
	}

	parts.push(review.summary.trim());

	if (security.length) {
		parts.push("");
		parts.push("## Security");
		for (const f of security) parts.push(`- **${f.severity}** — ${f.comment}`);
	}
	if (quality.length) {
		parts.push("");
		parts.push("## Quality");
		for (const f of quality) parts.push(`- **${f.severity}** — ${f.comment}`);
	}
	if (opts.folded.length) {
		parts.push("");
		parts.push("## Findings outside the diff");
		for (const f of opts.folded) {
			parts.push(`- \`${f.path}:${f.line}\` **[${f.category} · ${f.severity}]** ${f.comment}`);
		}
	}
	if (opts.skippedFiles.length) {
		parts.push("");
		parts.push(`**Not reviewed (diff too large):** ${opts.skippedFiles.join(", ")}`);
	}
	return parts.join("\n") + FOOTER;
}

/** Markdown fallback when every model attempt failed to produce JSON. */
export function renderRawFallback(text: string): string {
	return text.trim() + FOOTER;
}
