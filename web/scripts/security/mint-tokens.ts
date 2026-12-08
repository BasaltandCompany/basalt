#!/usr/bin/env bun
// CI-only: mint a short-lived READ-ONLY installation token for every org the
// Basalt & Company PR Reviewer app is installed on, and write them to a JSON
// file. The workflow runs this in its own step so the long-lived app private
// key never enters the env of the scan step (which processes untrusted client
// repos). Output: [{"login":"Org","token":"ghs_..."}]
//   bun mint-tokens.ts --out /tmp/gh-tokens.json
import { createSign } from "node:crypto";
import fs from "node:fs/promises";

const outArg = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "";
const appId = process.env.GH_APP_ID;
const key = (process.env.GH_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
if (!outArg || !appId || !key) {
	console.error("usage: bun mint-tokens.ts --out <file>   (env: GH_APP_ID, GH_APP_PRIVATE_KEY)");
	process.exit(1);
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const claim = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
const signer = createSign("RSA-SHA256");
signer.update(claim);
const jwt = `${claim}.${signer.sign(key).toString("base64url")}`;
const H = { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };

const insts: { id: number; account?: { login?: string } }[] = [];
for (let page = 1; ; page++) {
	const res = await fetch(`https://api.github.com/app/installations?per_page=100&page=${page}`, { headers: H });
	if (!res.ok) {
		console.error(`installations fetch failed (HTTP ${res.status})`);
		process.exit(1);
	}
	const batch = (await res.json()) as typeof insts;
	insts.push(...batch);
	if (batch.length < 100) break;
}

	// Request only the read-only subset of permissions each installation has
	// actually been granted — GitHub 422s if you ask for permissions that are
	// still pending installation approval (e.g. security_events before approval).
	const rows: { login: string; token: string; expires_at?: string }[] = [];
	for (const inst of insts) {
		const login = inst.account?.login ?? `installation-${inst.id}`;
		const granted = (inst.permissions ?? {}) as Record<string, string>;
		const permissions: Record<string, string> = { metadata: "read" };
		for (const p of ["contents", "secret_scanning_alerts", "security_events"]) {
			if (granted[p]) permissions[p] = "read";
		}
		const res = await fetch(`https://api.github.com/app/installations/${inst.id}/access_tokens`, {
			method: "POST",
			headers: H,
			body: JSON.stringify({ permissions }),
		});
		if (!res.ok) {
			console.error(`token for ${login} failed (HTTP ${res.status}) — skipping`);
			continue;
		}
		const tk = (await res.json()) as { token?: string; expires_at?: string };
		if (tk.token) rows.push({ login, token: tk.token, expires_at: tk.expires_at });
}

await fs.writeFile(outArg, JSON.stringify(rows), { mode: 0o600 });
console.log(`minted ${rows.length} read-only installation token(s) -> ${outArg}`);
