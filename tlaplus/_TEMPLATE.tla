---- MODULE _TEMPLATE ----
(***************************************************************************)
(* One implicit state machine per model. Copy me:                          *)
(*   cp tlaplus/_TEMPLATE.tla tlaplus/<Name>.tla                           *)
(*   cp tlaplus/_TEMPLATE.cfg tlaplus/<Name>.cfg                           *)
(* Then: rename the MODULE to <Name>, mirror the real transitions, cite    *)
(* the mirrored source with a `Code: web/src/...` line in this header,     *)
(* add new stateful sources to tlaplus/stateful-sources.txt, and check:    *)
(*   npx everystate@0.4.3 tlaplus/<Name>.tla                               *)
(* Conjunction bullets MUST align at the same column as the first /\ —     *)
(* deeper indentation silently attaches them to the previous expression.   *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  state   \* the machine's status field, e.g. "draft" | "sent" | "done"

vars == <<state>>

Init == /\ state = "draft"

TypeOK == /\ state \in {"draft", "sent", "done"}

(* one Action per transition in the code; cite file:line in a comment *)
Advance == /\ state = "draft"
           /\ state' = "sent"

Next == \/ Advance
        \* terminal states have no out-edges; CHECK_DEADLOCK FALSE allows that

Spec == Init /\ [][Next]_vars

=============================================================================
