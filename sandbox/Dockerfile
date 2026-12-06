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
	&& curl -fsSL -o /tmp/osv.zip https://github.com/google/osv-scanner/releases/latest/download/osv-scanner_linux_amd64.zip \
	&& unzip -q -o /tmp/osv.zip -d /tmp/osv && mv /tmp/osv/osv-scanner /usr/local/bin/osv-scanner && rm -rf /tmp/osv*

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

# Run as non-root — untrusted code gets no write access to system paths.
RUN useradd -m runner && chown -R runner:runner /sandbox
USER runner
WORKDIR /sandbox

ENTRYPOINT ["bun", "/sandbox/runner.ts"]
