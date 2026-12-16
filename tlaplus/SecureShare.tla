---- MODULE SecureShare ----
(***************************************************************************)
(* Implicit state machine: secure_shares.status open <-> closed plus       *)
(* expiry. Code: web/src/db/schema.ts:1672 (default "open"),               *)
(* web/src/routes/api/secure-shares/[id].ts:55 (PATCH validates open|closed), *)
(* web/src/lib/drop-share.ts:16 (resolve requires status "open" AND not expired). *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  sharest,  \* "open" | "closed"
  expired

vars == <<sharest, expired>>

Init == /\ sharest = "open"
        /\ expired = FALSE

TypeOK == /\ sharest \in {"open", "closed"}
          /\ expired \in BOOLEAN

(* PATCH /api/secure-shares/:id — both directions allowed *)
Toggle == /\ sharest' = IF sharest = "open" THEN "closed" ELSE "open"
          /\ UNCHANGED expired

(* time passes *)
Expire == /\ expired' = TRUE
          /\ UNCHANGED sharest

(* lib/drop-share.ts:16 — the ONLY resolution path *)
Resolve == /\ sharest = "open"
           /\ ~expired
           /\ UNCHANGED <<sharest, expired>>

Next == Toggle \/ Expire \/ Resolve

Spec == Init /\ [][Next]_vars

\* Resolution only happens from a live share — enforced by Resolve's
\* precondition (drop-share.ts:16); nothing further to check.
====
