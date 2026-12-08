# Basalt Reviewer sandbox — the ONLY thing an ephemeral Fly Machine runs.
# Untrusted client PR code executes here: fresh machine per job, no inbound,
# auto-destroy, no basalt secrets (only a short-lived installation token).
FROM node:24-bookworm-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends bash ca-certificates curl git ripgrep unzip \
		postgresql postgresql-contrib redis-server python3 python3-venv pipx \
	&& rm -rf /var/lib/apt/lists/*

# Security scanners for the audit lane (deterministic candidates).
# PIPX_HOME under /opt so the runner user (not root) can execute the venv.
ENV PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin
RUN pipx install semgrep \
	&& curl -fsSL -o /usr/local/bin/osv-scanner https://github.com/google/osv-scanner/releases/download/v2.7.1/osv-scanner_linux_amd64 \
	&& chmod +x /usr/local/bin/osv-scanner

# bun (runner + client repos increasingly expect it)
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v1.2.20" \
	&& mv /root/.bun/bin/bun /usr/local/bin/bun

# Playwright chromium + deps for UI e2e checks
RUN npx -y playwright@latest install --with-deps chromium || true

# pi (headless review brain)
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent

# Minimal pi config: OpenCode Zen as provider "zen", key from env.
RUN mkdir -p /sandbox/pi-config
COPY pi-config/models.json /sandbox/pi-config/models.json
COPY runner.ts /sandbox/runner.ts
COPY loopback.ts /sandbox/loopback.ts
COPY entrypoint.sh /sandbox/entrypoint.sh
RUN chmod +x /sandbox/entrypoint.sh && apt-get update \
	&& apt-get install -y --no-install-recommends iptables \
	&& rm -rf /var/lib/apt/lists/*

# Entry as root ONLY to install the egress firewall (entrypoint.sh drops to
# `runner` after iptables rules are applied) — untrusted code never runs as root.
RUN useradd -m runner && chown -R runner:runner /sandbox
WORKDIR /sandbox

ENTRYPOINT ["/bin/bash", "/sandbox/entrypoint.sh"]
