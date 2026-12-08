import type { APIEvent } from "filesystem-routing/api";
import { and, eq } from "drizzle-orm";
import { db } from "~/db";
import { agentRuns, deliverables, entityLinks, issues, projects } from "~/db/schema";
import { isAdminApiKey, json } from "~/lib/admin-api";
import { parseRun } from "~/lib/agent-runs";

export const GET = async (event: APIEvent) => {
	if (!(await isAdminApiKey(event.request))) return json({ error: "Unauthorized" }, 401);
	const [items, projectRows, issueRows] = await Promise.all([
		db.select({ id: deliverables.id, number: deliverables.number, title: deliverables.title, projectId: deliverables.projectId, projectName: projects.name, status: deliverables.status })
			.from(deliverables).innerJoin(projects, eq(deliverables.projectId, projects.id)),
		db.select({ id: projects.id, name: projects.name }).from(projects),
		db.select({ id: issues.id, number: issues.number, title: issues.title, status: issues.status }).from(issues),
	]);
	return json({ deliverables: items, projects: projectRows, issues: issueRows });
};

export const POST = async (event: APIEvent) => {
	if (!(await isAdminApiKey(event.request))) return json({ error: "Unauthorized" }, 401);
	let body: unknown;
	try { body = await event.request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
	const run = parseRun(body);
	if (!run) return json({ error: "Invalid agent run" }, 400);
	if (run.target) {
		const exists = run.target.kind === "deliverable"
			? await db.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, run.target.id)).limit(1)
			: run.target.kind === "issue"
				? await db.select({ id: issues.id }).from(issues).where(eq(issues.id, run.target.id)).limit(1)
				: await db.select({ id: projects.id }).from(projects).where(eq(projects.id, run.target.id)).limit(1);
		if (!exists.length) run.target = null; // keep the usage; review if the target was deleted
	}
	const status = run.target ? "confirmed" : run.personal ? "dismissed" : "proposed";
	const id = await db.transaction(async (tx) => {
		const [created] = await tx.insert(agentRuns).values({
			sessionId: run.sessionId, runId: run.runId, startedAt: run.startedAt, endedAt: run.endedAt,
			elapsedMs: run.elapsedMs, title: run.title, workspace: run.workspace, usage: run.usage,
			status,
		}).onConflictDoNothing({ target: [agentRuns.sessionId, agentRuns.runId] }).returning({ id: agentRuns.id });
		if (created && run.target) await tx.insert(entityLinks).values({
			fromKind: "agent-run", fromId: created.id, toKind: run.target.kind,
			toId: run.target.id, linkType: "attribution", createdBy: "human",
		});
		if (created) return created.id;
		const [existing] = await tx.select({ id: agentRuns.id }).from(agentRuns)
			.where(and(eq(agentRuns.sessionId, run.sessionId), eq(agentRuns.runId, run.runId))).limit(1);
		return existing.id;
	});
	return json({ ok: true, id });
};
