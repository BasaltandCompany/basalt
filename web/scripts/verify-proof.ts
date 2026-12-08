// Run only against an isolated, migrated local database named proof_verify:
// DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55435/proof_verify bun scripts/verify-proof.ts
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { signClientSession } from "../src/lib/client-session-token";

const url = new URL(process.env.DATABASE_URL ?? "");
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/proof_verify", "Use an isolated local proof_verify database, never client data.");
process.env.SUPABASE_SERVICE_KEY = "isolated-proof-test-key";
let admin = true;
let request = new Request("http://localhost:4350/test", { headers: { origin: "http://localhost:4350" } });
const web = await import("@solidjs/web");
mock.module("@solidjs/web", () => ({ ...web, getRequestEvent: () => ({ request, response: { headers: new Headers() } }) }));
const wrap = (fn: (...args: any[]) => any, key: string) => Object.assign(fn, { key });
mock.module("@solidjs/router", () => ({ query: wrap, formAction: wrap, revalidate: async () => {} }));
mock.module("../src/lib/session", () => ({ getCurrentUser: async () => admin ? { id: "synthetic-admin" } : null }));
const { db } = await import("../src/db");
const { companies, clientMembers, clientCompanyMembers, projects, projectProofs } = await import("../src/db/schema");
const { applyTxs } = await import("../src/lib/sync/sync-server");
const { getClientProofQuery, getPublicProofQuery, getPublishedProofsQuery, proofWorkflowAction, submitProofReviewAction } = await import("../src/lib/proof-queries");
const ids = { company: crypto.randomUUID(), otherCompany: crypto.randomUUID(), member: crypto.randomUUID(), peer: crypto.randomUUID(), outsider: crypto.randomUUID(), project: crypto.randomUUID(), proof: crypto.randomUUID() };
const fd = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };
function asClient(id: string, signed = true, origin = "http://localhost:4350") {
	admin = false;
	const cookie = signed ? signClientSession(id, process.env.SUPABASE_SERVICE_KEY!) : id;
	request = new Request("http://localhost:4350/test", { headers: { origin, cookie: `mc-client-session=${cookie}` } });
}
function asAdmin() { admin = true; request = new Request("http://localhost:4350/test", { headers: { origin: "http://localhost:4350" } }); }
try {
	await db.insert(companies).values([{ id: ids.company, name: "Synthetic proof company" }, { id: ids.otherCompany, name: "Other synthetic company" }]);
	await db.insert(clientMembers).values([ids.member, ids.peer, ids.outsider].map((id) => ({ id, name: `Synthetic ${id}`, email: `${id}@example.invalid` })));
	await db.insert(clientCompanyMembers).values([{ companyId: ids.company, memberId: ids.member }, { companyId: ids.company, memberId: ids.peer }, { companyId: ids.otherCompany, memberId: ids.outsider }]);
	await db.insert(projects).values({ id: ids.project, companyId: ids.company, name: "Synthetic proof workflow" });
	assert((await proofWorkflowAction(fd({ id: ids.proof, projectId: ids.project, op: "create" }))).success);
	assert((await proofWorkflowAction(fd({ id: ids.proof, op: "request" }))).success);
	const changes = { baseline: "20 minutes", result: "5 minutes", period: "Two comparable weeks", evidence: "PRIVATE_EVIDENCE", publicDraft: "The measured workflow took less time." };
	await applyTxs([{ id: "test-save", kind: "proof", rowId: ids.proof, op: "update", changes: Object.fromEntries(Object.entries(changes).map(([key, to]) => [key, { from: "", to }])) }]);
	const review = { id: ids.proof, draft: changes.publicDraft, feedback: "PRIVATE_FEEDBACK: onboarding needs work", testimonial: "Useful, with room to improve.", scope: "anonymous", authorized: "yes" };
	asClient(ids.outsider);
	assert.equal(await getClientProofQuery(ids.proof), null);
	assert((await submitProofReviewAction(fd(review))).error);
	asClient(ids.member, false);
	assert((await submitProofReviewAction(fd(review))).error, "Unsigned member UUID must fail");
	asClient(ids.member, true, "https://attacker.example");
	assert.match((await submitProofReviewAction(fd(review))).error ?? "", /origin/);
	asClient(ids.member);
	assert((await submitProofReviewAction(fd({ ...review, draft: "stale" }))).error);
	assert((await submitProofReviewAction(fd({ ...review, scope: "private", authorized: "" }))).success);
	asAdmin();
	assert((await proofWorkflowAction(fd({ id: ids.proof, op: "publish", verified: "yes" }))).error);
	asClient(ids.member);
	assert((await submitProofReviewAction(fd(review))).success);
	asClient(ids.peer);
	const peer = await getClientProofQuery(ids.proof);
	assert(peer && !peer.canRespond && !peer.feedback && !peer.testimonial, "Other members must not see private feedback");
	assert((await submitProofReviewAction(fd(review))).error, "Peer cannot replace the original author");
	asAdmin();
	assert((await proofWorkflowAction(fd({ id: ids.proof, op: "publish" }))).error);
	assert((await proofWorkflowAction(fd({ id: ids.proof, op: "publish", verified: "yes" }))).success);
	const publicCopy = await getPublicProofQuery(ids.proof);
	assert(publicCopy && publicCopy.attribution === "A Basalt client" && !publicCopy.companyName);
	const anonymousIndex = await getPublishedProofsQuery();
	assert(anonymousIndex.some((entry) => entry.id === ids.proof && !entry.companyName));
	assert(!JSON.stringify(anonymousIndex).includes("PRIVATE_"));
	assert(!JSON.stringify(publicCopy).includes("PRIVATE_"));
	await applyTxs([{ id: "test-edit", kind: "proof", rowId: ids.proof, op: "update", changes: { publicDraft: { from: changes.publicDraft, to: "A revised claim." } } }]);
	assert.equal(await getPublicProofQuery(ids.proof), null, "Edited copy must disappear immediately");
	assert((await proofWorkflowAction(fd({ id: ids.proof, op: "publish", verified: "yes" }))).error);
	asClient(ids.member);
	assert((await submitProofReviewAction(fd(review))).error, "Old approval form must fail");
	assert((await submitProofReviewAction(fd({ ...review, draft: "A revised claim.", scope: "named" }))).success);
	asAdmin();
	assert((await proofWorkflowAction(fd({ id: ids.proof, op: "publish", verified: "yes" }))).success);
	assert.equal((await getPublicProofQuery(ids.proof))?.companyName, "Synthetic proof company");
	assert((await getPublishedProofsQuery()).some((entry) => entry.id === ids.proof && entry.companyName === "Synthetic proof company"));
	asClient(ids.member);
	assert((await submitProofReviewAction(fd({ ...review, draft: "A revised claim.", scope: "private" }))).success);
	assert.equal(await getPublicProofQuery(ids.proof), null, "Withdrawal must remove public copy");
	assert(!(await getPublishedProofsQuery()).some((entry) => entry.id === ids.proof), "Withdrawal removes the case from the public index");
	await db.update(clientMembers).set({ isActive: false }).where(eq(clientMembers.id, ids.member));
	assert((await submitProofReviewAction(fd({ ...review, draft: "A revised claim." }))).error, "Deactivated member must fail");
	await db.delete(clientMembers).where(eq(clientMembers.id, ids.member));
	asClient(ids.peer);
	const afterReviewerDeletion = await getClientProofQuery(ids.proof);
	assert(afterReviewerDeletion && !afterReviewerDeletion.canRespond && !afterReviewerDeletion.feedback && !afterReviewerDeletion.testimonial, "Deleting the original reviewer must not expose their private feedback to a peer");
	assert((await submitProofReviewAction(fd({ ...review, draft: "A revised claim." }))).error, "Peer cannot replace a deleted reviewer");
	const [row] = await db.select().from(projectProofs).where(eq(projectProofs.id, ids.proof));
	assert.equal(row.publicationScope, "private");
	console.log("Proof integration passed: tenant isolation, signed identity, private feedback, approval, public index, edit invalidation, and withdrawal.");
} finally {
	await db.delete(companies).where(inArray(companies.id, [ids.company, ids.otherCompany]));
	await db.delete(clientMembers).where(inArray(clientMembers.id, [ids.member, ids.peer, ids.outsider]));
	await db.$client.close();
}
