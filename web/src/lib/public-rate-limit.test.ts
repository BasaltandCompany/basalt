// Pure-layer checks for the public rate limiter's IP extraction + window
// behavior (the db-free parts; endpoints are covered by live curl E2E).
import { describe, expect, test } from "bun:test";
import { clientIp, rateLimited } from "./public-rate-limit";

const req = (headers: Record<string, string>) => new Request("https://x.test", { headers });

describe("clientIp precedence", () => {
	test("fly-client-ip wins — the edge proxy overwrites client input", () => {
		expect(clientIp(req({ "fly-client-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9, 1.2.3.4" }))).toBe("1.2.3.4");
	});
	test("rightmost xff hop — leading hops are client-controlled", () => {
		expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 7.7.7.7, 10.0.0.3" }))).toBe("10.0.0.3");
	});
	test("no headers → unknown bucket", () => {
		expect(clientIp(req({}))).toBe("unknown");
	});
});

describe("rateLimited window", () => {
	test("allows the burst, then blocks the same ip", () => {
		const ip = `10.5.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;
		let blocked = false;
		for (let i = 0; i < 30; i++) if (rateLimited(ip)) blocked = true;
		expect(blocked).toBe(false); // 30/min window not yet exhausted
		expect(rateLimited(ip)).toBe(true); // 31st inside the window
	});
	test("distinct ips don't share a window", () => {
		expect(rateLimited("10.9.9.9")).toBe(false);
	});
});
