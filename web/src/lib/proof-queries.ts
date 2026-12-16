import { formAction, query, revalidate } from "@solidjs/router";
import { getRequestEvent, redirect } from "@solidjs/web";
import { and, desc, eq, getTableColumns, isNotNull } from "drizzle-orm";
import { db } from "~/db";
import { clientCompanyMembers, companies, projects, projectProofs } from "~/db/schema";
import { requireAdmin } from "./admin-session";
import { getClient } from "./client-session";
import { publicProofCopy, publicationError, reviewInputError, type PublicationScope } from "./proof";
import { externalOrigin } from "./social";
import { portalLoginUrl } from "./portal-return";
import { resolveId, shortIdsFor } from "~/lib/short-id";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function sameOrigin() {
	const request = getRequestEvent()?.request;
	return !!request && request.headers.get("origin") === externalOrigin(request);
}
function noStore() { getRequestEvent()?.response.headers.set("Cache-Control", "private, no-store"); }

export const getProofQueueQuery = query(async () => {
	"use server";
	await requireAdmin();
	noStore();
	const rows = await db.select({ project: projects, proof: projectProofs, companyName: companies.name })
		.from(projects).innerJoin(companies, eq(projects.companyId, companies.id))
		.leftJoin(projectProofs, eq(projectProofs.projectId, projects.id)).orderBy(desc(projects.createdAt));
	const projectSidMap = await shortIdsFor("project", rows.map((r) => r.project.id));
	const proofSidMap = await shortIdsFor("proof", rows.flatMap((r) => (r.proof ? [r.proof.id] : [])));
	return rows.map((r) => ({
		...r,
		shortId: projectSidMap.get(r.project.id) ?? r.project.id,
		proof: r.proof ? { ...r.proof, shortId: proofSidMap.get(r.proof.id) ?? r.proof.id } : null,
	}));
}, "proof-queue");

export const getProofQuery = query(async (id: string) => {
	"use server";
	noStore();
	await requireAdmin();
	const rid = await resolveId("proof", id);
	if (!rid) return null;
	const [row] = await db.select({ ...getTableColumns(projectProofs), companyId: projects.companyId, projectName: projects.name, companyName: companies.name })
		.from(projectProofs).innerJoin(projects, eq(projects.id, projectProofs.projectId))
		.innerJoin(companies, eq(companies.id, projects.companyId)).where(eq(projectProofs.id, rid));
	if (!row) return null;
	const sidMap = await shortIdsFor("proof", [row.id]);
	return { ...row, shortId: sidMap.get(row.id) ?? row.id };
}, "proof-detail");

export const proofWorkflowAction = formAction(async (fd: FormData) => {
	"use server";
	await requireAdmin();
	if (!sameOrigin()) return { error: "Invalid request origin." };
	const op = String(fd.get("op") ?? "");
	const id = String(fd.get("id") ?? "");
	if (op === "create") {
		const projectId = String(fd.get("projectId") ?? "");
		// id here is a NEW row id minted by the form, not a reference — uuid-only
		if (!UUID.test(id)) return { error: "Invalid proof id." };
		const projectRid = await resolveId("project", projectId);
		if (!projectRid) return { error: "Choose a project." };
		const [project] = projectRid ? await db.select().from(projects).where(eq(projects.id, projectRid)) : [];
		if (!project) return { error: "Project not found." };
		await db.insert(projectProofs).values({ id, projectId: projectRid, followUpOn: new Date().toISOString().slice(0, 10) }).onConflictDoNothing();
		const [row] = await db.select({ id: projectProofs.id }).from(projectProofs).where(eq(projectProofs.projectId, projectRid));
		await revalidate(getProofQueueQuery.key);
		return { id: row.id, success: "Proof record created." };
	}
	const rid = await resolveId("proof", id);
	if (!rid) return { error: "Invalid proof id." };
	const outcome = await db.transaction(async (tx) => {
		const [proof] = await tx.select().from(projectProofs).where(eq(projectProofs.id, rid)).for("update");
		if (!proof) return { error: "Proof record not found." };
		const [project] = await tx.select().from(projects).where(eq(projects.id, proof.projectId)).for("share");
		if (!project) return { error: "Project not found." };
		if (op === "request") {
			await tx.update(projectProofs).set({ requestedAt: new Date(), followUpOn: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10) }).where(eq(projectProofs.id, rid));
		} else if (op === "publish") {
			const error = publicationError(proof, project.companyId);
			if (error) return { error };
			if (fd.get("verified") !== "yes") return { error: "Confirm you checked the public claims against the evidence." };
			await tx.update(projectProofs).set({ publishedAt: new Date(), followUpOn: null }).where(eq(projectProofs.id, rid));
		} else if (op === "unpublish") {
			await tx.update(projectProofs).set({ publishedAt: null }).where(eq(projectProofs.id, rid));
		} else return { error: "Unknown proof operation." };
		return { success: op === "request" ? "Client review opened. Copy the invitation below; no email was sent." : op === "publish" ? "Approved copy published." : "Public page withdrawn." };
	});
	await revalidate([getProofQueueQuery.key, getProofQuery.key, getClientProofQuery.key, getPublicProofQuery.key]);
	return outcome;
}, "proof-workflow");

