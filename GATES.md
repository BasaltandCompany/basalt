# Gates: native client proof workflow

OWNS: web/src/**, web/scripts/verify-proof.ts, supabase/migrations/**, docs/proof.md, GATES.md

Scope: Project-linked evidence and follow-ups, authenticated honest client feedback, exact-copy publication permission, and deliberately published proof without automatic email sends.

- [x] G1: Proof decisions reject missing evidence, stale consent, private permission, invalid input, and forged or expired client sessions.
  CHECK: bun run test src/lib/proof.test.ts src/lib/client-session-token.test.ts src/lib/portal-return.test.ts src/lib/sync/sync-server.test.ts
  EXPECT: 0 fail
  CWD: web
  EVIDENCE: automatic-evidence=v1; definition-sha256=72cf61c7cefd9ce60047e07dade5d205cc0d7b0966bce0066823131def77977b; exit=0; EXPECT=matched; output-sha256=cca87031e6d45d826d3939f6ab05d32c9b5da756b89e2e0c13e1bac154ac4ece; output-bytes=46562; shell=/bin/sh; cwd=/Users/collinpfeifer/orca/workspaces/basalt/asptr-235-should-i-sell-my-service-for-free-for/web; path=5a47da0e4805/62 entries

- [x] G2: All TypeScript checks pass.
  CHECK: bun run typecheck
  EXPECT: tsc --noEmit
  CWD: web
  EVIDENCE: automatic-evidence=v1; definition-sha256=45cc930de655d5a6b17f82c1a6d25edfb8cb88b8c289f6aa802670d9ddb92b28; exit=0; EXPECT=matched; output-sha256=1383d3b3e514b0940d50f6b0e77596f839420a9680372de8c536ec57c0ce6e98; output-bytes=44; shell=/bin/sh; cwd=/Users/collinpfeifer/orca/workspaces/basalt/asptr-235-should-i-sell-my-service-for-free-for/web; path=5a47da0e4805/62 entries

- [x] G3: The existing unit suite passes.
  CHECK: bun run test
  EXPECT: 0 fail
  CWD: web
  EVIDENCE: automatic-evidence=v1; definition-sha256=edce7f1d89603b6f1a3602de147673daca1183f9fcac3493a62a4fe274b7c2fb; exit=0; EXPECT=matched; output-sha256=a92abb7d193527599ded5477e7ddff42be660dea0caca54fddd92e1ef4710017; output-bytes=46187; shell=/bin/sh; cwd=/Users/collinpfeifer/orca/workspaces/basalt/asptr-235-should-i-sell-my-service-for-free-for/web; path=5a47da0e4805/62 entries

- [x] G4: Production build and client-bundle secret checks pass.
  CHECK: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55435/proof_verify SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=proof-test-anon SUPABASE_SERVICE_KEY=isolated-proof-test-key PUBLIC_SITE_URL=http://127.0.0.1:4311 bun --bun run build
  EXPECT: client-bundle check: 125 chunks clean
  CWD: web
  EVIDENCE: automatic-evidence=v1; definition-sha256=d05bb0996ab474c09e5f9532d1b1024c8ed73f5e3d150f888296ebe8fc617682; exit=0; EXPECT=matched; output-sha256=9f438a4135eb0a57b2c5f475c9dfc1586416400a175d4838595337455e43e389; output-bytes=57073; shell=/bin/sh; cwd=/Users/collinpfeifer/orca/workspaces/basalt/asptr-235-should-i-sell-my-service-for-free-for/web; path=5a47da0e4805/62 entries

- [x] G5: Generated migrations replay from an empty PostgreSQL database and the proof table is RLS-enabled with no policies.
  EVIDENCE: Replayed all 42 journaled migrations on a fresh ephemeral PostgreSQL database; `relrowsecurity=true`; `pg_policies` count=0.

- [x] G6: The actual workflow enforces tenant isolation, signed reviewer identity, stale-copy rejection, private feedback, explicit publication, and withdrawal.
  CHECK: DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55435/proof_verify SUPABASE_SERVICE_KEY=isolated-proof-test-key bun scripts/verify-proof.ts
  EXPECT: Proof integration passed
  CWD: web
  EVIDENCE: automatic-evidence=v1; definition-sha256=eec7b7502b953c0946a4165bd6c8205d0da05ce50e08edea96d60eb33f787de3; exit=0; EXPECT=matched; output-sha256=ac3e58931112af43ab2d3259a71ea4c32ad5a012befcab6ac39ab404eb0961d2; output-bytes=138; shell=/bin/sh; cwd=/Users/collinpfeifer/orca/workspaces/basalt/asptr-235-should-i-sell-my-service-for-free-for/web; path=5a47da0e4805/62 entries

- [x] G7: Browser review covers client consent, login return-to-review, approved public proof, and immediate withdrawal; unauthenticated admin proof access redirects to sign-in. No client email or production publication occurs.
  EVIDENCE: Orca browser verified the client form at 390×844, approved case on `/proof`, login return path `/portal/proof/<id>`, private-save removal from both public detail and index, and `/admin/proof` → `/admin/login` without admin auth. Synthetic isolated-DB records only.
