// Robust parse of the model's review JSON. Models wrap JSON in fences,
// preambles, and trailing commentary — extract, validate, degrade cleanly.
// Invalid findings are dropped, not fatal: a partial review beats no review.

export type Severity = "high" | "medium" | "low";
export type Category = "security" | "quality";

export type Finding = {
	path: string;
	line: number;
	severity: Severity;
	category: Category;
	comment: string;
};

export type ReviewJson = {
	summary: string;
	findings: Finding[];
};

const SEVERITIES: Severity[] = ["high", "medium", "low"];
const CATEGORIES: Category[] = ["security", "quality"];

function coerceFinding(raw: unknown): Finding | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	const path = typeof r.path === "string" ? r.path.trim() : "";
	const comment = typeof r.comment === "string" ? r.comment.trim() : "";
	const line = Number(r.line);
	if (!path || !comment || !Number.isFinite(line)) return null;
	const severity = SEVERITIES.includes(r.severity as Severity) ? (r.severity as Severity) : "medium";
	const category = CATEGORIES.includes(r.category as Category) ? (r.category as Category) : "quality";
	return { path, line: Math.trunc(line), severity, category, comment };
}

export function parseReviewJson(text: string): ReviewJson | null {
	// strip markdown fences
	const unfenced = text.replace(/```(?:json)?\s*/g, "").replace(/```/g, "");
	const start = unfenced.indexOf("{");
	const end = unfenced.lastIndexOf("}");
	if (start === -1 || end <= start) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(unfenced.slice(start, end + 1));
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const obj = parsed as Record<string, unknown>;
	const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
	if (!summary) return null;
	const findings = Array.isArray(obj.findings)
		? obj.findings.map(coerceFinding).filter((f): f is Finding => f !== null)
		: [];
	return { summary, findings };
}

/** The approvals model's verdict: {decision, reasons}. Lenient like parseReviewJson. */
export function parseApprovalJson(text: string): { decision: "approve" | "block"; reasons: string[] } | null {
	const unfenced = text.replace(/```(?:json)?\s*/g, "").replace(/```/g, "");
	const start = unfenced.indexOf("{");
	const end = unfenced.lastIndexOf("}");
	if (start === -1 || end <= start) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(unfenced.slice(start, end + 1));
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const obj = parsed as Record<string, unknown>;
	const decision = obj.decision === "approve" ? "approve" : obj.decision === "block" ? "block" : null;
	if (!decision) return null;
	const reasons = Array.isArray(obj.reasons) ? obj.reasons.filter((r): r is string => typeof r === "string" && r.trim().length > 0).map((r) => r.trim()) : [];
	return { decision, reasons };
}
