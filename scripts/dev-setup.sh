#!/usr/bin/env bash
# One-command dev environment: fresh clone/worktree → working dashboard + seeded brain.
#
#   ./scripts/dev-setup.sh            → own ephemeral Supabase stack + env + schema + seed
#   ./scripts/dev-setup.sh --example  → skip the Keychain env pull, use .env.example placeholders
#   ./scripts/dev-setup.sh --prod-db  → DATABASE_URL = read-only prod role (writes stay local)
#   ./scripts/dev-setup.sh --shared   → legacy machine-global stack (:54321-4) instead of an own stack
#   ./scripts/dev-teardown.sh         → remove env files + stop this checkout's stack (--destroy wipes data)
#
# Every checkout gets its OWN Supabase stack so parallel worktrees never collide:
# project id aspectrr-<worktree-name>, port block hashed from the checkout path
# (56100+; dev server 4300+; both probed against real listeners), DB restored from
# the shared daily prod-snapshot cache (seed fallback). `supabase stop` affects only
# this checkout. supabase/config.toml is sed'd per checkout (project_id + ports) —
# it shows as modified in git; that's per-checkout state, never commit it.
# Knob: SB_EXCLUDE overrides the default container excludes (edge-runtime,logflare,vector);
# SB_EXCLUDE=none starts the full stack.
set -euo pipefail
cd "$(dirname "$0")/.."
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/madcactus"

SHARED=0; EXAMPLE=0; PRODDB=0
for a in "$@"; do case "$a" in
	--shared) SHARED=1 ;; --example) EXAMPLE=1 ;; --prod-db) PRODDB=1 ;;
	*) echo "unknown flag: $a"; exit 1 ;;
esac; done

