# Basalt Reviewer sandbox — the ONLY thing an ephemeral Fly Machine runs.
# Untrusted client PR code executes here: fresh machine per job, no inbound,
# auto-destroy, no basalt secrets (only a short-lived installation token).
FROM node:24-bookworm-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends bash ca-certificates curl git ripgrep unzip \
	&& rm -rf /var/lib/apt/lists/*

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
