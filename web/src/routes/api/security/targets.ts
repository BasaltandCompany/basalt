// GET /api/security/targets   (x-cron-secret: CRON_SECRET)
// The weekly scan workflow's target manifest, built from tech_assets —
// /admin/tech is the source of truth; assets/clients.json is only the seed.
// Same shape as clients.json so scan.ts/deliver.ts consume either unchanged.
import type { APIEvent } from "filesystem-routing/api";
import { db } from "~/db";
import { companies, techAssets } from "~/db/schema";
import { asc, eq } from "drizzle-orm";
import { slugify } from "~/lib/brain/core";

function json(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export const GET = async (event: APIEvent) => {
	const secret = process.env.CRON_SECRET;
	if (!secret) return json({ error: "Not configured" }, 503);
	if (event.request.headers.get("x-cron-secret") !== secret) return json({ error: "Unauthorized" }, 401);

	const rows = await db
		.select({ asset: techAssets, companyName: companies.name, companyId: companies.id })
		.from(techAssets)
		.innerJoin(companies, eq(techAssets.companyId, companies.id))
		.orderBy(asc(companies.name), asc(techAssets.name));

	const byCompany = new Map<string, { slug: string; label: string; repos: string[]; sites: { url: string; activeScan?: boolean }[]; infra: { label: string; cpe: string }[]; basaltCompanyId: string }>();
	for (const r of rows) {
		const g = byCompany.get(r.companyId) ?? {
			slug: slugify(r.companyName),
			label: r.companyName,
			repos: [],
			sites: [],
			infra: [],
			basaltCompanyId: r.companyId,
		};
		if (r.asset.kind === "repo") g.repos.push(r.asset.name);
		else if (r.asset.kind === "site") g.sites.push({ url: r.asset.name, activeScan: r.asset.activeScan });
		else if (r.asset.kind === "host" && r.asset.cpe) g.infra.push({ label: r.asset.name, cpe: r.asset.cpe });
		byCompany.set(r.companyId, g);
	}

	return json({ clients: [...byCompany.values()] });
};
