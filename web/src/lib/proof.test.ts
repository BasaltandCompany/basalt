import { expect, test } from "bun:test";
import { consentError, proofFieldError, proofStage, publicationError, publicProofCopy, reviewInputError } from "./proof";

const approved = {
	baseline: "Median 20 minutes per form across 10 forms", result: "Median 5 minutes across 10 comparable forms", period: "November 1–14 versus November 15–28", evidence: "Private report: INTERNAL_ONLY",
	publicDraft: "Comparable form setup was faster in the measured period.", approvedDraft: "Comparable form setup was faster in the measured period.",
	publicationScope: "anonymous", approvedCompanyId: "company-a", reviewerId: "member-a", reviewerName: "PRIVATE_PERSON",
	testimonial: "It helped, but onboarding could improve.", reviewedDraft: "Comparable form setup was faster in the measured period.",
	approvedAt: new Date(), requestedAt: new Date(), respondedAt: new Date(), publishedAt: new Date(),
};

test("publication requires client consent for the exact copy and current company", () => {
	expect(publicationError(approved, "company-a")).toBeNull();
	expect(publicationError({ ...approved, publicationScope: "private" }, "company-a")).toMatch(/permission/);
	expect(publicationError({ ...approved, publicDraft: "An invented result" }, "company-a")).toMatch(/changed/);
	expect(publicationError({ ...approved, reviewerId: null }, "company-a")).toMatch(/permission/);
	expect(publicationError(approved, "company-b")).toMatch(/company/);
	for (const key of ["baseline", "result", "period", "evidence"] as const) expect(publicationError({ ...approved, [key]: " " }, "company-a")).toMatch(/evidence/);
});

test("testimonials do not pretend to be quantified case studies", () => {
	expect(publicationError({ ...approved, baseline: "", result: "", period: "", evidence: "", publicDraft: "", approvedDraft: "" }, "company-a")).toBeNull();
	expect(consentError({ ...approved, publicDraft: "", approvedDraft: "", testimonial: " " }, "company-a")).toMatch(/no approved/);
});

test("public projection contains only permitted copy and attribution", () => {
	const copy = publicProofCopy(approved, "company-a");
	expect(copy?.attribution).toBe("A Basalt client");
	expect(JSON.stringify(copy)).not.toContain("INTERNAL_ONLY");
	expect(JSON.stringify(copy)).not.toContain("PRIVATE_PERSON");
	expect(publicProofCopy({ ...approved, publishedAt: null }, "company-a")).toBeNull();
	expect(publicProofCopy({ ...approved, approvedDraft: "stale" }, "company-a")).toBeNull();
	expect(publicProofCopy({ ...approved, publicationScope: "named" }, "company-a")?.attribution).toBe("PRIVATE_PERSON");
});

test("private feedback is a legitimate terminal state, not a positive-review gate", () => {
	expect(proofStage(null, "company-a")).toBe("Capture baseline");
	expect(proofStage({ ...approved, publicationScope: "private", publishedAt: null }, "company-a")).toBe("Private feedback received");
	expect(proofStage({ ...approved, publishedAt: null }, "company-a")).toBe("Ready to publish");
});

test("input validation preserves negative feedback and rejects forged permission", () => {
	const input = { feedback: "This did not help enough.", testimonial: "", scope: "private", draft: "", authorized: false };
	expect(reviewInputError(input)).toBeNull();
	expect(reviewInputError({ ...input, scope: "named" })).toMatch(/authorized/);
	expect(reviewInputError({ ...input, scope: "named", authorized: true })).toMatch(/quote/);
	expect(reviewInputError({ ...input, scope: "anything" })).toMatch(/permission/);
	expect(reviewInputError({ ...input, feedback: "" })).toMatch(/feedback/);
	expect(reviewInputError({ ...input, testimonial: "x".repeat(12001) })).toMatch(/12,000/);
});

test("admin fields are bounded and follow-up dates are real calendar dates", () => {
	expect(proofFieldError("followUpOn", "2028-02-29")).toBeNull();
	expect(proofFieldError("followUpOn", null)).toBeNull();
	for (const date of ["2026-02-29", "2026-02-30", "2026-13-01", "tomorrow"]) expect(proofFieldError("followUpOn", date)).toBeTruthy();
	expect(proofFieldError("approvedAt", "2026-11-27")).toBeTruthy();
	expect(proofFieldError("evidence", 10)).toBeTruthy();
	expect(proofFieldError("publicDraft", "x".repeat(12001))).toBeTruthy();
});
