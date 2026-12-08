// Brain cycle runner — startCycle lives here, NOT in the route file. Solid-start
// compiles each route method with ?pick=<METHOD>, which strips other exports from
// the module: a POST handler referencing a route-file export gets ReferenceError
// at runtime (prod /api/brain/cycle 500'd nightly for exactly this reason, found
// by local repro 2026-09-16).
import { and, eq, lte } from "drizzle-orm";
import { db } from "~/db";
import { brainJobs } from "~/db/schema";
import { runCycle } from "~/lib/brain/distill";

export async function startCycle(opts: {
	wait?: boolean;
	reprocessTranscripts?: boolean;
	slack: boolean;
}): Promise<{ id: string } | Record<string, unknown>> {
	// Reclaim crashed cycles: a running cycle job with no writes for 30 min is
	// dead (the partial unique index below would otherwise block every future
	// cycle until someone cleaned the row by hand).
	await db
		.update(brainJobs)
		.set({ status: "failed", error: "cycle stalled — reclaimed" })
		.where(
			and(
				eq(brainJobs.phase, "cycle"),
				eq(brainJobs.status, "running"),
				lte(brainJobs.updatedAt, new Date(Date.now() - 30 * 60_000)),
			),
		);

	// TLA+ BrainCycle.tla fix: the partial unique index
	// brain_jobs_one_running_cycle admits exactly one running cycle — a second
	// concurrent start (cron overlap, admin double-click) lands here, returns
	// the existing job's id, and the caller polls it like any other run.
	let job: { id: string } | undefined;
	try {
		[job] = await db
			.insert(brainJobs)
			.values({ phase: "cycle", status: "running", payload: { reprocessTranscripts: opts.reprocessTranscripts === true } })
			.returning({ id: brainJobs.id });
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		if (!msg.includes("brain_jobs_one_running_cycle")) throw e;
		const [existing] = await db
			.select({ id: brainJobs.id })
			.from(brainJobs)
			.where(and(eq(brainJobs.phase, "cycle"), eq(brainJobs.status, "running")))
			.limit(1);
		if (!existing) throw e; // lost a race against the reclaim — next trigger retries
		return { id: existing.id };
	}
	if (!job) throw new Error("cycle start failed");

	const run = async () => {
		try {
			const result = await runCycle({
				reprocessTranscripts: opts.reprocessTranscripts,
				slack: opts.slack,
			});
			await db
				.update(brainJobs)
				.set({ status: "done", payload: result, error: null })
				.where(eq(brainJobs.id, job.id));
		} catch (e) {
			await db
				.update(brainJobs)
				.set({ status: "failed", error: e instanceof Error ? e.message : String(e) })
				.where(eq(brainJobs.id, job.id));
		}
	};

	if (opts.wait) {
		await run();
		const [row] = await db.select().from(brainJobs).where(eq(brainJobs.id, job.id));
		return { ok: true, cycle: row?.payload ?? {} };
	}
	void run();
	return { id: job.id };
}
