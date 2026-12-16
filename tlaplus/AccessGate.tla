---- MODULE AccessGate ----
(***************************************************************************)
(* Implicit state machine: the authz entry decision — who may reach which  *)
(* surface. Code:                                                          *)
(* web/src/lib/admin-session.ts (isAdminSession/requireAdmin — the gate    *)
(* reads app_metadata.role FRESH from the session on every decision, it is *)
(* never cached), web/src/lib/route-gates.test.ts (manifest enforcing the  *)
(* same rule over every admin RPC export), web/src/lib/queries.ts and      *)
(* web/src/lib/admin-queries.ts (per-export `await requireAdmin()`).       *)
(*                                                                         *)
(* Scope: surface-entry decisioning only. Row-level tenant scoping lives   *)
(* in per-query gates (portal getClient membership joins) and RLS —        *)
(* modeled there, not here. The ISS-181 bug class this model pins:         *)
(* trusting a bare session (or a cached role) for an admin surface. The    *)
(* invariant AdminAllowedMeansAdminRole fails the moment any surface       *)
(* allows admin access without a valid session AND app_metadata.role =     *)
(* "admin" — e.g. a role revoked mid-session while the cookie lives on.    *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  actor,    \* account class: "anon" | "client" | "admin"
  session,  \* GoTrue session: "none" | "valid"
  role,     \* app_metadata.role (service-role writable only): "none" | "client" | "admin"
  route,    \* surface requested: "public" | "admin" | "portal"
  outcome   \* the gate's decision for the current route: "allow" | "deny"

vars == <<actor, session, role, route, outcome>>

(* the gate decision — mirrors admin-session.ts, read fresh per request *)
Allows(r, s, rl) ==
  CASE r = "admin"  -> s = "valid" /\ rl = "admin"
  []    r = "portal" -> s = "valid" /\ rl = "client"
  []    OTHER        -> TRUE

Init ==
  /\ actor \in {"anon", "client", "admin"}
  /\ role = CASE actor = "admin"  -> "admin"
            []    actor = "client" -> "client"
            []    OTHER            -> "none"
  /\ session = "none"
  /\ route = "public"
  /\ outcome = "allow"

TypeOK ==
  /\ actor  \in {"anon", "client", "admin"}
  /\ session \in {"none", "valid"}
  /\ role   \in {"none", "client", "admin"}
  /\ route  \in {"public", "admin", "portal"}
  /\ outcome \in {"allow", "deny"}

(* the user's property. Only successful sign-in is modeled — a failed
   sign-in leaves session = "none", equivalent to SignOut here. *)
SignIn == /\ session = "none"
          /\ session' = "valid"
          /\ UNCHANGED <<actor, role, route, outcome>>

SignOut == /\ session' = "none"
           /\ outcome' = IF Allows(route, "none", role) THEN "allow" ELSE "deny"
           /\ UNCHANGED <<actor, role, route>>

(* dashboard/SQL flip of app_metadata.role — service-role only; users
   cannot self-edit app_metadata, so no user action changes role. *)
GrantRole == /\ role' = "admin"
             /\ outcome' = IF Allows(route, session, "admin") THEN "allow" ELSE "deny"
             /\ UNCHANGED <<actor, session, route>>

RevokeRole == /\ role' = "none"
              /\ outcome' = IF Allows(route, session, "none") THEN "allow" ELSE "deny"
              /\ UNCHANGED <<actor, session, route>>

(* any navigation / RPC hit: the gate re-derives the decision from the
   CURRENT session and role — never from a cached admin flag *)
Request(r) ==
  /\ route' = r
  /\ outcome' = IF Allows(r, session, role) THEN "allow" ELSE "deny"
  /\ UNCHANGED <<actor, session, role>>

Next ==
  \/ Request("public")
  \/ Request("admin")
  \/ Request("portal")
  \/ SignIn
  \/ SignOut
  \/ GrantRole
  \/ RevokeRole

Spec == Init /\ [][Next]_vars

(* ==== invariants ==== *)

AdminAllowedMeansAdminRole ==
  (route = "admin" /\ outcome = "allow") => (session = "valid" /\ role = "admin")

PortalAllowedMeansClient ==
  (route = "portal" /\ outcome = "allow") => (session = "valid" /\ role = "client")

(* a valid session never implies a role by itself — the bare-session trap *)
SessionAloneGrantsNothing ==
  (session = "valid" /\ role = "none" /\ route # "public") => outcome = "deny"

=============================================================================
