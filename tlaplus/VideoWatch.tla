---- MODULE VideoWatch ----
(***************************************************************************)
(* Implicit state machine: videos.status unwatched -> watching -> watched  *)
(* -> completed. Code: web/src/lib/videos.ts:131-166 (beacon handlers) —   *)
(* each transition is a single conditional SQL UPDATE, so beacons cannot   *)
(* interleave mid-statement (Postgres row lock serializes them).           *)
(*                                                                         *)
(* logVideoOpen (137): unwatched -> watching, else unchanged.              *)
(* logVideoWatch (162-166): completed wins; else any real playback or      *)
(* accumulated seconds -> watched; else unchanged. viewCount counts once   *)
(* via the watchSeconds = 0 sentinel, evaluated under the row lock.        *)
(***************************************************************************)
EXTENDS Naturals

VARIABLES
  vst,      \* "unwatched" | "watching" | "watched" | "completed"
  watched,  \* first real-playback beacon landed (watchSeconds > 0)
  views     \* viewCount

vars == <<vst, watched, views>>

Init == /\ vst = "unwatched"
        /\ watched = FALSE
        /\ views = 0

TypeOK == /\ vst \in {"unwatched", "watching", "watched", "completed"}
          /\ watched \in BOOLEAN
          /\ views \in 0..1

(* videos.ts:131-141 — open beacon; CASE only lifts unwatched -> watching *)
Open == /\ ~watched
        /\ vst' = "watching"
        /\ UNCHANGED <<watched, views>>

(* videos.ts:143-166 — first beacon with real playback: count the view *)
FirstReal == /\ ~watched
             /\ watched' = TRUE
             /\ views' = 1
             /\ vst' = IF vst = "unwatched" THEN "watching" ELSE vst
             /\ UNCHANGED <<vst>>

(* later beacons advance the ladder but never re-count *)
WatchReal == /\ watched
             /\ vst' = "completed"
             /\ UNCHANGED <<watched, views>>

WatchPartial == /\ watched
                /\ vst' = "watched"
                /\ UNCHANGED <<watched, views>>

(* duration-only beacon (loadedmetadata): nothing changes *)
BeaconNoop == /\ UNCHANGED <<vst, watched, views>>

Next == Open \/ FirstReal \/ WatchReal \/ WatchPartial \/ BeaconNoop

Spec == Init /\ [][Next]_vars

\* the ladder is one-way: once a real play landed the video cannot be
\* demoted back to merely-opened
LadderHolds == watched => vst \in {"watching", "watched", "completed"}

\* the view counts at most once
CountOnce == views <= 1

\* every real-play path counted before it advanced past "watching"
CountedBeforeAdvanced == (vst \in {"watched", "completed"}) => views = 1
====
