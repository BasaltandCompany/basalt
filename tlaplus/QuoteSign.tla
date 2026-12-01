---- MODULE QuoteSign ----
(***************************************************************************)
(* Implicit state machine: quotes.status draft|sent|accepted, with the     *)
(* transaction + row-lock fix applied. Code: web/src/lib/client-queries.ts *)
(* signQuoteAction — the sign path now runs inside db.transaction with      *)
(* SELECT ... FOR UPDATE on the quote row, so concurrent signers serialize: *)
(* the second reader sees "accepted" and gets a clean error instead of      *)
(* racing the signature/version inserts. quote_signatures now has a unique  *)
(* (quote_id, member_id) index as the backstop (schema.ts).                 *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

VARIABLES
  qst,           \* "draft" | "sent" | "accepted"
  ver,           \* max committed quote_versions.version
  committedVers, \* versions already written (unique index)
  sigs           \* quote_signatures rows for this quote

vars == <<qst, ver, committedVers, sigs>>

Init == /\ qst = "sent"          \* admin already sent (v1 snapshot committed)
        /\ ver = 1
        /\ committedVers = {1}
        /\ sigs = 0

TypeOK == /\ qst \in {"draft", "sent", "accepted"}
          /\ ver \in 1..3
          /\ committedVers \subseteq {1, 2, 3}
          /\ sigs \in 0..2

(* signQuoteAction under FOR UPDATE: the whole read-check-sign sequence is
   atomic per signer. Signer A and Signer B are two members (or two clicks
   of the same member, serialized by the row lock). *)
SignA == /\ qst = "sent"
         /\ ver < 3
         /\ qst' = "accepted"
         /\ ver' = ver + 1
         /\ committedVers' = committedVers \union {ver + 1}
         /\ sigs' = sigs + 1

SignB == /\ qst = "sent"
         /\ ver < 3
         /\ qst' = "accepted"
         /\ ver' = ver + 1
         /\ committedVers' = committedVers \union {ver + 1}
         /\ sigs' = sigs + 1

(* admin revise-and-resend snapshots a new version (admin-queries.ts:1868) *)
AdminResend == /\ qst = "sent"
               /\ ver < 3
               /\ qst' = "sent"
               /\ ver' = ver + 1
               /\ committedVers' = committedVers \union {ver + 1}
               /\ UNCHANGED sigs

Next == SignA \/ SignB \/ AdminResend

Spec == Init /\ [][Next]_vars

\* One quote accepts exactly one signature: the second serialized signer
\* reads status = accepted and never reaches the insert.
OneSignaturePerQuote == sigs <= 1

\* versions advance one at a time and never exceed the committed max
VersionsUnique == committedVers \subseteq 1..ver
====
