---- MODULE AccessGate ----
(***************************************************************************)
(* Implicit state machine: the two authz entry decisions — ADMIN surfaces  *)
(* and the CLIENT PORTAL. They use DIFFERENT identity systems, so both are *)
(* modeled:                                                                *)
(*                                                                         *)
(* Admin: GoTrue session + app_metadata.role = "admin", read FRESH per     *)
(* decision (web/src/lib/admin-session.ts requireAdmin/isAdminSession;     *)
(* app_metadata is service-role writable only).                            *)
(*                                                                         *)
(* Portal: a client-session cookie + a client_members row with             *)
(* isActive = true — a MEMBERSHIP gate, NOT a role (web/src/lib/           *)
(* client-session.ts getClient(): verifyClientSession(cookie) then         *)
(* select ... where isActive = true; the route-gate manifest records the    *)
(* portal floors as getClient()). The model tracks membership state and    *)
(* its transitions instead of pretending a role covers it.                 *)
(*                                                                         *)
(* Every decision re-derives from the CURRENT session/membership/role —    *)
(* never a cached flag. Invariants pin the ISS-181 class on the admin      *)
(* side and the membership requirement on the portal side.                 *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  session,       \* GoTrue session (admin identity): "none" | "valid"
  portalSession, \* client-session cookie (portal identity): "none" | "valid"
  membership,    \* client_members row: "none" | "active" | "inactive"
  role,          \* app_metadata.role: "none" | "admin"
  route,         \* surface requested: "public" | "admin" | "portal"
  outcome        \* the gate's decision for the current route: "allow" | "deny"

vars == <<session, portalSession, membership, role, route, outcome>>

(* mirrors admin-session.ts + client-session.ts getClient(), read fresh *)
Allows(r, s, ps, m, rl) ==
  CASE r = "admin"  -> s = "valid" /\ rl = "admin"
  []    r = "portal" -> ps = "valid" /\ m = "active"
  []    OTHER        -> TRUE

Init ==
  /\ session = "none"
  /\ portalSession = "none"
  /\ membership \in {"none", "active", "inactive"}
  /\ role = "none"
  /\ route = "public"
  /\ outcome = "allow"

TypeOK ==
  /\ session \in {"none", "valid"}
  /\ portalSession \in {"none", "valid"}
  /\ membership \in {"none", "active", "inactive"}
  /\ role \in {"none", "admin"}
  /\ route \in {"public", "admin", "portal"}
  /\ outcome \in {"allow", "deny"}

(* every action recomputes outcome from the CURRENT state — the gate is a
   fresh read per decision, never a sticky grant *)

SignIn == /\ session = "none"
          /\ session' = "valid"
          /\ outcome' = IF Allows(route, "valid", portalSession, membership, role) THEN "allow" ELSE "deny"
          /\ UNCHANGED <<portalSession, membership, role, route>>

SignOut == /\ session' = "none"
           /\ outcome' = IF Allows(route, "none", portalSession, membership, role) THEN "allow" ELSE "deny"
           /\ UNCHANGED <<portalSession, membership, role, route>>

GrantRole == /\ role' = "admin"
             /\ outcome' = IF Allows(route, session, portalSession, membership, "admin") THEN "allow" ELSE "deny"
             /\ UNCHANGED <<session, portalSession, membership, route>>

RevokeRole == /\ role' = "none"
              /\ outcome' = IF Allows(route, session, portalSession, membership, "none") THEN "allow" ELSE "deny"
              /\ UNCHANGED <<session, portalSession, membership, route>>

(* membership lifecycle — client_members rows (admin-side management):
   invite creates an active member; isActive flips both ways *)
InviteMember == /\ membership = "none"
                /\ membership' = "active"
                /\ outcome' = IF Allows(route, session, portalSession, "active", role) THEN "allow" ELSE "deny"
                /\ UNCHANGED <<session, portalSession, role, route>>

ActivateMember == /\ membership = "inactive"
                  /\ membership' = "active"
                  /\ outcome' = IF Allows(route, session, portalSession, "active", role) THEN "allow" ELSE "deny"
                  /\ UNCHANGED <<session, portalSession, role, route>>

DeactivateMember == /\ membership = "active"
                    /\ membership' = "inactive"
                    /\ outcome' = IF Allows(route, session, portalSession, "inactive", role) THEN "allow" ELSE "deny"
                    /\ UNCHANGED <<session, portalSession, role, route>>

RemoveMember == /\ membership' = "none"
                /\ portalSession' = "none"  \* member identity is the member row
                /\ outcome' = IF Allows(route, session, "none", "none", role) THEN "allow" ELSE "deny"
                /\ UNCHANGED <<session, role, route>>

(* portal login: verifyClientSession issues the cookie only for an ACTIVE
   member — the model guards the transition on membership *)
ClientSignIn == /\ portalSession = "none"
                /\ membership = "active"
                /\ portalSession' = "valid"
                /\ outcome' = IF Allows(route, session, "valid", membership, role) THEN "allow" ELSE "deny"
                /\ UNCHANGED <<session, membership, role, route>>

ClientSignOut == /\ portalSession' = "none"
                 /\ outcome' = IF Allows(route, session, "none", membership, role) THEN "allow" ELSE "deny"
                 /\ UNCHANGED <<session, membership, role, route>>

(* any navigation / RPC hit: re-derive from CURRENT state *)
Request(r) ==
  /\ route' = r
  /\ outcome' = IF Allows(r, session, portalSession, membership, role) THEN "allow" ELSE "deny"
  /\ UNCHANGED <<session, portalSession, membership, role>>

Next ==
  \/ Request("public")
  \/ Request("admin")
  \/ Request("portal")
  \/ SignIn
  \/ SignOut
  \/ GrantRole
  \/ RevokeRole
  \/ InviteMember
  \/ ActivateMember
  \/ DeactivateMember
  \/ RemoveMember
  \/ ClientSignIn
  \/ ClientSignOut

Spec == Init /\ [][Next]_vars

(* ==== invariants ==== *)

AdminAllowedMeansAdminRole ==
  (route = "admin" /\ outcome = "allow") => (session = "valid" /\ role = "admin")

PortalAllowedMeansActiveMember ==
  (route = "portal" /\ outcome = "allow") => (portalSession = "valid" /\ membership = "active")

(* a bare identity never grants a privileged surface — the ISS-181 trap *)
BareSessionGrantsNothing ==
  (session = "valid" /\ role = "none" /\ route = "admin") => outcome = "deny"

PortalCookieWithoutMembershipGrantsNothing ==
  (portalSession = "valid" /\ membership # "active" /\ route = "portal") => outcome = "deny"

=============================================================================
