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

// ── Audit lane rendering (OpenSec-style) ─────────────────────────────
// AuditFinding is structurally what the runner reports; importing the type
// would make render depend on audit (audit already imports render).
type AuditFindingShape = {
	title: string;
	severity: string;
	cwe: string;
	trace_md: string;
	poc_md: string;
	evidence_md: string;
	suggestion_md: string | null;
};

const EVIDENCE_INLINE_CHARS = 1800;

/** Inline comment for one audited finding: severity + CWE, source→sink
 *  trace, evidence, a native suggestion block when the fix is line-local,
 *  and the result-page link. */
export function renderAuditInline(f: AuditFindingShape, resultUrl: string, status: string): string {
	const parts: string[] = [];
	parts.push(`**[🔒 ${f.severity} · ${f.cwe || "security"}] ${f.title}**`);
	if (f.trace_md.trim()) parts.push(f.trace_md.trim());
	const evidence = (f.poc_md || f.evidence_md).trim();
	if (evidence) {
		parts.push("**Evidence** (PoC against a local bring-up):\n```\n" + evidence.slice(0, EVIDENCE_INLINE_CHARS) + (evidence.length > EVIDENCE_INLINE_CHARS ? "\n… full transcript on the result page" : "") + "\n```");
	}
	if (f.suggestion_md) {
		parts.push("```suggestion\n" + f.suggestion_md + "\n```");
	}
	parts.push(`[Result page — full evidence & lifecycle](${resultUrl}) · status: ${status}`);
	return parts.join("\n\n");
}

/** The one audit review body posted per PR head. */
export function renderAuditReview(opts: {
	summary: string;
	inline: Array<{ finding: AuditFindingShape; url: string; status: string }>;
	folded: Array<{ finding: AuditFindingShape; url: string; status: string }>;
	preexistingCount: number;
	bringupNote: string;
	staticEvidence: boolean;
	total: number;
}): string {
	const parts: string[] = [];
	parts.push("## 🔒 Audited\n");
	parts.push(opts.summary || "Audit complete.");
	if (opts.total > 0) {
		parts.push("");
		parts.push(`### Findings (${opts.total})`);
		for (const { finding: f, url, status } of [...opts.inline, ...opts.folded]) {
			parts.push(`- **${f.severity} · ${f.cwe || "security"}** — ${f.title} · ${status} · [evidence](${url})`);
		}
		if (opts.folded.length) parts.push("");
	}
	if (opts.preexistingCount > 0) {
		parts.push("");
		parts.push(`**Pre-existing:** ${opts.preexistingCount} security finding${opts.preexistingCount === 1 ? "" : "s"} pre-date this PR — not introduced here, tracked for the repo audit.`);
	}
	if (opts.staticEvidence) {
		parts.push("");
		parts.push("**Static-evidence mode:** the app could not be brought up locally, so findings are unproven static analysis. The report above says what couldn't start and why.");
	} else if (opts.bringupNote) {
		parts.push("");
		parts.push(`**Runtime:** ${opts.bringupNote}`);
	}
	return parts.join("\n") + FOOTER;
}
