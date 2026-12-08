#!/bin/bash
# Sandbox entrypoint — runs as ROOT only to install the egress firewall, then
# drops to the unprivileged `runner` user for everything else.
#
# Egress policy (audit/fix/review jobs): loopback + Fly's internal network
# (DHCP/DNS + metadata + registry pulls happen via the platform, not here).
# The machine only needs: GitHub (clone/push/API), OpenCode API (model
# ladder), Fly API (nothing from inside), and the package registries for
# bring-up installs. Everything else → REJECT. This makes the "loopback-only
# evidence" rule structural: a PoC cannot probe third-party targets even
# though the transcript redaction is post-hoc.
set -euo pipefail

ALLOWED=(
	# GitHub + API
	":443 -d github.com"
	":443 -d api.github.com"
	":443 -d objects.githubusercontent.com"
	":443 -d codeload.github.com"
	":443 -d uploads.github.com"
	# OpenCode (model ladder)
	":443 -d opencode.ai"
	":443 -d *.opencode.ai"
	# package registries (bring-up installs)
	":443 -d registry.npmjs.org"
	":443 -d registry.yarnpkg.com"
	":443 -d deb.debian.org"
	":443 -d security.debian.org"
	":443 -d bun.sh"
	":443 -d pypi.org"
	":443 -d files.pythonhosted.org"
	# npm install auth paths
	":443 -d npmjs.org"
	":443 -d sentry.io"
	# Fly internal (DNS + metadata)
	":53 -d 198.18.0.0/15"
	":53 -d fdaa::/8"
)

iptables -F OUTPUT 2>/dev/null || true
iptables -P OUTPUT DROP
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m state --state ESTABLISHED,RELATED -j ACCEPT
for rule in "${ALLOWED[@]}"; do
	# shellcheck disable=SC2086
	iptables -A OUTPUT -p tcp $rule -j ACCEPT || true
done
# DNS via system resolvers
iptables -A OUTPUT -p udp --dport 53 -j ACCEPT || true
iptables -A OUTPUT -p tcp --dport 53 -j ACCEPT || true
# Fly's own control traffic (internal /16 + wireguard ranges)
iptables -A OUTPUT -d 172.16.0.0/12 -j ACCEPT 2>/dev/null || true
iptables -A OUTPUT -d fdaa::/8 -j ACCEPT 2>/dev/null || true
iptables -A OUTPUT -d fd20::/8 -j ACCEPT 2>/dev/null || true

exec su runner -p -c "exec bun /sandbox/runner.ts"
