---- MODULE EmailOutbox ----
(***************************************************************************)
(* Implicit state machine: email_outbox.status draft|sending|sent|failed   *)
(* with the atomic claim + dispatch-token fix applied. Code:               *)
(* web/src/db/schema.ts (email_outbox.dispatch_token),                     *)
(* web/src/lib/email-outbox.ts (sendOutboxInner: conditional claim UPDATE  *)
(* scheduler tick: web/src/lib/scheduler.ts                                *)
(* ... WHERE status IN (draft, failed) AND gmail_message_id IS NULL;       *)
(* sent/failed writes guarded by dispatch_token), web/src/lib/             *)
(* scheduler.ts (stale reclaim clears the token, so a dead send's settle   *)
(* can never land; the tick only picks due ids — claim lives in the send). *)
(*                                                                         *)
(* Manual Send and the tick take the SAME claim: a double-clicked Send or  *)
(* a manual send racing the tick loses the claim and is skipped.           *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  status,        \* "draft" | "sending" | "sent" | "failed"
  claimed,       \* dispatch_token still matches an in-flight send
  hasGmailId,    \* gmail accepted a send and its id was persisted (F14)
  due,           \* sendAt set and due
  delivered      \* emails Gmail actually accepted AND settled on the row

vars == <<status, claimed, hasGmailId, due, delivered>>

Init == /\ status = "draft"
        /\ claimed = FALSE
        /\ hasGmailId = FALSE
        /\ due = TRUE
        /\ delivered = 0

TypeOK == /\ status \in {"draft", "sending", "sent", "failed"}
          /\ claimed \in BOOLEAN
          /\ hasGmailId \in BOOLEAN
          /\ due \in BOOLEAN
          /\ delivered \in 0..2

(* scheduleOutboxDraft (email-outbox.ts:116-118): refuses "sent" AND
   "sending" rows — rescheduling mid-send would clobber the in-flight send *)
Schedule == /\ status \in {"draft", "failed"}
            /\ status' = "draft"
            /\ due' = TRUE
            /\ UNCHANGED <<claimed, hasGmailId, delivered>>

(* sendOutboxInner claim — conditional UPDATE, re-checked under the row
   lock; losers match zero rows and return skipped *)
SendClaim == /\ ~claimed
             /\ status \in {"draft", "failed"}
             /\ ~hasGmailId
             /\ status' = "sending"
             /\ claimed' = TRUE
             /\ UNCHANGED <<hasGmailId, due, delivered>>

(* Gmail accepted: settle only lands while the token matches *)
GmailAccept == /\ claimed
               /\ delivered' = delivered + 1
               /\ claimed' = FALSE
               /\ status' = "sent"
               /\ hasGmailId' = TRUE
               /\ UNCHANGED <<due>>

(* Gmail rejected: the owned claim marks the row failed *)
GmailFail == /\ claimed
             /\ claimed' = FALSE
             /\ status' = "failed"
             /\ UNCHANGED <<hasGmailId, due, delivered>>

(* process died after Gmail accepted but before persisting — the F14
   reconciliation window: the claim dangles until stale reclaim clears it,
   and hasGmailId blocks any resend *)
CrashAfterGmailAccept == /\ claimed
                         /\ hasGmailId' = TRUE
                         /\ UNCHANGED <<status, claimed, due, delivered>>

(* scheduler.ts stale reclaim: sending rows older than 5 min are failed and
   the token cleared — an in-flight send's settle no longer matches and is
   dropped (it becomes a deliberate human retry at most, never a race) *)
StaleReclaim == /\ status = "sending"
                /\ status' = "failed"
                /\ claimed' = FALSE
                /\ UNCHANGED <<hasGmailId, due, delivered>>

Next == \/ Schedule
        \/ SendClaim
        \/ GmailAccept
        \/ GmailFail
        \/ CrashAfterGmailAccept
        \/ StaleReclaim

Spec == Init /\ [][Next]_vars

\* One outbox row settles at most one delivery: every accept requires a
\* live claim, and only the claim winner's write survives.
AtMostOneDelivery == delivered <= 1

\* claim ownership is consistent: a token only dangles on a sending row
ClaimOwnerConsistent == claimed => (status = "sending")

\* (F14: SendClaim's ~hasGmailId precondition is the no-resend guard — the
\* crash window above leaves the claim dangling until stale reclaim.)
====
