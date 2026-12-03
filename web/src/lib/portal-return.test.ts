import { expect, test } from "bun:test";
import { portalLoginUrl, proofReviewReturnTo } from "./portal-return";

const id = "0f0e0d0c-0b0a-4948-8476-21143210fedc";

test("proof review sign-in return accepts only an internal proof route", () => {
	const path = `/portal/proof/${id}`;
	expect(proofReviewReturnTo(path)).toBe(path);
	expect(portalLoginUrl(path)).toBe(`/portal/login?returnTo=${encodeURIComponent(path)}`);
	for (const value of ["https://attacker.example", "//attacker.example", "/portal/login", "/portal/proof/not-a-uuid", "/portal\\\\evil", null]) expect(proofReviewReturnTo(value)).toBeNull();
	expect(portalLoginUrl("https://attacker.example")).toBe("/portal/login");
});
