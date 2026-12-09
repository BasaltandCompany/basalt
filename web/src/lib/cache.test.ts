import { test } from "bun:test";
import assert from "node:assert/strict";
import { cached } from "./cache";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("caches the result for the ttl", async () => {
	let calls = 0;
	const run = () => cached("ttl", 50, async () => ++calls);
	await run();
	await run();
	await run();
	assert.equal(calls, 1);
	await sleep(60);
	await run();
	assert.equal(calls, 2);
});

test("dedupes concurrent in-flight calls", async () => {
	let calls = 0;
	const run = () =>
		cached("inflight", 60_000, async () => {
			calls++;
			await sleep(20);
			return "ok";
		});
	const [a, b, c] = await Promise.all([run(), run(), run()]);
	assert.equal(calls, 1);
	assert.deepEqual([a, b, c], ["ok", "ok", "ok"]);
});

test("a rejection is not cached — the next call retries", async () => {
	let calls = 0;
	const run = () =>
		cached("reject", 60_000, async () => {
			if (++calls === 1) throw new Error("transient");
			return "recovered";
		});
	await assert.rejects(run(), /transient/);
	assert.equal(await run(), "recovered");
	assert.equal(calls, 2);
});
