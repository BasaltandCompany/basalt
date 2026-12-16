#!/usr/bin/env bash
# The whole formal-verification gate in one command:
#   scripts/check-tla-coverage.sh        (CI: model-check.yml, local: bun run tla:check)
#
# 1. stale citations — a model citing a deleted/moved source is lying
# 2. manifest coverage — every source in tlaplus/stateful-sources.txt must be
#    cited by some model; failure prints the exact artifact to create
# 3. every real model passes everystate (underscore-prefixed = templates, skipped)
set -euo pipefail
cd "$(dirname "$0")/.."
fail=0

for cited in $(for f in tlaplus/[!_]*.tla; do grep -hoE 'web/src/[][A-Za-z0-9/._-]+' "$f"; done | sed 's/:[0-9].*$//' | sort -u); do
	if [[ ! -e "$cited" ]]; then
		echo "FAIL: stale citation — $cited no longer exists; update the citing model in tlaplus/"
		fail=1
	fi
done

while IFS= read -r line; do
	src="${line%%#*}"
	src="$(echo "$src" | xargs)"
	[[ -z "$src" || "$src" == \#* ]] && continue
	if [[ ! -e "$src" ]]; then
		echo "FAIL: stateful-sources.txt lists missing file: $src"
		fail=1
		continue
	fi
	if ! grep -lqF "$src" tlaplus/*.tla; then
		echo "FAIL: stateful source $src has no TLA+ model."
		echo "  → cp tlaplus/_TEMPLATE.tla tlaplus/<Name>.tla && cp tlaplus/_TEMPLATE.cfg tlaplus/<Name>.cfg"
		echo "  → rename the MODULE to <Name>, mirror the machine, cite 'Code: $src' in the header"
		echo "  → check locally: npx everystate@0.4.3 tlaplus/<Name>.tla"
		fail=1
	fi
done < tlaplus/stateful-sources.txt

for f in tlaplus/*.tla; do
	base="$(basename "$f")"
	[[ "$base" == _* ]] && continue
	echo "== $f"
	OUT=$(mktemp)
	if ! npx everystate@0.4.3 "$f" > "$OUT" 2>&1; then
		cat "$OUT"
		fail=1
	else
		tail -2 "$OUT"
	fi
	rm -f "$OUT"
done

if [[ "$fail" -eq 0 ]]; then
	echo "tla coverage: all stateful sources modeled, all models check clean"
fi
exit $fail
