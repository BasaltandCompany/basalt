---- MODULE IssueStatus ----
(***************************************************************************)
(* Implicit state machine: issues.status backlog|todo|in_progress|         *)
(* in_review|done|canceled. TWO surfaces enforce DIFFERENT policies:       *)
(* - /api/tx (admin board drag): web/src/lib/sync/sync-server.ts:76-77     *)
(*   validates the vocabulary only — any status to any status.             *)
(* - brain MCP (agents): web/src/routes/api/brain-mcp.ts:860 documents done and   *)
(*   canceled as terminal; escaping them requires an explicit reopen=true  *)
(*   (MCP layer routes that back to todo).                                 *)
(* This model pins the MCP contract; the divergence is intentional (the    *)
(* board is the human path).                                               *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES ist, reopen, seenTerminal, exitedOK

vars == <<ist, reopen, seenTerminal, exitedOK>>

Init == /\ ist = "backlog"
        /\ reopen = FALSE
        /\ seenTerminal = FALSE
        /\ exitedOK = FALSE

TypeOK == /\ ist \in {"backlog", "todo", "in_progress", "in_review", "done", "canceled"}
          /\ reopen \in BOOLEAN
          /\ seenTerminal \in BOOLEAN
          /\ exitedOK \in BOOLEAN

(* board drags: unconstrained among the vocabulary (the human path) *)
BoardMove == /\ ist' \in {"backlog", "todo", "in_progress", "in_review", "done", "canceled"}
             /\ seenTerminal' = (seenTerminal \/ ist' \in {"done", "canceled"})
             /\ exitedOK' = (exitedOK \/ (seenTerminal /\ ist' \notin {"done", "canceled"}))
             /\ reopen' = FALSE

(* MCP normal move: the guard at brain-mcp.ts:860 — done/canceled are
   terminal for agents; the layer refuses any move out of them without
   reopen (modeled by keeping ist unchanged on such attempts) *)
McpNormal == /\ ist' \in (IF ist \in {"done", "canceled"} THEN {ist} ELSE {"todo", "in_progress", "in_review", "done", "canceled"})
             /\ seenTerminal' = (seenTerminal \/ ist' \in {"done", "canceled"})
             /\ exitedOK' = exitedOK
             /\ reopen' = FALSE

(* MCP reopen=true: the only agent escape from done/canceled, lands on todo *)
McpReopen == /\ ist \in {"done", "canceled"}
             /\ ist' = "todo"
             /\ seenTerminal' = TRUE
             /\ exitedOK' = TRUE
             /\ reopen' = FALSE

Next == BoardMove \/ McpNormal \/ McpReopen

Spec == Init /\ [][Next]_vars

\* agents can never leave a terminal state except through the explicit
\* reopen path (or the human board, which is a different surface)
TerminalOnlyExitsViaReopen == (seenTerminal /\ ist \notin {"done", "canceled"}) => exitedOK
====
