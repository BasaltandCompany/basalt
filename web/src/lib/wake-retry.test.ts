import { describe, expect, test } from "bun:test";
import { retryingSend } from "./wake-retry";

const res = (status: number) => new Response(null, { status });
const get = { method: "GET" } as RequestInit;
const post = { method: "POST", body: "{}" } as RequestInit;

describe("wake-retry", () => {
	test("retries a GET through a cold-boot 502", async () => {
		let calls = 0;
		const out = await retryingSend("/_server/x", get, () => {
			calls++;
			return Promise.resolve(res(calls === 1 ? 502 : 200));
		});
		expect(out.status).toBe(200);
		expect(calls).toBe(2);
	});

	test("retries a POST on 502 — proxy-level failure can't double-apply", async () => {
		let calls = 0;
		const out = await retryingSend("/_server/x", post, () => {
			calls++;
			return Promise.resolve(res(calls === 1 ? 502 : 200));
		});
		expect(out.status).toBe(200);
		expect(calls).toBe(2);
	});

	test("never retries an app-level 500", async () => {
		let calls = 0;
		const out = await retryingSend("/_server/x", post, () => {
			calls++;
			return Promise.resolve(res(500));
		});
		expect(out.status).toBe(500);
		expect(calls).toBe(1);
	});

	test("retries a GET after a network-level failure", async () => {
		let calls = 0;
		const out = await retryingSend("/_server/x", get, () => {
			calls++;
			if (calls === 1) return Promise.reject(new TypeError("Failed to fetch"));
			return Promise.resolve(res(200));
		});
		expect(out.status).toBe(200);
		expect(calls).toBe(2);
	});

	test("a dropped POST fails fast instead of risking a duplicate insert", async () => {
		let calls = 0;
		try {
			await retryingSend("/_server/x", post, () => {
				calls++;
				return Promise.reject(new TypeError("Failed to fetch"));
			});
			expect.unreachable();
		} catch (e) {
			expect(e).toBeInstanceOf(TypeError);
		}
		expect(calls).toBe(1);
	});
});
