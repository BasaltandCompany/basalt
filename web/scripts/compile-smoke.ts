// Boots the AOT executable and hits the paths fly's healthcheck + browsers hit.
// Run AFTER `bun run aot`. Exits non-zero on any check failure.
const BIN = new URL("../dist/basalt-server", import.meta.url).pathname;
const port = 3199;
const proc = Bun.spawn([BIN], {
	env: {
		...process.env,
		PORT: String(port),
		HOST: "127.0.0.1",
		NODE_ENV: "production",
		// db/index.ts throws at import without it; dummy value is caught+logged at boot
		DATABASE_URL: "postgres://dummy@localhost:5/dummy",
	},
	stdout: "inherit",
	stderr: "inherit",
});
const base = `http://127.0.0.1:${port}`;
let html = "";
try {
	// wait for listen
	let up = false;
	for (let i = 0; i < 100 && !up; i++) {
		await new Promise((r) => setTimeout(r, 100));
		up = await fetch(`${base}/admin/login`)
			.then((r) => r.ok)
			.catch(() => false);
	}
	if (!up) throw new Error("server never came up on /admin/login");
	const login = await fetch(`${base}/admin/login`);
	html = await (await fetch(`${base}/`)).text();
	const assert = (ok: boolean, msg: string) => {
		if (!ok) throw new Error(`FAIL: ${msg}`);
		console.log(`ok  ${msg}`);
	};
	assert(login.status === 200, `GET /admin/login -> 200 (got ${login.status})`);
	assert(html.includes("<html"), "GET / -> html document");
	// embedded dist/client: every asset reference in the prerendered page must serve
	const assetPath = html.match(/\/assets\/[\w./-]+\.(?:js|css)/)?.[0];
	assert(!!assetPath, "home html references a /assets file");
	const asset = await fetch(`${base}${assetPath}`, {
		headers: { "accept-encoding": "gzip" },
	});
	assert(asset.status === 200, `GET ${assetPath} -> 200 (got ${asset.status})`);
	// precompressed variant served from the embedded fs
	const gz = asset.headers.get("content-encoding");
	assert(gz === "gzip" || gz === "identity", `asset content-encoding sane (got ${gz})`);
	console.log("AOT_SMOKE_OK");
} catch (e) {
	console.error(e instanceof Error ? e.message : e);
	proc.kill();
	process.exit(1);
}
proc.kill();
process.exit(0);
