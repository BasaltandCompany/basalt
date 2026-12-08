# ═══ Builder: install + compile ═══
# Build context is the REPO ROOT (ci.yml + fly.yml pass --dockerfile
# web/Dockerfile): the app imports the @basaltac/ui workspace package
# from packages/ui. Deploys only go through PRs (fly.yml auto-deploys
# main after CI). To verify a build without releasing, run this from the
# repo root — from web/ the COPY of packages/ui/package.json fails:
#   flyctl deploy --build-only --push --config web/fly.toml --dockerfile web/Dockerfile
FROM oven/bun:1.4 AS builder
WORKDIR /app

COPY package.json bun.lock* bun.lockb* ./
COPY web/package.json web/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN bun install

COPY . .
WORKDIR /app/web
# dummy url: db/index.ts throws at import without it. Marketing prerender
# (postbuild) never queries the DB, so the dummy is fine; the boot scheduler's
# failed tick is caught+logged. Runtime uses the real fly secret.
ENV DATABASE_URL=postgres://dummy@localhost:5/dummy
RUN bun run build

# ═══ pi (headless review brain for the reviewer lanes) ═══
# Installed in a node stage exactly like the proven basalt-reviewer image;
# the runner copies the binary + runtime out of here. Declared BEFORE the
# runner stage so COPY --from references stay forward-free.
FROM node:24-bookworm-slim AS pi
RUN npm install -g @earendil-works/pi-coding-agent # scripts required — newer pi generates cli-runtime.js at install

# ═══ Runner: prod deps + compiled output ═══
FROM oven/bun:1.4 AS runner
WORKDIR /app

# ffmpeg: re-encodes oversized meeting audio before Supabase upload
# (Free plan caps every storage object at 50MB globally) + splices meeting
# drafts in /admin/meetings.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# The SSR bundle externalizes node_modules deps, and bun nests the app's
# deps under web/node_modules (root keeps only workspace links) — copy both.
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/web/node_modules ./web/node_modules

COPY --from=builder /app/web/dist ./web/dist
COPY --from=builder /app/packages/ui ./packages/ui

# web/scripts holds bun-server.ts (the production entry) and prerender.ts
COPY --from=builder /app/web/scripts ./web/scripts

# pi + its minimal agent dir (OpenCode Zen provider, key from env at
# runtime) baked in from sandbox/pi-config.
# docker COPY resolves symlinks to file content — /usr/local/bin/pi must be a
# real symlink or node can't resolve its sibling cli-runtime.js module.
COPY --from=pi /usr/local/bin/node /usr/local/bin/node
COPY --from=pi /usr/local/lib/node_modules/@earendil-works/pi-coding-agent /usr/local/lib/node_modules/@earendil-works/pi-coding-agent
RUN ln -sf /usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js /usr/local/bin/pi
COPY --from=builder /app/sandbox/pi-config ./sandbox/pi-config
ENV PI_CODING_AGENT_DIR=/app/sandbox/pi-config


EXPOSE 3000
ENV HOST=0.0.0.0 PORT=3000 NODE_ENV=production
WORKDIR /app/web
CMD ["bun", "scripts/bun-server.ts"]
