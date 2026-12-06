#!/usr/bin/env bash
# Undo this checkout's dev setup. The Supabase stack is per-checkout (project id
# in supabase/config.toml), so stopping it affects ONLY this checkout.
#
#   ./scripts/dev-teardown.sh            → remove env files + stop this checkout's stack (data kept, restartable)
#   ./scripts/dev-teardown.sh --keep-env → keep web/.env (keys you added)
#   ./scripts/dev-teardown.sh --destroy  → also delete the stack's containers + volumes (true ephemeral)
#   ./scripts/dev-teardown.sh --gc       → sweep stacks orphaned by deleted worktrees (any aspectrr-* project)
#
# Runs as Orca's archive hook (orca.yaml scripts.archive) on worktree removal,
# so it is best-effort by design: with Docker down it warns and exits 0 — the
# checkout still gets deleted and --gc sweeps the leftovers later. A failing
# hook would BLOCK worktree deletion in Orca.
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${1:-}"
docker_up() { docker info >/dev/null 2>&1; }

# A stack's kong container bind-mounts <worktree>/supabase/templates/invite-email.html;
# that path reveals both the owning worktree and the project id (container name suffix).
kong_worktree() {
	docker inspect "$1" --format '{{range .Mounts}}{{println .Source}}{{end}}' 2>/dev/null \
		| grep '/supabase/templates/' | head -1 | sed -E 's#/supabase/templates/.+$##'
}
remove_project() { # $1 = project id
	local c v
	c=$(docker ps -aq --filter "name=_$1") && [ -n "$c" ] && docker rm -f $c >/dev/null
	for v in $(docker volume ls --format '{{.Name}}' | grep "_$1\$"); do docker volume rm "$v" >/dev/null; done
}

if [ "$MODE" = "--gc" ]; then
	# Run from any surviving checkout. Deleted worktree → its path no longer exists.
	if docker_up; then
		for k in $(docker ps -a --format '{{.Names}}' | grep -E '^supabase_kong_aspectrr-' || true); do
			pid="${k#supabase_kong_}"
			wt=$(kong_worktree "$k")
			if [ -n "$wt" ] && [ ! -d "$wt" ]; then
				echo "→ GC: removing orphaned stack '$pid' ($wt is gone)"
				remove_project "$pid"
			fi
		done
	else
		echo "→ Docker daemon not running — nothing swept; run --gc again once Docker is up."
	fi
	echo "GC done."
	exit 0
fi

if [ -f web/.env ] && [ "$MODE" != "--keep-env" ]; then
	rm web/.env
	echo "→ removed web/.env"
fi
if [ -f web/.env.local ]; then
	rm web/.env.local
	echo "→ removed web/.env.local"
fi

PID=$(grep '^project_id' supabase/config.toml 2>/dev/null | cut -d'"' -f2 || true)

if ! docker_up; then
	echo "→ Docker daemon not running — stack '$PID' left for ./scripts/dev-teardown.sh --gc to sweep."
	exit 0
fi

if [ "$MODE" = "--destroy" ]; then
	if [ -n "$PID" ] && docker ps -a --format '{{.Names}}' | grep -q "_$PID"; then
		echo "→ destroying stack '$PID' (containers + data volumes)"
		supabase stop --no-backup >/dev/null 2>&1 || true
		remove_project "$PID" # sweep anything stop left behind (idempotent)
	else
		echo "no stack found for this checkout's config — nothing to destroy."
	fi
else
	if [ -n "$PID" ] && docker ps -a --format '{{.Names}}' | grep -q "_$PID"; then
		echo "→ stopping this checkout's stack '$PID' (data kept; re-run dev-setup.sh to restart)"
		supabase stop >/dev/null 2>&1 || { echo "supabase stop failed — run ./scripts/dev-teardown.sh --gc to clean orphans."; }
	else
		echo "no stack found for this checkout's config — nothing to stop."
	fi
fi
