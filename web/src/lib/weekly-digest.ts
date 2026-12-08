// Monday-morning client digest — one review-first draft per company in the
// Email tab. sendAt stays null, so the scheduler never auto-sends it; the
// human reads it and hits Send. Content = deliverables completed / moved /
// newly scoped over the trailing 7 days, outcome-only (no hours) per the
// client-reporting convention (PR #236).
//
// Known ceiling: the draft is email-only — it does not create a
// project_updates row, so the portal updates strip won't show it. Post
// manually if you want it on the portal too.
import { eq, gte } from "drizzle-orm";
import { db } from "~/db";
import { companies, deliverables, emailOutbox, projects } from "~/db/schema";
import { getCompanyStakeholders } from "~/lib/notify";

// Mondays 14:00 UTC onward (~9am Central, after the security scan lands).
// The subject claim below keeps the 60s tick from drafting twice; the open
// window (no upper bound) survives deploys/restarts later in the day.
const DOW_UTC = 1;
const HOUR_UTC = 14;

export type DigestItem = { key: string; title: string; project: string; status: string; createdAt: Date };

export function digestDue(now = new Date()): boolean {
	return now.getUTCDay() === DOW_UTC && now.getUTCHours() >= HOUR_UTC;
}

const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Dec 1–Dec 8" — goes in the subject, which is also the run-once claim. */
export function weekLabel(since: Date, now: Date): string {
	return `${fmt(since)}–${fmt(now)}`;
}

export function composeDigest(companyName: string, items: DigestItem[], since: Date, now: Date): string | null {
	if (!items.length) return null;
	const shipped = items.filter((i) => i.status === "completed");
	// in-window creations vs pre-existing rows changed mid-week
	const added = items.filter((i) => i.status !== "completed" && i.createdAt >= since);
	const moved = items.filter((i) => i.status !== "completed" && i.createdAt < since);

	const lines: string[] = [`Week of ${weekLabel(since, now)} — what moved on ${companyName}'s projects`, ""];
	if (shipped.length) {
		lines.push(`Shipped (${shipped.length})`);
		for (const i of shipped) lines.push(`- ${[i.key, i.title].filter(Boolean).join(" ")} (${i.project})`);
		lines.push("");
	}
	if (moved.length) {
		lines.push(`Moved forward (${moved.length})`);
		for (const i of moved) lines.push(`- ${[i.key, i.title].filter(Boolean).join(" ")} (${i.project}) — ${i.status.replace("_", " ")}`);
		lines.push("");
	}
	if (added.length) {
		lines.push(`Newly scoped (${added.length})`);
		for (const i of added) lines.push(`- ${[i.key, i.title].filter(Boolean).join(" ")} (${i.project})`);
		lines.push("");
	}
	const flight = moved.length + added.length;
	lines.push(`${shipped.length} deliverable${shipped.length === 1 ? "" : "s"} completed · ${flight} in flight`);
	lines.push("");
	lines.push("Full status lives in your portal: https://basalt.ac/portal");
	return lines.join("\n");
}

/** Draft one digest per company with week-over-week deliverable movement. Returns drafts created. */
export async function runWeeklyDigests(now = new Date()): Promise<number> {
	if (!digestDue(now)) return 0;
	const since = new Date(now.getTime() - 7 * 86_400_000);
	const label = weekLabel(since, now);

	const rows = await db
		.select({
			title: deliverables.title,
			number: deliverables.number,
			status: deliverables.status,
			createdAt: deliverables.createdAt,
			projectName: projects.name,
			companyId: projects.companyId,
		})
		.from(deliverables)
		.innerJoin(projects, eq(deliverables.projectId, projects.id))
		.where(gte(deliverables.updatedAt, since));

	const byCompany = new Map<string, DigestItem[]>();
	for (const r of rows) {
		const list = byCompany.get(r.companyId) ?? [];
		list.push({ key: r.number ? `DEL-${r.number}` : "", title: r.title, project: r.projectName, status: r.status, createdAt: r.createdAt });
		byCompany.set(r.companyId, list);
	}

	let drafted = 0;
	for (const [companyId, items] of byCompany) {
		const stakeholders = await getCompanyStakeholders(companyId);
		if (!stakeholders.length) continue;
		const [company] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
		const name = company?.name ?? "your";
		const subject = `Weekly project update — ${name} (week of ${label})`;
		// run-once claim: any prior outbox row with this exact subject (draft,
		// sent, or failed) means this week already produced a digest — skip
		const claim = await db.select({ id: emailOutbox.id }).from(emailOutbox).where(eq(emailOutbox.subject, subject)).limit(1);
		if (claim.length) continue;
		const body = composeDigest(name, items, since, now);
		if (!body) continue;
		await db.insert(emailOutbox).values({ toEmail: stakeholders.join(", "), subject, body, status: "draft" });
		drafted++;
	}
	return drafted;
}
