# Basalt approval policy

The Basalt PR reviewer applies this file literally when evaluating whether to
approve or block a pull request (see the approvals lane). Cite the line you
applied for each reason. A high-severity security finding always blocks,
regardless of what is written here.

## Approve when ALL of these hold

- Every required CI check passes on the head commit.
- The diff is 400 changed lines or fewer.
- No new dependencies are added (package.json / bun.lock changes).
- Changes stay within their stated scope — the PR description matches what
  the diff actually does.

## Block when ANY of these hold

- Changes touch `web/src/lib/reviewer/`, `sandbox/`, or `web/Dockerfile`
  (the reviewer itself — a bad change here reviews everything else).
- Changes touch `.github/workflows/`, `fly.yml`, or deploy configuration.
- Changes touch `supabase/migrations/` or any file matching `**/schema.ts`.
- Changes touch authentication or session code
  (`web/src/lib/session.ts`, `web/src/lib/client-session.ts`,
  `web/src/routes/admin/login.tsx`, `web/src/routes/portal/login.tsx`).
- New dependencies are added, or a lockfile changes.
- Secrets, tokens, or credentials appear in the diff (any file).
- Files are deleted or renamed without the PR description explaining why.
