# Gates: native client proof workflow

OWNS: web/src/**, web/scripts/verify-proof.ts, supabase/migrations/**, docs/proof.md, GATES.md

Scope: Project-linked evidence and follow-ups, authenticated honest client feedback, exact-copy publication permission, and deliberately published proof without automatic email sends.

Format (the evidence-checklist pattern for any feature):
- Each gate = one re-runnable CHECK command + an EXPECT line a fresh agent can match mechanically.
- EVIDENCE is recorded where the run happened (PR description or session log) — command, exit code, output hash from YOUR worktree. Never commit another worktree's evidence; hashes only mean something next to the tree that produced them.

- [ ] G1: Proof decisions reject missing evidence, stale consent, private permission, invalid input, and forged or expired client sessions.
  CHECK: bun run test src/lib/proof.test.ts src/lib/client-session-token.test.ts src/lib/portal-return.test.ts src/lib/sync/sync-server.test.ts
  EXPECT: 0 fail
  CWD: web

- [ ] G2: All TypeScript checks pass.
  CHECK: bun run typecheck
  EXPECT: No type errors
  CWD: web

- [ ] G3: The existing unit suite passes.
  CHECK: bun run test
  EXPECT: 0 fail
  CWD: web

- [ ] G4: Production build and client-bundle secret checks pass.
  CHECK: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55435/proof_verify SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=proof-test-anon SUPABASE_SERVICE_KEY=isolated-proof-test-key PUBLIC_SITE_URL=http://127.0.0.1:4311 bun --bun run build
  EXPECT: client-bundle check: N chunks clean (N = current chunk count)
  CWD: web

- [ ] G5: Generated migrations replay from an empty PostgreSQL database and the proof table is RLS-enabled with no policies.
  CHECK: fresh-DB replay of all journaled migrations (CI: migrations.yml; local: ephemeral postgres)
  EXPECT: replay completes; `relrowsecurity=true` on proofs; pg_policies count=0

- [ ] G6: The actual workflow enforces tenant isolation, signed reviewer identity, stale-copy rejection, private feedback, explicit publication, and withdrawal.
  CHECK: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55435/proof_verify SUPABASE_SERVICE_KEY=isolated-proof-test-key bun scripts/verify-proof.ts
  EXPECT: Proof integration passed
  CWD: web

- [ ] G7: Browser review covers client consent, login return-to-review, approved public proof, and immediate withdrawal; unauthenticated admin proof access redirects to sign-in. No client email or production publication occurs.
  EXPECT: Orca-browser screenshots at the changed routes (390×844 included), both authed and unauthenticated; synthetic isolated-DB records only.