export const getClientProofQuery = query(async (id: string) => {
	"use server";
	noStore();
	const rid = await resolveId("proof", id);
	if (!rid) return null;
	const member = await getClient();
	if (!member) throw redirect(portalLoginUrl(`/portal/proof/${id}`));
	const [row] = await db.select({
		id: projectProofs.id, projectName: projects.name, publicDraft: projectProofs.publicDraft, companyName: companies.name,
		requestedAt: projectProofs.requestedAt, feedback: projectProofs.feedback, testimonial: projectProofs.testimonial,
		reviewerId: projectProofs.reviewerId, publicationScope: projectProofs.publicationScope,
		reviewedDraft: projectProofs.reviewedDraft, respondedAt: projectProofs.respondedAt,
	}).from(projectProofs).innerJoin(projects, eq(projects.id, projectProofs.projectId))
		.innerJoin(companies, eq(companies.id, projects.companyId))
		.innerJoin(clientCompanyMembers, and(eq(clientCompanyMembers.companyId, projects.companyId), eq(clientCompanyMembers.memberId, member.id)))
		.where(eq(projectProofs.id, rid));
	if (!row || !row.requestedAt) return null;
	const own = !row.respondedAt || row.reviewerId === member.id;
	return { id: row.id, projectName: row.projectName, companyName: row.companyName, publicDraft: row.publicDraft, canRespond: own, feedback: own ? row.feedback : "", testimonial: own ? row.testimonial : "", publicationScope: own ? row.publicationScope : "private", respondedAt: own ? row.respondedAt : null, needsApproval: row.reviewedDraft !== row.publicDraft, reviewerName: member.name };
}, "client-proof");

export const submitProofReviewAction = formAction(async (fd: FormData) => {
	"use server";
	if (!sameOrigin()) return { error: "Invalid request origin." };
	const member = await getClient();
	if (!member) return { error: "Please sign in to the client portal again." };
	const id = String(fd.get("id") ?? "");
	const rid = await resolveId("proof", id);
	if (!rid) return { error: "Review not found." };
	const draft = String(fd.get("draft") ?? "");
	const feedback = String(fd.get("feedback") ?? "").trim();
	const testimonial = String(fd.get("testimonial") ?? "").trim();
	const scope = String(fd.get("scope") ?? "private");
	const error = reviewInputError({ feedback, testimonial, scope, draft, authorized: fd.get("authorized") === "yes" });
	if (error) return { error };
	const outcome = await db.transaction(async (tx) => {
		const [proof] = await tx.select().from(projectProofs).where(eq(projectProofs.id, rid)).for("update");
		if (!proof?.requestedAt) return { error: "Review not found." };
		const [project] = await tx.select({ companyId: projects.companyId, companyName: companies.name })
			.from(projects).innerJoin(companies, eq(companies.id, projects.companyId))
			.innerJoin(clientCompanyMembers, and(eq(clientCompanyMembers.companyId, projects.companyId), eq(clientCompanyMembers.memberId, member.id)))
			.where(eq(projects.id, proof.projectId));
		if (!project) return { error: "Review not found." };
		if (proof.respondedAt && proof.reviewerId !== member.id) return { error: "Another member has already responded. Their review cannot be overwritten." };
		if (draft !== proof.publicDraft) return { error: "The proposed copy changed. Reload and review the latest text before saving." };
		await tx.update(projectProofs).set({
			feedback, testimonial, reviewerId: member.id, reviewerName: member.name, reviewedDraft: draft,
			respondedAt: new Date(), publicationScope: scope as PublicationScope,
			approvedDraft: scope === "private" ? null : draft, approvedAt: scope === "private" ? null : new Date(),
			approvedCompanyId: scope === "private" ? null : project.companyId,
			approvedCompanyName: scope === "named" ? project.companyName : "", publishedAt: null,
		}).where(eq(projectProofs.id, rid));
		return { success: scope === "private" ? "Feedback saved privately. Nothing is approved for publication." : "Thank you. Permission saved for this exact copy. Basalt still reviews it before publication." };
	});
	await revalidate([getClientProofQuery.key, getProofQueueQuery.key, getProofQuery.key, getPublicProofQuery.key]);
	return outcome;
}, "submit-proof-review");

export const getPublishedProofsQuery = query(async () => {
	"use server";
	noStore();
	const rows = await db.select({ proof: projectProofs, companyId: projects.companyId })
		.from(projectProofs).innerJoin(projects, eq(projects.id, projectProofs.projectId))
		.where(isNotNull(projectProofs.publishedAt));
	const sidMap = await shortIdsFor("proof", rows.map(({ proof }) => proof.id));
	return rows.flatMap(({ proof, companyId }) => {
		const copy = publicProofCopy(proof, companyId);
		return copy ? [{ id: proof.id, ...copy, companyName: proof.publicationScope === "named" ? proof.approvedCompanyName : "", shortId: sidMap.get(proof.id) ?? proof.id }] : [];
	});
	}, "published-proofs");

export const getPublicProofQuery = query(async (id: string) => {
	"use server";
	noStore();
	const rid = await resolveId("proof", id);
	if (!rid) return null;
	const [row] = await db.select({ proof: projectProofs, companyId: projects.companyId }).from(projectProofs)
		.innerJoin(projects, eq(projects.id, projectProofs.projectId)).where(eq(projectProofs.id, rid));
	if (!row) return null;
	const copy = publicProofCopy(row.proof, row.companyId);
	return copy ? { ...copy, companyName: row.proof.publicationScope === "named" ? row.proof.approvedCompanyName : "" } : null;
}, "public-proof");