# Docker daemon (OrbStack) must be up before any docker/supabase call — start it if not.
if ! docker info >/dev/null 2>&1; then
	echo "→ Docker daemon not running — starting OrbStack"
	command -v orb >/dev/null 2>&1 && orb start || open -a OrbStack || open -a Docker
	for _ in $(seq 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
	docker info >/dev/null 2>&1 || { echo "Docker daemon did not come up within 30s — start OrbStack manually and re-run."; exit 1; }
fi

if [ "$SHARED" = 1 ]; then
	# Legacy mode: the machine-global stack from the committed config, default ports.
	PROJECT_ID=aspectrr-client-dashboard
	API_PORT=54321; DB_PORT=54322; STUDIO_PORT=54323; DEV_PORT=3011
	EXCL="none"
else
	# Identity: worktree dir name (Orca sets ORCA_WORKTREE_PATH on setup runs).
	SRC="${ORCA_WORKTREE_PATH:-$PWD}"
	SLUG=$(basename "$SRC" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//')
	[ -n "$SLUG" ] || SLUG=local
	# Worktree names here often already start with aspectrr- — don't double it.
	PROJECT_ID="aspectrr-${SLUG#aspectrr-}"

	# Ports: a stack already running for this project wins (containers are the
	# truth; the config gets re-sed'd to match). Otherwise hash the path into a
	# candidate block and probe real listeners + docker mappings. The mkdir lock
	# only serializes concurrent allocations; the probe is what actually guards.
	if KONG_PORT=$(docker port "supabase_kong_$PROJECT_ID" 8000/tcp 2>/dev/null | awk -F: 'NR==1{print $NF}') && [ -n "$KONG_PORT" ]; then
		# Stack already running — reuse its block (config gets re-sed'd to match).
		BASE=$((KONG_PORT - 1))
		DEV_PORT=$(grep -h '^DEV_PORT=' web/.env.local 2>/dev/null | tail -1 | cut -d= -f2)
	else
		# Stopped or partial (crash mid-start): leftover containers are stateless —
		# volumes hold the data — so remove them and let `supabase start` recreate.
		LEFT=$(docker ps -aq --filter "name=_$PROJECT_ID")
		[ -n "$LEFT" ] && docker rm -f $LEFT >/dev/null
		LOCKED=0
		for _ in $(seq 60); do mkdir "$CACHE_DIR/.ports.lock" 2>/dev/null && { LOCKED=1; break; }; sleep 1; done
		TAKEN=$({ lsof -iTCP -sTCP:LISTEN -P -n 2>/dev/null | awk '{print $9}' | grep -oE '[0-9]+$';
		          docker ps --format '{{.Ports}}' | grep -oE ':[0-9]+->' | grep -oE '[0-9]+'; } | sort -u)
		busy() { grep -qx -- "$1" <<<"$TAKEN"; }
		H=$(cksum <<<"$SRC" | cut -d' ' -f1)
		BASE=$((56100 + (H % 340) * 10))
		while :; do
			free=1
			for o in 0 1 2 3 4 5 6; do busy $((BASE + o)) && { free=0; break; }; done
			[ "$free" = 1 ] && break
			BASE=$((BASE + 10))
			if [ "$BASE" -gt 59490 ]; then
				[ "$LOCKED" = 1 ] && rmdir "$CACHE_DIR/.ports.lock" 2>/dev/null
				echo "no free port block (56100-59496) — too many live stacks?"; exit 1
			fi
		done
		CK=$(cksum <<<"$SRC/dev" | cut -d' ' -f1)
		DEV_PORT=$((4300 + (CK % 300)))
		while busy "$DEV_PORT"; do DEV_PORT=$((DEV_PORT + 1)); done
		[ "$LOCKED" = 1 ] && rmdir "$CACHE_DIR/.ports.lock" 2>/dev/null
	fi
	[ -n "${DEV_PORT:-}" ] || DEV_PORT=$((4300 + ($(cksum <<<"$SRC/dev" | cut -d' ' -f1) % 300)))
	API_PORT=$((BASE + 1)); DB_PORT=$((BASE + 2)); STUDIO_PORT=$((BASE + 3))

	# Per-checkout config: project id + port block + auth redirect for the dev port.
	# Section-scoped seds so upstream value edits can't silently break the mapping.
	sed -i '' \
		-e "s/^project_id = .*/project_id = \"$PROJECT_ID\"/" \
		-e "/^\[api\]/,/^\[api.tls\]/ s/^port = .*/port = $API_PORT/" \
		-e "/^\[db\]/,/^\[db.pooler\]/ s/^shadow_port = .*/shadow_port = $BASE/" \
		-e "/^\[db\]/,/^\[db.pooler\]/ s/^port = .*/port = $DB_PORT/" \
		-e "/^\[db.pooler\]/,/^\[db.migrations\]/ s/^port = .*/port = $((BASE + 6))/" \
		-e "/^\[studio\]/,/^\[local_smtp\]/ s/^port = .*/port = $STUDIO_PORT/" \
		-e "/^\[local_smtp\]/,/^\[storage\]/ s/^port = .*/port = $((BASE + 4))/" \
		-e "/^\[analytics\]/,\$ s/^port = .*/port = $((BASE + 5))/" \
		-e "/^\[auth\]/,/^\[auth.rate_limit\]/ s#^site_url = .*#site_url = \"http://localhost:$DEV_PORT\"#" \
		-e "s#^additional_redirect_urls = .*#additional_redirect_urls = [\"http://localhost:$DEV_PORT/portal/login\", \"http://127.0.0.1:$DEV_PORT/portal/login\", \"http://localhost:3011/portal/login\"]#" \
		supabase/config.toml
fi
SB_DB="supabase_db_$PROJECT_ID"
EXCL="${SB_EXCLUDE:-${EXCL:-edge-runtime,logflare,vector}}"
DB_URL="postgres://postgres:postgres@127.0.0.1:$DB_PORT/madcactus"
sql() { docker exec -i "$SB_DB" psql -U postgres -d madcactus -tA "$@"; }

if [ "$EXAMPLE" = 1 ]; then
	[ -f web/.env ] || { cp web/.env.example web/.env; echo "→ created web/.env from example (integrations off until keys added)"; }
else
	DEV_DATABASE_URL="$DB_URL" ./scripts/pull-env.sh $( [ "$PRODDB" = 1 ] && printf -- '--prod-db' || true )
fi

echo "→ local Supabase stack '$PROJECT_ID' (api :$API_PORT, postgres :$DB_PORT, studio :$STUDIO_PORT, app dev :$DEV_PORT)"
if [ "$EXCL" = "none" ]; then
	supabase start >/dev/null
else
	supabase start -x "$EXCL" >/dev/null
fi
docker inspect "$SB_DB" >/dev/null 2>&1 || { echo "container $SB_DB not found — did the stack fail to start? Run without >/dev/null to see why."; exit 1; }
until docker exec "$SB_DB" pg_isready -U postgres -q 2>/dev/null; do sleep 1; done
# The stack ships one `postgres` database — give the app its own.
docker exec "$SB_DB" psql -U postgres -tA -c "SELECT 1 FROM pg_database WHERE datname = 'madcactus'" | grep -q 1 ||
	docker exec "$SB_DB" psql -U postgres -c 'CREATE DATABASE madcactus' >/dev/null
sql -c 'create extension if not exists vector' >/dev/null 2>&1 || true

# Fresh-looking database? Prefer a real prod snapshot over the synthetic seed — real
# emails/docs/brain facts make local testing meaningful. Snapshot cache is shared and
# refreshed at most daily (REFRESH_PROD=1 forces it). pg_cron/pg_net/vault extensions
# don't exist locally — pg_restore reports those errors and continues; all else lands.
ROWCOUNT=$(sql -c 'select count(*) from companies;' 2>/dev/null || echo 0)
if [[ "${ROWCOUNT// /}" -eq 0 ]]; then
	PROD_URL=$(grep -h '^PROD_RO_DB_URL=' web/.env 2>/dev/null | tail -1 | cut -d= -f2- || true)
	if [[ -z "$PROD_URL" ]]; then
		PROD_URL=$(security find-generic-password -s madcactus-dashboard-env -w 2>/dev/null | base64 -d 2>/dev/null | grep '^PROD_RO_DB_URL=' | tail -1 | cut -d= -f2- || true)
	fi
	if [[ -n "${PROD_URL:-}" ]]; then
		mkdir -p "$CACHE_DIR"
		(
			# flock is Linux-only — guard the shared dump with a mkdir lock (atomic
			# on POSIX). Wait ≤60s for a concurrent setup run, then proceed unlocked:
			# a torn snapshot only costs us the seed fallback.
			LOCKED=0
			for _ in $(seq 60); do
				if mkdir "$CACHE_DIR/.dump.lock" 2>/dev/null; then LOCKED=1; break; fi
				sleep 1
			done
			trap '[[ $LOCKED == 1 ]] && rmdir "$CACHE_DIR/.dump.lock" 2>/dev/null' EXIT
			STALE=1
			if [[ -s "$CACHE_DIR/prod.dump" ]]; then
				AGE=$(( $(date +%s) - $(stat -f %m "$CACHE_DIR/prod.dump") ))
				[[ $AGE -lt $((24 * 3600)) ]] && STALE=0
			fi
			if [[ $STALE -eq 1 || "${REFRESH_PROD:-0}" == "1" ]]; then
				echo "→ dumping prod snapshot → $CACHE_DIR/prod.dump (shared cache, ≤1/day)"
				docker run --rm -v "$CACHE_DIR":/out -e PURL="$PROD_URL" pgvector/pgvector:pg17 \
					sh -c 'pg_dump "$PURL" -Fc --no-owner --no-privileges --no-tablespaces -f /out/prod.dump.tmp' \
				|| { echo "→ prod dump failed — falling back to seed"; exit 0; }
				mv "$CACHE_DIR/prod.dump.tmp" "$CACHE_DIR/prod.dump"
			fi
		)
		if [[ -s "$CACHE_DIR/prod.dump" ]]; then
			echo "→ restoring prod snapshot into this checkout's DB (:${DB_PORT})"
			RESTORE_ERR=$(mktemp)
			docker exec -i "$SB_DB" pg_restore -U postgres -d madcactus --no-owner --no-privileges <"$CACHE_DIR/prod.dump" 2>"$RESTORE_ERR" || true
			grep -c error "$RESTORE_ERR" >/dev/null 2>&1 && echo "   ($(grep -c 'error:' "$RESTORE_ERR" || true) restore errors — extension-only, expected)"
			rm -f "$RESTORE_ERR"
		fi
	fi
fi

cd web
[ -d node_modules ] || { echo "→ bun install"; bun install; }

ROWCOUNT=$(sql -c 'select count(*) from companies;' 2>/dev/null || echo 0)
if [[ "${ROWCOUNT// /}" -gt 0 ]]; then
	# Apply only the migration files prod doesn't know yet (this branch's pending
	# ones) — the same replay the Supabase GH integration does in prod. Never a
	# blind db:push on a restored DB: prod has schema.ts-foreign columns (brain
	# embeddings) that a schema.ts diff would DROP.
	APPLIED=$(sql -c 'select version from supabase_migrations.schema_migrations' 2>/dev/null || true)
	for f in ../supabase/migrations/[0-9]*.sql; do
		v=$(basename "$f" | cut -d_ -f1)
		if ! grep -qx "$v" <<<"$APPLIED"; then
			echo "→ migration: $(basename "$f")"
			sql -v ON_ERROR_STOP=1 -f - <"$f" || { echo "migration failed: $f"; exit 1; }
			# psql doesn't record the version — without this, every run re-applies the
			# same pending files and dies on the first non-idempotent statement.
			sql -c "insert into supabase_migrations.schema_migrations (version) values ('$v') on conflict do nothing" >/dev/null
		fi
	done
	echo "→ schema = prod snapshot + pending migrations"
else
	# Fresh build: schema.ts is the truth and the DB is empty — push only creates.
	echo "→ schema push"
	DATABASE_URL="$DB_URL" bun run db:push --force
fi

# Seed only when empty — seed.sql is not idempotent.
ROWCOUNT=$(sql -c 'select count(*) from companies;' 2>/dev/null || echo 0)
if [[ "${ROWCOUNT// /}" -gt 0 ]]; then
	echo "→ seed: database already has data, skipping"
else
	echo "→ seeding (corpus + portal users)"
	docker exec -i "$SB_DB" psql -U postgres -d madcactus -v ON_ERROR_STOP=1 < ../supabase/seed.sql
	docker exec -i "$SB_DB" psql -U postgres -d madcactus -v ON_ERROR_STOP=1 < ../supabase/seed-portal.sql
fi
cd ..

STATUS=$(supabase status -o json 2>/dev/null)
API_URL=$(echo "$STATUS" | grep -o '"API_URL": "[^"]*"' | cut -d'"' -f4)
ANON=$(echo "$STATUS" | grep -o '"ANON_KEY": "[^"]*"' | cut -d'"' -f4)
SVC=$(echo "$STATUS" | grep -o '"SERVICE_ROLE_KEY": "[^"]*"' | cut -d'"' -f4)
if [ -n "$API_URL" ] && [ -n "$ANON" ] && [ -n "$SVC" ]; then
	# Generated state, but keep a copy in case someone hand-tuned overrides.
	[ -f web/.env.local ] && cp web/.env.local web/.env.local.bak
	cat > web/.env.local <<LOCAL
# Local Supabase overrides (dev only) — generated by scripts/dev-setup.sh
# for stack '$PROJECT_ID'. Regenerate with ./scripts/dev-setup.sh.
SUPABASE_URL=$API_URL
SUPABASE_ANON_KEY=$ANON
SUPABASE_SERVICE_KEY=$SVC
PUBLIC_SITE_URL=http://localhost:$DEV_PORT
DEV_PORT=$DEV_PORT
DEV_ADMIN_EMAIL=admin@madcactus.org
DEV_ADMIN_PASSWORD=cactus-local-dev
LOCAL
	echo "→ wrote web/.env.local (local auth + storage; login: admin@madcactus.org / cactus-local-dev)"
fi
# Dev admin user for the local auth — 422 = already exists, fine.
curl -s -o /dev/null -m 10 -X POST "$API_URL/auth/v1/signup" \
	-H "apikey: $ANON" -H "Content-Type: application/json" \
	-d '{"email":"admin@madcactus.org","password":"cactus-local-dev"}' || true

# Admin ROLE on the dev admin — every admin surface gates on app_metadata.role
# (requireAdmin, ISS-181), and signup cannot set app_metadata. Idempotent.
# NOTE: -d postgres — auth.users lives in supabase's own DB, not madcactus.
docker exec -i "$SB_DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
where email = 'admin@madcactus.org';
SQL

cat <<TIP

Dev environment ready — this checkout has its own isolated stack.
  cd web && bun run dev  → http://localhost:$DEV_PORT/admin   (login: admin@madcactus.org / cactus-local-dev)
  Supabase Studio        → http://localhost:$STUDIO_PORT       (storage, auth users, table editor)

web/.env holds the REAL prod keys (Gmail OAuth, Slack, LLM, Resend…).
Override anything by editing it — pull-env backs up your edits to .env.bak
before the next pull. Other worktrees run their own stacks; ./scripts/dev-teardown.sh
stops this one (--destroy also wipes its data; --gc sweeps deleted worktrees' stacks).
TIP
