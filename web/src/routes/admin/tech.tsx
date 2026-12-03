import { Title } from "@solidjs/meta";
import { createMemo, createSignal, Show, For } from "solid-js";
import { useAction } from "@solidjs/router";
import Layout from "~/components/Layout";
import { getUserQuery } from "~/lib/queries";
import {
	getTechAssetsQuery,
	createTechAssetAction,
	deleteTechAssetAction,
	toggleTechAssetScanAction,
	importClientsJsonAction,
} from "~/lib/admin-queries";
import { Button, Card } from "@basaltac/ui";

/** Per-company tech footprint — the repos, public-facing sites, and hosted
 *  systems the weekly security audit covers. This page is the scan manifest's
 *  source of truth (GET /api/security/targets); clients.json is only the seed. */
export default function AdminTech() {
	const user = createMemo(() => getUserQuery(), { deferStream: true });
	const data = createMemo(() => getTechAssetsQuery(), { deferStream: true });
	const create = useAction(createTechAssetAction);
	const remove = useAction(deleteTechAssetAction);
	const toggleScan = useAction(toggleTechAssetScanAction);
	const importJson = useAction(importClientsJsonAction);
	const [msg, setMsg] = createSignal<string | null>(null);
	const [err, setErr] = createSignal<string | null>(null);
	const [companyFilter, setCompanyFilter] = createSignal("all");

	const grouped = createMemo(() => {
		const d = data();
		const byCompany = new Map<string, { name: string; assets: Array<(typeof d.assets)[number]["asset"]> }>();
		for (const r of d?.assets ?? []) {
			if (companyFilter() !== "all" && r.asset.companyId !== companyFilter()) continue;
			const g = byCompany.get(r.asset.companyId) ?? { name: r.companyName, assets: [] };
			g.assets.push(r.asset);
			byCompany.set(r.asset.companyId, g);
		}
		return [...byCompany.entries()];
	});

	async function run(fn: (fd: FormData) => Promise<{ error?: string; success?: string } | void>, fd: FormData) {
		setMsg(null);
		setErr(null);
		const result = await fn(fd);
		if (result?.error) setErr(result.error);
		if (result?.success) setMsg(result.success);
	}

	return (
		<Layout>
			<Title>Tech footprint</Title>
			<main class="mx-auto max-w-4xl px-4 py-10">
				<h1 class="text-2xl font-semibold">Tech footprint</h1>
				<p class="mt-2 text-sm opacity-70">
					Each client's declared exposure surface: repos, public-facing sites, hosted systems. The weekly security audit
					(Mondays) scans exactly this list and delivers the branded report to the client portal.
				</p>

				<div class="mt-4 flex flex-wrap items-center gap-2 text-sm">
					<span class="opacity-60">Company:</span>
					<select class="border rounded px-2 py-1 bg-transparent" value={companyFilter()} onChange={(e) => setCompanyFilter(e.currentTarget.value)}>
						<option value="all">All companies</option>
						<For each={data()?.companies ?? []}>{(c) => <option value={c.id}>{c.name}</option>}</For>
					</select>
					<Show when={!(data()?.assets ?? []).length}>
						<Button
							onClick={() => {
								const fd = new FormData();
								return run(importJson, fd);
							}}
						>
							Import clients.json
						</Button>
					</Show>
				</div>

				<Show when={msg()}>
					<p class="mt-3 text-sm text-green-600">{msg()}</p>
				</Show>
				<Show when={err()}>
					<p class="mt-3 text-sm text-red-600">{err()}</p>
				</Show>

				<For each={grouped()}>
					{([companyId, g]) => (
						<Card class="mt-6 p-5">
							<h2 class="font-semibold">{g.name}</h2>
							<div class="mt-3 divide-y">
								<For each={g.assets}>
									{(a) => (
										<div class="flex flex-wrap items-center gap-2 py-2 text-sm">
											<span class="rounded bg-black/5 dark:bg-white/10 px-1.5 py-0.5 text-xs uppercase tracking-wide">{a.kind}</span>
											<span class="font-mono">{a.name}</span>
											<Show when={a.kind === "site"}>
												<button
													class="text-xs underline opacity-70 hover:opacity-100"
													onClick={() => {
														const fd = new FormData();
														fd.set("asset_id", a.id);
														return run(toggleScan, fd);
													}}
												>
													{a.activeScan ? "active scan" : "passive"}
												</button>
											</Show>
											<Show when={a.cpe}>
												<span class="text-xs opacity-50">{a.cpe}</span>
											</Show>
											<Show when={a.notes}>
												<span class="text-xs opacity-50">{a.notes}</span>
											</Show>
											<button
												class="ml-auto text-xs text-red-600 underline"
												onClick={() => {
													const fd = new FormData();
													fd.set("asset_id", a.id);
													return run(remove, fd);
												}}
											>
												remove
											</button>
										</div>
									)}
								</For>
								<Show when={!g.assets.length}>
									<p class="py-2 text-sm opacity-60">No assets yet — add the first below.</p>
								</Show>
							</div>

							<form
								class="mt-4 flex flex-wrap items-end gap-2 text-sm"
								onSubmit={async (e) => {
									e.preventDefault();
									const fd = new FormData(e.currentTarget);
									await run(create, fd);
									(e.target as HTMLFormElement).reset();
								}}
							>
								<input type="hidden" name="company_id" value={companyId} />
								<select name="kind" class="border rounded px-2 py-1 bg-transparent" required>
									<option value="repo">repo</option>
									<option value="site">site</option>
									<option value="host">host</option>
								</select>
								<input name="name" placeholder="owner/repo · https://site · host label" class="border rounded px-2 py-1 bg-transparent min-w-56" required />
								<input name="cpe" placeholder="cpe (hosts)" class="border rounded px-2 py-1 bg-transparent w-44" />
								<label class="flex items-center gap-1 text-xs opacity-70">
									<input type="checkbox" name="active_scan" /> active scan
								</label>
								<Button type="submit">Add</Button>
							</form>
						</Card>
					)}
				</For>

				<Show when={!(data()?.assets ?? []).length && (data()?.companies ?? []).length}>
					<Card class="mt-6 p-5 text-sm opacity-80">
						<p>No tech assets yet. Use “Import clients.json” above to seed from the committed manifest.</p>
					</Card>
				</Show>
			</main>
		</Layout>
	);
}
