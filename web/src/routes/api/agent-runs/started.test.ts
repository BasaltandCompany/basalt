import { describe, expect, mock, test } from "bun:test";
import { issues, deliverables } from "~/db/schema";

// Fluent-enough fake db: records which table each query touched and returns
// per-test-configured rows (same pattern as outreach/candidates.test.ts).
const state: { movedRows: { id: string }[]; existsRows: { id: string }[]; updatedTable?: unknown } = { movedRows: [], existsRows: [] };
const db = {
	update: (table: unknown) => ({
		set: () => ({
			where: () => ({
				returning: async () => { state.updatedTable = table; return state.movedRows; },
			}),
		}),
	}),
	select: () => ({
		from: () => ({
			where: () => ({
				limit: async () => state.existsRows,
			}),
		}),
	}),
};
mock.module("~/db", () => ({ db }));
mock.module("~/lib/admin-api", () => ({ isAdminApiKey: async () => true, json: (body: unknown, status = 200) => Response.json(body, { status }) }));
const { POST } = await import("./started");

const UUID = "41423752-676f-4000-8000-000000000001";

function post(body: unknown) {
	return POST({ request: new Request("https://basalt.ac/api/agent-runs/started", { method: "POST", body: JSON.stringify(body) }) } as Parameters<typeof POST>[0])
		.then(async (res: Response) => ({ status: res.status, data: await res.json() }));
}

describe("POST /api/agent-runs/started", () => {
	test("moves a pre-work issue → 200 moved:1", async () => {
		state.movedRows = [{ id: UUID }]; state.existsRows = []; state.updatedTable = undefined;
		const res = await post({ kind: "issue", id: UUID });
		expect(res).toEqual({ status: 200, data: { ok: true, moved: 1 } });
		expect(state.updatedTable).toBe(issues);
	});

	test("moves a planned deliverable → 200 moved:1", async () => {
		state.movedRows = [{ id: UUID }];
		const res = await post({ kind: "deliverable", id: UUID });
		expect(res.data).toEqual({ ok: true, moved: 1 });
		expect(state.updatedTable).toBe(deliverables);
	});

	test("exists but already past pre-work states → 200 moved:0", async () => {
		state.movedRows = []; state.existsRows = [{ id: UUID }];
		const res = await post({ kind: "issue", id: UUID });
		expect(res).toEqual({ status: 200, data: { ok: true, moved: 0 } });
	});

	test("unknown id → 404 (distinct from moved:0)", async () => {
		state.movedRows = []; state.existsRows = [];
		const res = await post({ kind: "issue", id: "41423752-676f-4000-8000-0000000000ff" });
		expect(res).toEqual({ status: 404, data: { error: "Target not found" } });
	});

	test("wrong kind, invalid uuid, oversized id → 400 before any query", async () => {
		state.movedRows = [{ id: UUID }]; state.updatedTable = undefined;
		expect((await post({ kind: "project", id: UUID })).status).toBe(400);
		expect((await post({ kind: "issue", id: "not-a-uuid" })).status).toBe(400);
		expect((await post({ kind: "issue", id: `${UUID}-junk` })).status).toBe(400);
		expect(state.updatedTable).toBeUndefined();
	});
});

test("array body → 400 (positional destructuring must not pass validation)", async () => {
	state.movedRows = [{ id: UUID }]; state.updatedTable = undefined;
	expect((await post(["issue", UUID])).status).toBe(400);
	expect(state.updatedTable).toBeUndefined();
});
