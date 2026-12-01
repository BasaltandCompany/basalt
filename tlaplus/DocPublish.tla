---- MODULE DocPublish ----
(***************************************************************************)
(* Implicit state machine: docs.status final|scheduled|publishing|         *)
(* published|failed, with the dispatch-token fix applied. Code:            *)
(* web/src/db/schema.ts (docs.dispatch_token), web/src/lib/docs.ts         *)
(* (scheduleDoc/unscheduleDoc refuse "publishing"), web/src/lib/           *)
(* scheduler.ts (token claim; completion/failure writes guarded by status  *)
(* = publishing AND dispatch_token = token; stale reclaim clears the       *)
(* token, invalidating any dead dispatch's write).                         *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  status,        \* "final" | "scheduled" | "publishing" | "published" | "failed"
  claimed,       \* dispatch_token still matches an in-flight dispatch
  dispatchers,   \* publishDoc calls in flight (owned or neutralized)
  unscheduled    \* human pulled the doc back and nothing re-queued it

vars == <<status, claimed, dispatchers, unscheduled>>

Init == /\ status = "scheduled"
        /\ claimed = FALSE
        /\ dispatchers = 0
        /\ unscheduled = FALSE

TypeOK == /\ status \in {"final", "scheduled", "publishing", "published", "failed"}
          /\ claimed \in BOOLEAN
          /\ dispatchers \in 0..2
          /\ unscheduled \in BOOLEAN

(* docs.ts scheduleDoc — any status EXCEPT publishing; clears stale tokens *)
HumanSchedule == /\ status # "publishing"
                 /\ status' = "scheduled"
                 /\ unscheduled' = FALSE
                 /\ UNCHANGED <<claimed, dispatchers>>

(* docs.ts unscheduleDoc — same publishing guard *)
HumanUnschedule == /\ status # "publishing"
                   /\ status' = "final"
                   /\ unscheduled' = TRUE
                   /\ UNCHANGED <<claimed, dispatchers>>

(* docs.ts setPublishState — only "publishing" is refused *)
HumanSetFinal == /\ status # "publishing"
                 /\ status' = "final"
                 /\ unscheduled' = TRUE
                 /\ UNCHANGED <<claimed, dispatchers>>

HumanSetPublished == /\ status # "publishing"
                     /\ status' = "published"
                     /\ unscheduled' = FALSE
                     /\ UNCHANGED <<claimed, dispatchers>>

(* scheduler.ts claim — atomic, outer status guard, stamps dispatch_token *)
TickClaim == /\ status = "scheduled"
             /\ ~claimed
             /\ dispatchers < 2
             /\ status' = "publishing"
             /\ claimed' = TRUE
             /\ dispatchers' = dispatchers + 1
             /\ UNCHANGED unscheduled

(* scheduler.ts completion — guarded by status = publishing AND token match *)
PublishOK == /\ claimed
             /\ dispatchers > 0
             /\ dispatchers' = dispatchers - 1
             /\ claimed' = FALSE
             /\ status' = "published"
             /\ UNCHANGED unscheduled

PublishFail == /\ claimed
               /\ dispatchers > 0
               /\ dispatchers' = dispatchers - 1
               /\ claimed' = FALSE
               /\ status' = "failed"
               /\ UNCHANGED unscheduled

(* scheduler.ts stale reclaim — publishing rows older than 5 min are failed
   and the token cleared: the in-flight call still hits LinkedIn/Resend, but
   its DB write no longer matches and is dropped *)
StaleReclaim == /\ status = "publishing"
                /\ claimed' = FALSE
                /\ status' = "failed"
                /\ UNCHANGED <<dispatchers, unscheduled>>

(* a neutralized dead dispatch returning: no write lands *)
CancelComplete == /\ ~claimed
                  /\ dispatchers > 0
                  /\ dispatchers' = dispatchers - 1
                  /\ UNCHANGED <<status, claimed, unscheduled>>

Next == \/ HumanSchedule
        \/ HumanUnschedule
        \/ HumanSetFinal
        \/ HumanSetPublished
        \/ TickClaim
        \/ PublishOK
        \/ PublishFail
        \/ StaleReclaim
        \/ CancelComplete

Spec == Init /\ [][Next]_vars

\* If the human pulled the doc back, no dispatch outcome may (re-)publish it.
\* This was violated before the token guard: PublishOK wrote by id alone.
UnscheduledStaysUnpublished == unscheduled => status # "published"

\* claim ownership is always consistent: a token only exists while the row
\* is mid-dispatch, and reclaim/human writes never leave it dangling
ClaimOwnerConsistent == (claimed => (status = "publishing" /\ dispatchers >= 1))

\* (PublishOK's `claimed` precondition IS the token guard: once reclaimed, a
\* dead dispatch has no write left to race with.)
====
