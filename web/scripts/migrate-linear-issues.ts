// Linear → issues migration (one-shot, idempotent).
//
//   bun scripts/migrate-linear-issues.ts                 # fetch from Linear → /tmp/linear-migration.json
//   bun scripts/migrate-linear-issues.ts --apply FILE    # write to DATABASE_URL (run where the DB is reachable)
//
// Mapping: Linear project name → projects row created by exact name (company
// matched by name, "Basalt & Company" gets its own internal company row).
// States map 1:1 (Backlog→backlog …), priority is already the same 0-4 scale,
// assignee "collinpfeifer" → "collin". Each issue gets a "Migrated from
// Linear: KEY (url)" footer in its description — that footer is the re-run
// guard, no extra marker table.
import { sql } from "bun";

const WS = "ASPTR"; // team key
const MARKER = "Migrated from Linear:";

const STATE_MAP: Record<string, string> = {
	Backlog: "backlog",
	Todo: "todo",
	"In Progress": "in_progress",
	"In Review": "in_review",
	Done: "done",
	Canceled: "canceled",
};

interface LinearIssue {
	identifier: string;
	title: string;
	description: string | null;
	url: string;
	priority: number;
	createdAt: string;
	updatedAt: string;
	assignee: { displayName: string } | null;
	project: { name: string } | null;
	state: { name: string };
}

async function fetchLinear(): Promise<LinearIssue[]> {
	const key = process.env.LINEAR_API_KEY;
	if (!key) throw new Error("LINEAR_API_KEY missing");
	const res = await fetch("https://api.linear.app/graphql", {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: key },
		body: JSON.stringify({
			query: `query($team: String!) {
				issues(filter: { team: { key: { eq: $team } } }, first: 250, orderBy: createdAt) {
					nodes {
						identifier title description url priority createdAt updatedAt
						assignee { displayName }
						project { name }
						state { name }
						comments { nodes { body createdAt user { displayName } } }
					}
				}
			}`,
			variables: { team: WS },
		}),
	});
	if (!res.ok) throw new Error(`Linear API ${res.status}: ${await res.text()}`);
	const body = await res.json();
	if (body.errors) throw new Error(JSON.stringify(body.errors));
	return body.data.issues.nodes;
}

async function companyIdFor(name: string): Promise<string | null> {
	const [row] = await sql`select id from companies where name = ${name} limit 1`;
	if (row) return row.id as string;
	const [ins] = await sql`insert into companies (name) values (${name}) returning id`;
	return ins.id as string;
}

async function projectIdFor(name: string): Promise<string | null> {
	if (!name) return null;
	const [row] = await sql`select id from projects where name = ${name} limit 1`;
	if (row) return row.id as string;
	const cid = await companyIdFor(name);
	const [ins] = await sql`
		insert into projects (name, company_id, engagement_type, hourly_rate, status)
		values (${name}, ${cid}, 'hourly', 0, 'active')
		returning id`;
	return ins.id as string;
}

async function apply(data: LinearIssue[]) {
	// re-run guard: every imported issue carries its marker line in description
	const existing = await sql`
		select id, description from issues where description like ${"%" + MARKER + "%"}`;
	const importedKeys = new Set(
		existing.map((r) => {
			const m = (r.description as string).match(/Migrated from Linear: ([A-Z]+-\d+)/);
			return m?.[1];
		}).filter(Boolean) as string[],
	);

	const projectIds = new Map<string, string | null>();
	let inserted = 0;
	let skipped = 0;
	for (const li of data) {
		if (importedKeys.has(li.identifier)) {
			skipped++;
			continue;
		}
		const pname = li.project?.name ?? "";
		if (!projectIds.has(pname)) projectIds.set(pname, await projectIdFor(pname));
		const status = STATE_MAP[li.state.name];
		if (!status) throw new Error(`unmapped state ${li.state.name} on ${li.identifier}`);
		const assignee = li.assignee?.displayName === "collinpfeifer" ? "collin" : li.assignee?.displayName ?? null;
		const description = `${li.description ?? ""}\n\n---\n${MARKER} ${li.identifier} (${li.url})`;
		const [row] = await sql`
			insert into issues (title, description, status, priority, assignee, project_id, created_at, updated_at)
			values (${li.title}, ${description.trim()}, ${status}, ${li.priority ?? 0}, ${assignee},
			        ${projectIds.get(pname)}, ${li.createdAt}, ${li.updatedAt})
			returning id`;
		for (const c of li.comments?.nodes ?? []) {
			await sql`
				insert into issue_comments (issue_id, author, body, created_at)
				values (${row.id}, ${c.user?.displayName ?? "collin"}, ${c.body}, ${c.createdAt})`;
		}
		inserted++;
	}
	console.log(JSON.stringify({ total: data.length, inserted, skipped, projects: [...projectIds.keys()] }));
	process.exit(0);
}

const applyIdx = process.argv.indexOf("--apply");
if (applyIdx > 0) {
	const file = process.argv[applyIdx + 1];
	if (!file) throw new Error("--apply needs a file path");
	await apply(JSON.parse(await Bun.file(file).text()) as LinearIssue[]);
} else {
	const issues = await fetchLinear();
	await Bun.write("/tmp/linear-migration.json", JSON.stringify(issues, null, 1));
	console.log(`wrote /tmp/linear-migration.json (${issues.length} issues)`);
}
