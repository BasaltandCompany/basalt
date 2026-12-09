import { test, expect } from "bun:test";
import { adminAllowlist } from "./admin-session";

test("adminAllowlist: comma-split, trim, lowercase; unset fails closed to empty", () => {
	process.env.ADMIN_EMAILS = "Collin@MadCactus.org , agent@basalt.ac";
	delete process.env.DEV_ADMIN_EMAIL;
	expect(adminAllowlist()).toEqual(["collin@madcactus.org", "agent@basalt.ac"]);
	delete process.env.ADMIN_EMAILS;
	delete process.env.DEV_ADMIN_EMAIL;
	expect(adminAllowlist()).toEqual([]);
	process.env.DEV_ADMIN_EMAIL = "admin@madcactus.org";
	expect(adminAllowlist()).toEqual(["admin@madcactus.org"]);
	delete process.env.DEV_ADMIN_EMAIL;
	// the dev fallback is dev-only: production denies when ADMIN_EMAILS is unset
	process.env.NODE_ENV = "production";
	process.env.DEV_ADMIN_EMAIL = "admin@madcactus.org";
	expect(adminAllowlist()).toEqual([]);
	process.env.NODE_ENV = "test";
	delete process.env.DEV_ADMIN_EMAIL;
});
