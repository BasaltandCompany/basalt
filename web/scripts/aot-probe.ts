// Compiled into its own tiny AOT exe by `bun run probe:aot`; proves pdfkit's
// runtime .afm reads, loro's wasm, embedded font assets, and the wreq-js NAPI
// addon all survive compilation. Same --asset flags as the server compile.
import { statSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { loroFromSnapshot, loroSnapshotB64 } from "../src/lib/crdt-text";

// 1. embedded font asset through the same import.meta.dirname math the route uses
const font = path.join(import.meta.dir, "..", "src/routes/api/fonts/PlayfairDisplay.ttf");
const fontOk = statSync(font).size > 1000;
console.log(fontOk ? "FONT_OK" : "FONT_FAIL");

// 2. pdfkit Helvetica .afm metrics (runtime fs read via __dirname)
const doc = new PDFDocument({ size: "LETTER", margin: 0 });
const w = doc.widthOfString("Hello");
const pdfOk = w > 0;
console.log(pdfOk ? `PDFKIT_OK width=${w}` : "PDFKIT_FAIL");

// 3. loro-crdt wasm roundtrip through our own wrapper
const a = loroFromSnapshot(null);
a.text.insert(0, "hello");
a.doc.commit();
const back = loroFromSnapshot(loroSnapshotB64(a.doc));
const loroOk = back.text.toString() === "hello";
console.log(loroOk ? "LORO_OK" : "LORO_FAIL");

// 4. wreq-js NAPI addon loads (importyeti scraper). Gates the build: if the
// addon can't load inside the AOT exe, the scraper breaks in prod — fail here,
// at build time, not silently in production.
let wreqOk = false;
let wreqErr = "";
try {
	const f = (await import("wreq-js")).fetch;
	wreqOk = typeof f === "function";
	if (!wreqOk) wreqErr = "no fetch export";
} catch (e) {
	wreqErr = e instanceof Error ? e.message : String(e);
}
console.log(wreqOk ? "WREQ_OK" : `WREQ_FAIL ${wreqErr}`);
// 5. outbound TLS through the runner's trust store (report only — a network
// flake must not gate builds). Verified manually inside the container.
try {
	const res = await fetch("https://api.github.com/zen", {
		signal: AbortSignal.timeout(5000),
	});
	console.log(res.ok ? "TLS_OK" : `TLS_FAIL http ${res.status}`);
} catch (e) {
	console.log(`TLS_FAIL ${e instanceof Error ? e.message : e}`);
}

process.exit(fontOk && pdfOk && loroOk && wreqOk ? 0 : 1);
