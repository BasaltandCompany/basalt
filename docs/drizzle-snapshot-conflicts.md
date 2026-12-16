# Drizzle snapshot conflicts on worktree merges

Recurring failure class (hit three consecutive merge rounds in Dec 2026 — PRs #233–#242): when main moves fast, a rebase collides in `supabase/migrations/meta/_journal.json` and `meta/<ts>_snapshot.json` slots. What follows is the repair playbook; agents burned real time rediscovering it each round.

## Why it happens

Every `bun run db:generate` takes the next snapshot index (`idx`) and re-parents it to the previous snapshot (`prevId`). Two branches generating migrations concurrently claim the same idx on different bases; merging/rebasing leaves a journal whose chain is broken. The worst case seen: an upstream chain that was ALREADY broken before your delta — its snapshot's `prevId` skipped an idx, and its snapshot was missing a table the previous snapshot had introduced.

## The repair pattern

1. **Inspect the upstream chain before regenerating anything on top of it.** Verify each snapshot's `prevId` matches the previous journal entry, and that adjacent snapshots' table sets differ only by the tables their `.sql` files create. Diff `meta/<n>_snapshot.json` against `meta/<n-1>_snapshot.json`.
2. **Fix upstream's snapshot in place when it's broken**: re-parent `prevId`, add the missing tables (copy their definitions from the snapshot that had them). Keep every upstream `.sql` file intact — never delete or renumber those.
3. **Then regenerate your delta** (`bun run db:generate`) and assert the regenerated diff is EXACTLY your change — no spurious DROPs. Diffing against a stale/broken snapshot emits drops; those become silent table drops in prod if merged.
4. CI guard: `migrations.yml` replays the full chain on a fresh DB, and `schema-sync.yml` fails when `schema.ts` has un-generated changes — both red when a chain is inconsistent.

## Never

- Never hand-edit a `.sql` file, renumber it, or rename it after generating.
- Never delete a snapshot to "fix" the journal — rebuild the entry instead.
- Never trust a regen diff that contains tables you didn't touch: that's the stale-snapshot tell.
