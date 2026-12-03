import type { ProjectProof } from "~/db/schema";

export const PROOF_FIELDS = ["baseline", "result", "period", "evidence", "publicDraft", "followUpOn"] as const;
export const PUBLICATION_SCOPES = ["private", "anonymous", "named"] as const;
export type PublicationScope = typeof PUBLICATION_SCOPES[number];
type ProofState = Pick<ProjectProof, "baseline" | "result" | "period" | "evidence" | "publicDraft" | "approvedDraft" | "publicationScope" | "approvedCompanyId" | "reviewerId" | "reviewerName" | "testimonial" | "reviewedDraft"> & {
	approvedAt: unknown; requestedAt: unknown; respondedAt: unknown; publishedAt: unknown;
};

export function proofFieldError(field: string, value: unknown): string | null {
	if (!PROOF_FIELDS.includes(field as typeof PROOF_FIELDS[number])) return "Field is not writable.";
	if (field === "followUpOn") {
		if (value === null) return null;
		if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) return "Use a valid follow-up date.";
		return null;
	}
	return typeof value === "string" && value.length <= 12000 ? null : "Proof text must be at most 12,000 characters.";
}

export function consentError(p: ProofState, companyId: string): string | null {
	if (!p.approvedAt || !p.reviewerId || !p.reviewerName || !["anonymous", "named"].includes(p.publicationScope)) return "The client has not granted publication permission.";
	if (p.approvedCompanyId !== companyId) return "The client must approve for this company.";
	if (p.approvedDraft !== p.publicDraft) return "The public copy changed. Ask the client to approve it again.";
	if (!p.publicDraft.trim() && !p.testimonial.trim()) return "There is no approved public copy.";
	return null;
}

export function publicationError(p: ProofState, companyId: string): string | null {
	const consent = consentError(p, companyId);
	if (consent) return consent;
	if (p.publicDraft.trim() && [p.baseline, p.result, p.period, p.evidence].some((v) => !v.trim())) return "Case studies need a baseline, result, measurement period, and evidence source. A testimonial alone does not require measured results.";
	return null;
}

export function proofStage(p: ProofState | null, companyId: string): string {
	if (!p) return "Capture baseline";
	if (p.publishedAt && !publicationError(p, companyId)) return "Published";
	if (!consentError(p, companyId)) return publicationError(p, companyId) ? "Complete evidence" : "Ready to publish";
	if (p.respondedAt && p.reviewedDraft === p.publicDraft && p.publicationScope === "private") return "Private feedback received";
	if (p.requestedAt && (!p.respondedAt || p.reviewedDraft !== p.publicDraft)) return "Awaiting client review";
	if (p.respondedAt) return "Request copy approval";
	if (!p.baseline.trim()) return "Capture baseline";
	if (!p.result.trim()) return "Measure result";
	return "Request honest feedback";
}

export function publicProofCopy(p: ProofState, companyId: string) {
	if (!p.publishedAt || publicationError(p, companyId)) return null;
	return {
		body: p.approvedDraft!,
		testimonial: p.testimonial,
		attribution: p.publicationScope === "named" ? p.reviewerName : "A Basalt client",
	};
}

export function reviewInputError(input: { feedback: unknown; testimonial: unknown; scope: unknown; authorized: boolean; draft: string }): string | null {
	if (typeof input.feedback !== "string" || !input.feedback.trim() || input.feedback.length > 12000) return "Please share honest feedback (up to 12,000 characters).";
	if (typeof input.testimonial !== "string" || input.testimonial.length > 12000) return "The optional quote must be at most 12,000 characters.";
	if (!PUBLICATION_SCOPES.includes(input.scope as PublicationScope)) return "Choose a valid publication permission.";
	if (input.scope !== "private" && !input.authorized) return "Confirm you are authorized to approve this public copy.";
	if (input.scope !== "private" && !input.draft.trim() && !input.testimonial.trim()) return "Add a quote or keep your feedback private.";
	return null;
}
