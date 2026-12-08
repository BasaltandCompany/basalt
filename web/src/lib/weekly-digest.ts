// Monday-morning client digest — one review-first draft per company in the
// Email tab plus a mirror row on each touched project's portal updates strip.
// The draft's sendAt stays null, so the scheduler never auto-sends it; the
// human reads it (bcc'd a copy for visual verification) and hits Send. The
// portal rows go live at draft time — if a week needs a different story, edit
// or delete the mirror rows from the admin project page before sending.
// Content = deliverables completed / moved / newly scoped over the trailing
// 7 days, outcome-only (no hours) per the client-reporting convention (PR #236).
import { and, eq, gte } from "drizzle-orm";
import { db } from "~/db";
import { companies, deliverables, emailOutbox, projectUpdates, projects } from "~/db/schema";
import { getCompanyStakeholders } from "~/lib/notify";

// Mondays from 8:00 AM America/New_York — Intl resolves the UTC offset, so
// this is 13:00 UTC in EST and 12:00 UTC in EDT. The subject/project-title
// claims below keep the 60s tick from drafting twice; the open window (no
// upper bound) survives deploys/restarts later in the day.
const TZ = "America/New_York";
const DIGEST_BCC_EMAIL = process.env.DIGEST_BCC_EMAIL || "cpfeifer@basalt.ac";

export type DigestItem = {
	key: string;
	title: string;
	project: string;
	projectId: string;
	status: string;
	createdAt: Date;
};

export function digestDue(now = new Date()): boolean {
	// hourCycle h23 — hour12:false maps to the h24 cycle on some ICU builds,
	// which emits "24" at midnight and would fire the digest 8h early
	const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now);
	const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
	// Mon–Wed from 8 AM ET: a missed Monday (deploy, outage) catches up the
	// next two mornings; the claims keep each week to exactly one run
	return ["Mon", "Tue", "Wed"].includes(get("weekday")) && Number(get("hour")) >= 8;
}

const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Nov 30–Dec 7" — goes in the subject/title, which are also the run-once claims. */
export function weekLabel(since: Date, end: Date): string {
	return `${fmt(since)}–${fmt(end)}`;
}

/**
 * Previous Monday 00:00 UTC → this Monday 00:00 UTC. Anchored to the week's
 * Monday — NOT now−7d — so the window, label, and run-once claims are
 * byte-identical across Mon/Tue/Wed catch-up runs (a rolling window would
 * re-draft every day: Mon "Nov 30–Dec 7", Tue "Dec 1–Dec 8", …).
 */
export function weekWindow(now: Date): { since: Date; end: Date } {
	const daysSinceMonday = (now.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
	const thisMonday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - daysSinceMonday * 86_400_000;
	return { since: new Date(thisMonday - 7 * 86_400_000), end: new Date(thisMonday) };
}

export function composeDigest(companyName: string, items: DigestItem[], since: Date, end: Date): string | null {
	if (!items.length) return null;
	const shipped = items.filter((i) => i.status === "completed");
	// in-window creations vs pre-existing rows changed mid-week
	const added = items.filter((i) => i.status !== "completed" && i.createdAt >= since);
	const moved = items.filter((i) => i.status !== "completed" && i.createdAt < since);

	const lines: string[] = [`Week of ${weekLabel(since, end)} — what moved on ${companyName}'s projects`, ""];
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

/** Short body for the project's portal updates strip (it IS the portal — no link line). */
export function projectUpdateBody(items: DigestItem[]): string {
	const shipped = items.filter((i) => i.status === "completed");
	const moved = items.filter((i) => i.status !== "completed");
	const lines: string[] = [];
	if (shipped.length) {
		lines.push(`Shipped (${shipped.length})`);
		for (const i of shipped) lines.push(`- ${[i.key, i.title].filter(Boolean).join(" ")}`);
		lines.push("");
	}
	if (moved.length) {
		lines.push(`Moved forward (${moved.length})`);
		for (const i of moved) lines.push(`- ${[i.key, i.title].filter(Boolean).join(" ")} — ${i.status.replace("_", " ")}`);
		lines.push("");
	}
	return lines.join("\n").trim();
}

/** Draft one digest per company with week-over-week deliverable movement. Returns drafts created. */
export async function runWeeklyDigests(now = new Date()): Promise<number> {
	if (!digestDue(now)) return 0;
	const { since, end } = weekWindow(now);
	const label = weekLabel(since, end);

	const rows = await db
		.select({
			title: deliverables.title,
			number: deliverables.number,
			status: deliverables.status,
			createdAt: deliverables.createdAt,
			projectId: deliverables.projectId,
			projectName: projects.name,
			companyId: projects.companyId,
		})
		.from(deliverables)
		.innerJoin(projects, eq(deliverables.projectId, projects.id))
		.where(gte(deliverables.updatedAt, since));

	const byCompany = new Map<string, DigestItem[]>();
	for (const r of rows) {
		const list = byCompany.get(r.companyId) ?? [];
		list.push({
			key: r.number ? `DEL-${r.number}` : "",
			title: r.title,
			project: r.projectName,
			projectId: r.projectId,
			status: r.status,
			createdAt: r.createdAt,
		});
		byCompany.set(r.companyId, list);
	}

	let drafted = 0;
	for (const [companyId, items] of byCompany) {
		const stakeholders = await getCompanyStakeholders(companyId);
		if (!stakeholders.length) continue;
		const [company] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
		const name = company?.name ?? "your";

		const subject = `Weekly project update — ${name} (week of ${label})`;
		// review-first email draft — exact subject is the run-once claim
		const claim = await db.select({ id: emailOutbox.id }).from(emailOutbox).where(eq(emailOutbox.subject, subject)).limit(1);
		if (claim.length) continue;
		const body = composeDigest(name, items, since, end);
		if (!body) continue;

		// portal mirror — one updates-strip row per touched project, inserted
		// only in the pass that creates the draft. A deleted mirror row stays
		// deleted: later ticks skip the company on the subject claim, so
		// nothing re-inserts it. (Deleting the DRAFT itself re-opens the whole
		// pass for this week — the known edge.)
		const byProject = new Map<string, DigestItem[]>();
		for (const i of items) byProject.set(i.projectId, [...(byProject.get(i.projectId) ?? []), i]);
		for (const [projectId, projectItems] of byProject) {
			const mirrorTitle = `Weekly digest — ${label}`;
			const mirrorClaim = await db
				.select({ id: projectUpdates.id })
				.from(projectUpdates)
				.where(and(eq(projectUpdates.projectId, projectId), eq(projectUpdates.title, mirrorTitle)))
				.limit(1);
			if (!mirrorClaim.length) {
				const mirrorBody = projectUpdateBody(projectItems);
				if (mirrorBody) await db.insert(projectUpdates).values({ projectId, title: mirrorTitle, body: mirrorBody });
			}
		}

		await db.insert(emailOutbox).values({
			toEmail: stakeholders.join(", "),
			bccEmail: DIGEST_BCC_EMAIL,
			subject,
			body,
			status: "draft",
		});
		drafted++;
	}
	return drafted;
}
