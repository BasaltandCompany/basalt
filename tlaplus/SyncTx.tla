---- MODULE SyncTx ----
(***************************************************************************)
(* Implicit state machine: the admin tx queue — TxStatus pending ->        *)
(* synced | failed, with durable replay. Code:                             *)
(* web/src/lib/sync/transactions.ts (transact/drain/settle/bootSyncQueue), *)
(* web/src/routes/api/tx.ts (one db.transaction, blind-set ops).           *)
(*                                                                         *)
(* Ops are idempotent by construction (set values / upsert-by-uuid /       *)
(* delete-if-exists), so a lost ack cannot double-apply on replay. A       *)
(* failed tx reverts the pool to the `from` values; guards + next poll     *)
(* heal the view. The server applies sets blindly (validateTx checks       *)
(* vocabulary only — it does NOT compare `from`), so two admins writing    *)
(* the same field is last-write-wins on the server.                        *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  txst,     \* "pending" | "synced" | "failed"
  pool,     \* what the UI shows: "old" | "mine" | "remote"
  server,   \* server row field: "old" | "mine" | "remote"
  applied,  \* this tx was applied server-side at least once (idempotent)
  inflight  \* a POST /api/tx batch is in flight

vars == <<txst, pool, server, applied, inflight>>

Init == /\ txst = "pending"   \* optimistic apply already happened: pool shows mine
        /\ pool = "mine"
        /\ server = "old"
        /\ applied = FALSE
        /\ inflight = FALSE

TypeOK == /\ txst \in {"pending", "synced", "failed"}
          /\ pool \in {"old", "mine", "remote"}
          /\ server \in {"old", "mine", "remote"}
          /\ applied \in BOOLEAN
          /\ inflight \in BOOLEAN

(* transactions.ts drain() — POST batch *)
Send == /\ txst = "pending"
        /\ ~inflight
        /\ inflight' = TRUE
        /\ UNCHANGED <<txst, pool, server, applied>>

(* network down / endpoint error: batch stays queued, retried on backoff *)
NetFail == /\ inflight
           /\ ~applied
           /\ inflight' = FALSE
           /\ UNCHANGED <<txst, pool, server, applied>>

(* /api/tx applies the batch — blind set, idempotent under replay *)
ServerApply == /\ inflight
               /\ applied' = TRUE
               /\ server' = "mine"
               /\ UNCHANGED <<txst, pool, applied>>

(* settle(tx, true) *)
AckOK == /\ inflight
         /\ applied
         /\ txst' = "synced"
         /\ inflight' = FALSE
         /\ UNCHANGED <<pool, server, applied>>

(* server rejected the tx (validation): settle(tx, false) reverts the pool *)
AckReject == /\ inflight
             /\ ~applied
             /\ txst' = "failed"
             /\ inflight' = FALSE
             /\ pool' = "old"
             /\ UNCHANGED <<server, applied>>

(* tab closed before the ack came back *)
Crash == /\ inflight
         /\ inflight' = FALSE
         /\ UNCHANGED <<txst, pool, server, applied>>

(* bootSyncQueue: txApplied(poolRow, tx) — fresh seed shows the server
   value; if the tx is already applied it settles synced WITHOUT resending *)
BootSettle == /\ txst = "pending"
              /\ applied
              /\ pool' = "mine"
              /\ txst' = "synced"
              /\ UNCHANGED <<server, applied, inflight>>

(* another admin edits the field while our tx is unsettled; the field guard
   keeps the pool showing "mine" (merge.ts) *)
RemoteChange == /\ server = "old"
                /\ server' = "remote"
                /\ UNCHANGED <<txst, pool, applied, inflight>>

(* failed tx: guards settle, next poll shows the server value — self-heal *)
PollAfterFail == /\ txst = "failed"
                 /\ server # "old"
                 /\ pool' = "remote"
                 /\ UNCHANGED <<txst, server, applied, inflight>>

Next == \/ Send \/ NetFail \/ ServerApply \/ AckOK \/ AckReject
        \/ Crash \/ BootSettle \/ RemoteChange \/ PollAfterFail

Spec == Init /\ [][Next]_vars

\* An ack of success must mean the server actually has the change.
SyncedImpliesApplied == txst = "synced" => applied

\* Once applied, the value stays until a legitimately different write.
AppliedSticks == applied => server # "old"

\* A rejected tx reverts to a value consistent with some server state —
\* never to "mine" (which would fake a committed edit).
FailedViewIsNotMine == txst = "failed" => pool # "mine"
====
