# AGENTS.md

## Project philosophy: first-class components

This codebase exists to run a consulting firm. Every business object in that firm — email, campaign, video, meeting, contact, company, project, doc, invoice, deliverable, short link — is a **first-class component**. That is a code constraint, not a vibe:

1. **The registry is the map of the business.** `web/src/registry/registry.ts` defines every component in one file — kind, label, teaching description, status vocabulary, links. Read it first when you need to know what exists; it replaces paraphrasing the schema.
2. **Adding a business object = `defineComponent()` + its own table + an admin route + registration in the registry.** Never bolt columns onto another component's table (videos were 9 columns on `outreach_prospects` before they were promoted — that was the anti-pattern). Never invent a new bespoke linking scheme.
3. **Ownership vs reference.** Real FKs mean ownership and cascade deletes (project → company, video → prospect). Cross-references and mentions (`@[kind:id]` in docs, agent-created links) go in `entity_links` — a deleted target degrades to a "deleted" card, it never cascades. Existing FKs were NOT migrated into `entity_links`; every kind's `get_<kind>` read and `list_links` report both.
4. **Before hand-rolling an MCP tool, check `list_component_types`** on `/api/brain-mcp`. Every registered kind gets a named `get_<kind>` read plus a `create_/update_<kind>` where the registry whitelist allows one, on top of `search_components`/`link_components`/`list_links` — new components get MCP presence for free from here on.
5. **State is public.** Every component exposes a card (title, status, subtitle, links) via `resolveCard`. Build views, mentions, and hover states on cards — not bespoke per-page queries.
6. **Admin interactions are transactions.** Migrated surfaces render from the sync pool and write via `transact()` (`web/src/lib/sync/`, guide in `docs/transactional-ui.md`) — optimistic UI, durable queue, server reconciles. New admin surfaces follow the same pattern; query+revalidate is the legacy path.

Deliberately NOT registered: the brain subsystem (`brain_pages`, `brain_facts`, …) keeps its own vocabulary (entity slugs). Unifying the two is a future, explicit decision.

## Development workflow: the ISS loop

Start every dev task from its `ISS-<n>` issue via the brain-mcp tools (keys resolve directly: `get_issue(id="ISS-<n>")`), resolve open questions with Collin, get the plan approved, then implement. After opening the `ISS-<n>` PR, wait on reviewer feedback with pi-pager and work every finding to a fix, a reasoned reply, or a resolved thread. The full loop lives in `.agents/skills/basalt-dev-loop/SKILL.md` — follow it rather than improvising the hand-off.


## Database migrations — always drizzle-kit, never hand-written SQL

Schema changes live in `web/src/db/schema.ts`. Migrations are GENERATED, not authored:

```bash
cd web
bun run db:generate   # drizzle-kit generate → supabase/migrations/<timestamp>_name.sql + meta snapshot + journal entry
```

- **Never write a `.sql` file in `supabase/migrations/` by hand, and never rename/rename-number one after generating.** The `meta/` snapshots and `_journal.json` are drizzle's source of truth; a hand-written or misnumbered migration desyncs them and the next generated migration will try to re-create (or drop) real tables.
- `drizzle.config.ts` sets `migrations.prefix = "supabase"` → filenames are `YYYYMMDDHHMMSS_name.sql`, which sort AFTER all older migrations. drizzle's default `00NN_` index prefix sorts BEFORE `2026…` files and breaks filename-order replay (CI + `supabase db push`). Keep the supabase prefix.
- Always commit the generated `.sql` AND `supabase/migrations/meta/*` (snapshot + journal) together.
- `bun run db:generate` auto-stamps new files with `IF NOT EXISTS` (table/column/index — `web/scripts/stamp-migrations.sh`), so a migration replays cleanly even when the DB already has its effect via drift. Test it with `bun run db:stamp-test`.
- Apply with `bun run db:migrate` or a worktree setup — **`bun run db:push` refuses on a populated DB** (`web/scripts/db-guard.sh`): push bypasses the migration ledger, so the matching `.sql` file fails on every later setup replay (see `20261113162452_gigantic_bloodscream.sql`). Generate a migration instead. `db:push` still works on an empty/fresh DB.
- Don't run migration SQL manually.
- CI (`.github/workflows/migrations.yml`) replays every migration in filename order on a fresh database and fails if any `.sql` is missing from the journal. Run the same replay locally before pushing if you touched migrations.
- If history is already broken (dup/misnumbered file): delete the bad `.sql` + its snapshot + journal entry, regenerate from schema.ts, and guard any table that may already exist on prod with `CREATE TABLE IF NOT EXISTS` — see `20260908213612_short_links_voice_lesson_reviews.sql`.
- Merge conflicts in `supabase/migrations/meta/*` (snapshot idx/prevId collisions when main moves fast) follow `docs/drizzle-snapshot-conflicts.md` — fix the chain BEFORE regenerating your delta on top of it, and never accept a regen diff containing tables you didn't touch (that's a stale snapshot emitting drops).

## Verification — the ladder, not a vibe

Match the strongest gate that reaches your change: `bun run test:e2e` proves a flow works in the real product (Playwright against a running `supabase start` stack; specs seed their own fixtures via the GoTrue admin API + direct SQL, no `.env.local`), the CI ssr-probe proves a page renders on the prod server (client-style relative `fetch()` and thrown `redirect()`s fail only there), `bun run test` covers pure lib logic (money math, tokens, progress), and `bun run typecheck` alone verifies a type-only change. A UI or flow change proves itself through the browser. When unclear how to verify a change, ask rather than ship unverified.

## Dead code — knip, zero baseline

CI fails on unused files, dependencies, unlisted deps, binaries, and exports (`bun run knip`, web only — the export baseline was pruned to zero in ISS-234). A new unused export is deleted, or justified with a narrow entry in `web/knip.jsonc`: one file in `ignore`, one package in `ignoreDependencies` (the current entries are all load-mechanism explanations, not preferences). Keep entries that specific.

## Duplicate code — extract on the second paste

No automated duplication gate. When a block is about to be pasted a second time, extract it into `packages/ui` or a `web/src/lib` module; route pages stay thin against the registry. Deciding to add a threshold gate (jscpd-style) is an explicit team decision, not a drive-by.

## Formal models (TLA+) — mechanical, not optional

State machines carry a checked model in `tlaplus/`. The gate is `bun run tla:check` (CI: `model-check.yml`): it fails when a source in `tlaplus/stateful-sources.txt` has no model citing it, when a model cites a deleted file, or when any model fails everystate. Adding or changing a state machine: copy `tlaplus/_TEMPLATE.tla` + `.cfg` to `tlaplus/<Name>.tla`, mirror the transitions, cite `Code: <path>` in the header, and add any new stateful source to `stateful-sources.txt` — the failure message names the exact artifact. Conjunction bullets in `.tla` files must align at the first `/\` column; deeper indentation silently detaches them.
