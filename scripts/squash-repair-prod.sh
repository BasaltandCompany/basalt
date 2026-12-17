#!/usr/bin/env bash
# One-time prod repair after the #297 migration squash (merge commit eceb965).
# Edits prod's migration LEDGER only — no schema or data is touched.
#   1) the squashed baseline becomes 'applied'
#   2) every old migration version becomes 'reverted' (its file no longer exists)
# Run from the repo root with SUPABASE_DB_PASSWORD set (or --linked reading supabase/config).
# Verify at the end: supabase migration list shows exactly one row.
set -euo pipefail

: "${SUPABASE_DB_PASSWORD:?export SUPABASE_DB_PASSWORD first}"

echo '→ marking squashed baseline applied...'
supabase migration repair --status applied 20261216202645 --linked

echo '→ marking 61 pre-squash versions reverted...'
supabase migration repair --status reverted 20260907175653 --linked
supabase migration repair --status reverted 20260907181000 --linked
supabase migration repair --status reverted 20260907211000-doc-kinds --linked
supabase migration repair --status reverted 20260908213612 --linked
supabase migration repair --status reverted 20260915151047 --linked
supabase migration repair --status reverted 20260916020901 --linked
supabase migration repair --status reverted 20260916102845 --linked
supabase migration repair --status reverted 20260916125013 --linked
supabase migration repair --status reverted 20260917023009 --linked
supabase migration repair --status reverted 20260917161200 --linked
supabase migration repair --status reverted 20260922124740 --linked
supabase migration repair --status reverted 20260922134858 --linked
supabase migration repair --status reverted 20260922140446 --linked
supabase migration repair --status reverted 20260922212813 --linked
supabase migration repair --status reverted 20260926222602 --linked
supabase migration repair --status reverted 20260927170059 --linked
supabase migration repair --status reverted 20260927170116 --linked
supabase migration repair --status reverted 20260927170124 --linked
supabase migration repair --status reverted 20260927170140 --linked
supabase migration repair --status reverted 20260929201749 --linked
supabase migration repair --status reverted 20261005180320 --linked
supabase migration repair --status reverted 20261022083348 --linked
supabase migration repair --status reverted 20261109171404 --linked
supabase migration repair --status reverted 20261111180511 --linked
supabase migration repair --status reverted 20261111195246 --linked
supabase migration repair --status reverted 20261113145229 --linked
supabase migration repair --status reverted 20261113162452 --linked
supabase migration repair --status reverted 20261117160513 --linked
supabase migration repair --status reverted 20261117161038 --linked
supabase migration repair --status reverted 20261117190959 --linked
supabase migration repair --status reverted 20261117200445 --linked
supabase migration repair --status reverted 20261117212758 --linked
supabase migration repair --status reverted 20261118010009 --linked
supabase migration repair --status reverted 20261118145812 --linked
supabase migration repair --status reverted 20261118145824 --linked
supabase migration repair --status reverted 20261118192249 --linked
supabase migration repair --status reverted 20261120151935 --linked
supabase migration repair --status reverted 20261120172049 --linked
supabase migration repair --status reverted 20261120214741 --linked
supabase migration repair --status reverted 20261120224543 --linked
supabase migration repair --status reverted 20261127220846 --linked
supabase migration repair --status reverted 20261127221014 --linked
supabase migration repair --status reverted 20261128033350 --linked
supabase migration repair --status reverted 20261130161233 --linked
supabase migration repair --status reverted 20261130214126 --linked
supabase migration repair --status reverted 20261201145120 --linked
supabase migration repair --status reverted 20261201194310 --linked
supabase migration repair --status reverted 20261201201842 --linked
supabase migration repair --status reverted 20261203155359 --linked
supabase migration repair --status reverted 20261203165525 --linked
supabase migration repair --status reverted 20261203170331 --linked
supabase migration repair --status reverted 20261203231055 --linked
supabase migration repair --status reverted 20261207011819 --linked
supabase migration repair --status reverted 20261208165834 --linked
supabase migration repair --status reverted 20261208203123 --linked
supabase migration repair --status reverted 20261208231733 --linked
supabase migration repair --status reverted 20261209001413 --linked
supabase migration repair --status reverted 20261209151246 --linked
supabase migration repair --status reverted 20261211210928 --linked
supabase migration repair --status reverted 20261216141444 --linked
supabase migration repair --status reverted 20261216142431 --linked

echo '→ verifying: expect exactly ONE row (20261216202645_baseline)...'
supabase migration list

echo 'Done. Next db-drift CI run on main should go green.'
