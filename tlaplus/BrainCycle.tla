---- MODULE BrainCycle ----
(***************************************************************************)
(* Implicit state machine: brain_jobs.status (cycle phase). Code:          *)
(* web/src/lib/brain/cycle-runner.ts (startCycle), schema.ts:1144          *)
(* brain_job_status pending|running|done|failed.                           *)
(*                                                                         *)
(* startCycle INSERTs a job directly as "running" and fires runCycle() in  *)
(* the background. There is no claim, no dedup, no max-one-running check:  *)
(* two cron triggers (Supabase cron + Fly ticker + admin button) can each  *)
(* start a cycle concurrently.                                             *)
(***************************************************************************)
EXTENDS Naturals

MAX_STARTS == 3

VARIABLES
  running,   \* cycles currently executing runCycle()
  done,
  failed,
  started    \* job rows created

vars == <<running, done, failed, started>>

Init == /\ running = 0
        /\ done = 0
        /\ failed = 0
        /\ started = 0

TypeOK == /\ running \in 0..MAX_STARTS
          /\ done \in 0..MAX_STARTS
          /\ failed \in 0..MAX_STARTS
          /\ started \in 0..MAX_STARTS

(* cycle-runner.ts with the brain_jobs_one_running_cycle partial unique
 * index applied: StartCycle can only fire while nothing is running (the
 * second concurrent start hits the index and returns the existing id),
 * and a crashed cycle is reclaimed as failed after 30 min, freeing the
 * slot. *)
StartCycle == /\ running = 0
              /\ started < MAX_STARTS
              /\ started' = started + 1
              /\ running' = running + 1
              /\ UNCHANGED <<done, failed>>

(* cycle-runner.ts reclaim: running jobs with no writes for 30 min are
   failed, freeing the unique-index slot *)
ReclaimStalled == /\ running = 1
                  /\ running' = 0
                  /\ failed' = failed + 1
                  /\ UNCHANGED <<done, started>>

FinishOK == /\ running > 0
            /\ running' = running - 1
            /\ done' = done + 1
            /\ UNCHANGED <<started, failed>>

FinishFail == /\ running > 0
              /\ running' = running - 1
              /\ failed' = failed + 1
              /\ UNCHANGED <<started, done>>

Next == StartCycle \/ ReclaimStalled \/ FinishOK \/ FinishFail

Spec == Init /\ [][Next]_vars

\* One brain at a time: concurrent cycles double-burn the LLM budget and
\* double-post Slack digests for the same period.
AtMostOneConcurrentCycle == running <= 1
====
