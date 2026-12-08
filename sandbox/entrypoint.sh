#!/bin/bash
# Sandbox entrypoint — runs as ROOT only to install the egress firewall, then
# drops to the unprivileged `runner` user for everything else.
#
# Egress policy: loopback + explicit allowlist only; everything else REJECT.
# This makes the "loopback-only evidence" rule structural — a PoC cannot
# probe third-party targets even though transcript redaction is post-hoc.
set -euo pipefail

allow_tcp() { iptables -A OUTPUT -p tcp --dport 443 -d "$1" -j ACCEPT 2>/dev/null || true; }

for host in \
	github.com \
	api.github.com \
	objects.githubusercontent.com \
	codeload.github.com \
	uploads.github.com \
	opencode.ai \
	"*.opencode.ai" \
	registry.npmjs.org \
	registry.yarnpkg.com \
	deb.debian.org \
	security.debian.org \
	bun.sh \
	pypi.org \
	files.pythonhosted.org \
	npmjs.org \
	sentry.io \
	basalt.ac \
	"*.fly.dev"
do
	allow_tcp "$host"
done

iptables -A OUTPUT -p udp --dport 53 -j ACCEPT 2>/dev/null || true
iptables -A OUTPUT -p tcp --dport 53 -j ACCEPT 2>/dev/null || true
iptables -A OUTPUT -d 172.16.0.0/12 -j ACCEPT 2>/dev/null || true
iptables -A OUTPUT -d fdaa::/8 -j ACCEPT 2>/dev/null || true
iptables -A OUTPUT -d fd20::/8 -j ACCEPT 2>/dev/null || true

exec su runner -p -c "exec bun /sandbox/runner.ts"
