# gbrain vs the company brain — where each pattern belongs in the tool surface

Research note written 2026-12-10 during ISS-180, at Collin's ask: the company brain is modeled on [garrytan/gbrain](https://github.com/garrytan/gbrain), so its verified design should tell us **where the brain should and should not be used across the tool space**. Sources: gbrain README, `docs/guides/memory-boundaries.md`, and the gbrain-evals summaries.

## What gbrain is, verified

Persistent, **cited** memory over plain Markdown: agents ingest and maintain material, retrieve it across sessions with source citations, and flag gaps. Postgres/PGLite is only an index; the Markdown files are the record. Verified wins: personal-notes Q&A (+54–72pp vs no-retrieval), multi-session recall (94.9% LongMemEval-S), 10M-token chat logs at ~2.8× lower cost than grep+read, role-scoped permissions, planted-false-claim defense.

## Where it should be used (and basalt follows)

| gbrain principle | Company-brain application |
|---|---|
| **Context follows the entity** (Alice → Acme → past meetings traversal) | The brain rides the object the agent was already pulling: `get_company`/`get_contact`/`get_project`/`get_prospect`/`get_deliverable` return the distilled brief + facts (+ open loops for companies) in the same call. Shipped in this PR. |
| **Durable facts with provenance; "recall before the brief"** | `query`/`get_entity` before client-facing work — now stated in the tool description and server instructions, with example probes. |
| **Open loops are the killer recall target** ("no recorded reply", "due May 1") | `brain_open_loops` (unanswered-inbound detection) rides `get_company` and appears in `query`. |
| **Hybrid ranking: BM25 keyword + vector fused (RRF), recency as a separate optional signal** | Our `search.ts` already fuses FTS + pgvector, but the ASPTR-233 audit showed off-topic chunks with no cutoff and no recency handling — this is the known gap (see "parked" below). |
| **Multi-session recall / long-document handling** | The direct analog: **Pi agent chats**. gbrain captures harness sessions as archived pages and extracts nothing by default. We currently ingest email, meetings, members, prospects, campaigns, Slack — but **not Pi sessions** (`agent_runs` stores metadata only). This is the biggest missing source. |
| **Writes never wait on an LLM; extraction is a queued job** | Matches our ingest/distill split; keep it. |

## Where it should NOT be used (and we should not pretend otherwise)

| gbrain boundary | What it means for our tools |
|---|---|
| **Not a live-world source of truth; empty search ≠ absence; verify against cited sources** | Brain payloads are context, not proof. Descriptions should never promise current state; the `query` freshness field stays. |
| **Chronology & summarization lose to plain files** (−12.9/−14.6pp on BEAM-10M) | Don't route "summarize this thread" or "what happened in order" questions to the brain — `search_workspace` and `get_email` are the right tools. Keep the brain for distilled/recall questions only. |
| **Window-sized chats: pasting wins** (−15.9pp on LoCoMo10) | Don't paste whole conversations into context when one session fits — the ride-along briefs are capped (1500 chars, top-10 facts) precisely so they stay cheaper than re-reading raw material. |
| **Renamed entities & changed facts are weak** (−6.2pp) | Company/person renames must not orphan brain pages — our slugs derive from current names, so renames create new pages; the cycle should supersede, not duplicate (existing supersession chains). |
| **Disagreeing sources** (−16.25pp) | Takes (conclusions with weight) are our answer — keep consolidation, don't bypass it. |
| **No secrets in memory pages** | Secure-share tokens, activity keys, credentials never ride brain payloads. |

## Decisions parked for separate ISSes (bigger than a ride-along)

1. **Pi-session ingestion** (Collin's ask): gbrain's pattern is harness hooks banking one redacted page per conversation per day, facts extraction off by default. For us: a Pi hook (or the `agent_runs` pipeline) posts a per-session page to the brain via a new endpoint; the normal cycle extracts facts. Needs an access story for local Pi sessions → hosted basalt, so it's its own design, not a drive-by.
2. **Search ranking overhaul** (Collin: "similarity ranking needs help"): adopt gbrain's verified shape — RRF fusion of keyword+vector, source-tier boost, recency as a separate optional signal, and a relevance cutoff instead of dumping off-topic chunks. Touches `brain/search.ts` behavior for every agent; deserves its own issue + eval (we can mirror gbrain-evals' approach cheaply with our own corpus).
3. **Graph traversal for relationship questions** ("who works at Acme"): our `entity_links` + FK cards already give a deterministic version via `list_links`; a typed graph like gbrain's would be a larger rebuild of what mentions already do. Not recommended now.
