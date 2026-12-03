import { query, formAction, revalidate } from "@solidjs/router";
import { redirect } from "@solidjs/web";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "~/db";
import { agentRuns, deliverables, entityLinks, issues, projects } from "~/db/schema";
import { totals } from "~/lib/agent-runs";
import { getCurrentUser } from "~/lib/session";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

async function requireAdmin() {
	if (!(await getCurrentUser())) throw redirect("/admin/login");
}

export const getAgentRunsQuery = query(async () => {
	"use server";
	await requireAdmin();
	const [pending, recent, delvs, projectRows, issueRows] = await Promise.all([
		db.select().from(agentRuns).where(eq(agentRuns.status, "proposed")).orderBy(desc(agentRuns.endedAt)),
		// ponytail: only the 200 newest confirmed runs are shown; paginate if history browsing matters.
		db.select().from(agentRuns).where(eq(agentRuns.status, "confirmed")).orderBy(desc(agentRuns.endedAt)).limit(200),
		db.select({ id: deliverables.id, number: deliverables.number, title: deliverables.title, projectId: deliverables.projectId, projectName: projects.name })
			.from(deliverables).innerJoin(projects, eq(projects.id, deliverables.projectId)),
		db.select({ id: projects.id, name: projects.name }).from(projects),
		db.select({ id: issues.id, number: issues.number, title: issues.title }).from(issues),
	]);
	const runs = [...pending, ...recent].sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime());
	const links = runs.length ? await db.select().from(entityLinks).where(and(
		eq(entityLinks.fromKind, "agent-run"), eq(entityLinks.linkType, "attribution"),
		inArray(entityLinks.fromId, runs.map((r) => r.id)),
	)) : [];
	const targetByRun = new Map(links.map((l) => [l.fromId, { kind: l.toKind, id: l.toId }]));
	const names = new Map<string, string>([
		...delvs.map((d) => [`deliverable:${d.id}`, `DEL-${d.number ?? "?"} ${d.title} · ${d.projectName}`] as const),
		...projectRows.map((p) => [`project:${p.id}`, p.name] as const),
		...issueRows.map((i) => [`issue:${i.id}`, `ISS-${i.number} ${i.title}`] as const),
	]);
	return {
		runs: runs.map((r) => {
			const target = targetByRun.get(r.id);
			return { ...r, ...totals(r.usage), targetName: target ? names.get(`${target.kind}:${target.id}`) ?? "Deleted target" : null };
		}),
		deliverables: delvs,
		projects: projectRows,
		issues: issueRows,
	};
}, "admin-agent-runs");

export const getDeliverableAgentTotalsQuery = query(async (projectId: string) => {
	"use server";
	await requireAdmin();
	const rows = await db.select({ id: deliverables.id, usage: agentRuns.usage, elapsedMs: agentRuns.elapsedMs })
		.from(deliverables)
		.innerJoin(entityLinks, and(
			eq(entityLinks.toKind, "deliverable"), eq(entityLinks.fromKind, "agent-run"), eq(entityLinks.linkType, "attribution"),
			sql`${entityLinks.toId} = ${deliverables.id}::text`,
		))
		.innerJoin(agentRuns, and(sql`${entityLinks.fromId} = ${agentRuns.id}::text`, eq(agentRuns.status, "confirmed")))
		.where(eq(deliverables.projectId, projectId));
	const result: Record<string, { elapsedMs: number; tokens: number; apiCostUsd: number }> = {};
	for (const r of rows) {
		const current = result[r.id] ?? { elapsedMs: 0, tokens: 0, apiCostUsd: 0 };
		const usage = totals(r.usage);
		current.elapsedMs += r.elapsedMs;
		current.tokens += usage.tokens;
		current.apiCostUsd += usage.apiCostUsd;
		result[r.id] = current;
	}
	return result;
}, "admin-deliverable-agent-totals");

export const assignAgentRunAction = formAction(async (fd: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(fd.get("id") ?? "");
	if (!uuid.test(id)) return { error: "Agent run not found." };
	const [kind, targetId] = String(fd.get("target") ?? "").split(":");
	if ((kind !== "deliverable" && kind !== "project" && kind !== "issue") || !uuid.test(targetId ?? "")) return { error: "Pick a deliverable, project or issue." };
	const rows = kind === "deliverable"
		? await db.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, targetId)).limit(1)
		: kind === "issue"
			? await db.select({ id: issues.id }).from(issues).where(eq(issues.id, targetId)).limit(1)
			: await db.select({ id: projects.id }).from(projects).where(eq(projects.id, targetId)).limit(1);
	if (!rows.length) return { error: "Target no longer exists." };
	const changed = await db.transaction(async (tx) => {
		const [run] = await tx.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.id, id)).limit(1).for("update");
		if (!run) return false;
		await tx.delete(entityLinks).where(and(eq(entityLinks.fromKind, "agent-run"), eq(entityLinks.fromId, id), eq(entityLinks.linkType, "attribution")));
		await tx.insert(entityLinks).values({ fromKind: "agent-run", fromId: id, toKind: kind, toId: targetId, linkType: "attribution", createdBy: "human" });
		await tx.update(agentRuns).set({ status: "confirmed" }).where(eq(agentRuns.id, id));
		return true;
	});
	if (!changed) return { error: "Agent run not found." };
	await revalidate(getAgentRunsQuery.key);
	await revalidate(getDeliverableAgentTotalsQuery.key);
	return { success: "Linked. Agent runtime and usage now appear on the deliverable." };
}, "assignAgentRun");

export const dismissAgentRunAction = formAction(async (fd: FormData) => {
	"use server";
	await requireAdmin();
	const id = String(fd.get("id") ?? "");
	if (!uuid.test(id)) return { error: "Agent run not found." };
	const changed = await db.transaction(async (tx) => {
		const [run] = await tx.select({ id: agentRuns.id }).from(agentRuns).where(eq(agentRuns.id, id)).limit(1).for("update");
		if (!run) return false;
		await tx.delete(entityLinks).where(and(eq(entityLinks.fromKind, "agent-run"), eq(entityLinks.fromId, id), eq(entityLinks.linkType, "attribution")));
		await tx.update(agentRuns).set({ status: "dismissed" }).where(eq(agentRuns.id, id));
		return true;
	});
	if (!changed) return { error: "Agent run not found." };
	await revalidate(getAgentRunsQuery.key);
	await revalidate(getDeliverableAgentTotalsQuery.key);
	return { success: "Excluded from deliverable totals; raw usage retained." };
}, "dismissAgentRun");
