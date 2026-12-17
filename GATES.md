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
  EXPECT: exit 0; output ends with '<N> chunks clean' (any N — the secret check inside the build is what must pass)
  CWD: web

- [ ] G5: Generated migrations replay from an empty PostgreSQL database and the proof table is RLS-enabled with no policies.
  CHECK: |
    # Replay is a FILTERED approximation, not verbatim: the pgvector image is
    # plain Postgres, so lines only Supabase can serve are dropped —
    #   CREATE EXTENSION (kept only for vector/pg_trgm, which the image ships)
    #   ALTER PUBLICATION (the supabase_realtime publication doesn't exist here)
    #   \restrict / \unrestrict (psql meta-commands, version-dependent)
    # On Supabase these classes exist platform-side; a verbatim replay there is
    # exactly what `supabase db reset` runs for real environments.
    trap 'docker rm -f gate-replay >/dev/null 2>&1' EXIT
    docker rm -f gate-replay >/dev/null 2>&1 || true
    docker run -d --name gate-replay -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg17
    for i in $(seq 30); do docker exec gate-replay pg_isready -U postgres >/dev/null 2>&1 && break || sleep 2; done
    docker exec gate-replay pg_isready -U postgres || { echo 'DB not ready'; exit 1; }
    docker exec gate-replay psql -U postgres -q -c "create schema extensions; create schema storage; create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint)"
    for f in supabase/migrations/*.sql; do awk '!/CREATE EXTENSION/ || /vector|pg_trgm/' "$f" | sed -E '/ALTER PUBLICATION/d; /\\(un)?restrict/d' | docker exec -i gate-replay psql -U postgres -v ON_ERROR_STOP=1 -q || { echo "FAILED: $f"; exit 1; }; done
    ok=$(docker exec gate-replay psql -U postgres -t -c "select relrowsecurity from pg_class where relname='project_proofs'" | grep -q t && docker exec gate-replay psql -U postgres -t -c "select count(*) from pg_policies where tablename='project_proofs'" | grep -qE '^[[:space:]]*0[[:space:]]*$' && echo yes || echo no)
    docker rm -f gate-replay
    [ "$ok" = "yes" ] && echo G5_OK || exit 1
  EXPECT: G5_OK (replay completed, relrowsecurity=true, pg_policies count=0). CI runs the same replay as migrations.yml.
  CWD: repo root

- [ ] G6: The actual workflow enforces tenant isolation, signed reviewer identity, stale-copy rejection, private feedback, explicit publication, and withdrawal.
  CHECK: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55435/proof_verify SUPABASE_SERVICE_KEY=isolated-proof-test-key bun scripts/verify-proof.ts
  EXPECT: Proof integration passed
  CWD: web

- [ ] G7: Browser review covers client consent, login return-to-review, approved public proof, and immediate withdrawal; unauthenticated admin proof access redirects to sign-in. No client email or production publication occurs.
  CHECK: |
    MANUAL/BROWSER GATE — not a shell command by design: it is a human/agent walkthrough (Orca browser). Run it against a local stack with synthetic isolated-DB records only:
    /proof (consent form, 390×844 + desktop), /portal/proof/<id> (login return-to-review), /proof/<approved-id> (public proof), withdraw action, /admin/proof signed out (must redirect to /admin/login).
  EXPECT: Orca-browser screenshots at those routes (390×844 included), both authed and unauthenticated; withdrawal removes the proof from public detail and index; no client email or production publication occurs.
