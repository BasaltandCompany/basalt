---- MODULE FunnelRun ----
(***************************************************************************)
(* Implicit state machines around funnel runs:                             *)
(* 1. funnel_runs.status open -> closed (terminal). Close:                 *)
(*    routes/api/funnels/runs/[id].ts:47 (sets status+closedAt). Guard:    *)
(*    items.ts:19 / pull-fmcsa.ts:17 reject mutations unless "open". No    *)
(*    reopen action exists ("reopen by creating a new run").               *)
(* 2. funnel_schedules enrichment day-claim (funnel-scheduler.ts:83-94):   *)
(*    lastEnrichAt stamps BEFORE the slow run; claim is a conditional       *)
(*    UPDATE with the guard re-checked in the outer WHERE (atomic).        *)
(* Code: web/src/lib/funnels.ts, web/src/lib/funnel-scheduler.ts           *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  runst,        \* "open" | "closed"
  enrichClaimed, \* today's enrichment budget claimed by some tick
  closedOnce,    \* a close happened (terminal)
  claims         \* total enrichment claims made

vars == <<runst, enrichClaimed, closedOnce, claims>>

Init == /\ runst = "open"
        /\ enrichClaimed = FALSE
        /\ closedOnce = FALSE
        /\ claims = 0

TypeOK == /\ runst \in {"open", "closed"}
          /\ enrichClaimed \in BOOLEAN
          /\ closedOnce \in BOOLEAN
          /\ claims \in 0..1

(* runs/[id].ts:47 *)
Close == /\ runst = "open"
         /\ runst' = "closed"
         /\ closedOnce' = TRUE
         /\ UNCHANGED <<enrichClaimed, claims>>

(* items/stages/schedule/pull-fmcsa routes — all guarded by status = "open" *)
Mutate == /\ runst = "open"
          /\ UNCHANGED <<runst, enrichClaimed, closedOnce, claims>>

(* funnel-scheduler.ts:89-94 — atomic conditional UPDATE claim *)
EnrichClaim == /\ runst = "open"
               /\ ~enrichClaimed
               /\ enrichClaimed' = TRUE
               /\ claims' = claims + 1
               /\ UNCHANGED <<runst, closedOnce>>

(* 24h passes; cutoff recomputed *)
DayRolls == /\ enrichClaimed' = FALSE
            /\ claims' = 0
            /\ UNCHANGED <<runst, closedOnce>>

Next == Close \/ Mutate \/ EnrichClaim \/ DayRolls

Spec == Init /\ [][Next]_vars

\* closed is terminal by design — no reopen path exists
ClosedStaysClosed == ~closedOnce \/ runst = "closed"

\* the day's enrichment budget is claimed at most once (atomic claim holds)
EnrichOncePerDay == claims <= 1
====
