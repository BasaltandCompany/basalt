# ═══ Builder: install + compile ═══
# Build context is the REPO ROOT (ci.yml + fly.yml pass --dockerfile
# web/Dockerfile): the app imports the @basaltac/ui workspace package
# from packages/ui. Deploys only go through PRs (fly.yml auto-deploys
# main after CI). To verify a build without releasing, run this from the
# repo root — from web/ the COPY of packages/ui/package.json fails:
#   flyctl deploy --build-only --push --config web/fly.toml --dockerfile web/Dockerfile
FROM oven/bun:1.5 AS builder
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
# AOT server: SSR code + all npm deps + dist/client + api fonts embedded in one
# executable. `bun compile` type-checks and builds for the build platform only —
# this RUN always executes inside the linux builder (CI + fly remote builder).
RUN bun compile --production --trim --asset dist/client --asset src/routes/api/fonts scripts/bun-server.ts --outfile dist/basalt-server \
    && bun compile --production --trim --asset dist/client --asset src/routes/api/fonts scripts/aot-probe.ts --outfile dist/aot-probe
# Build-time gate: the probe must pass inside the linux builder (loro wasm,
# pdfkit .afm, embedded fonts, wreq NAPI addon) before the runner is assembled.
# It runs on node_modules at /app/web — the exact path the runner re-creates
# for pdfkit's __dirname, so the mechanism is validated without shipping the
# 120MB probe exe.
RUN ./dist/aot-probe

# ═══ pi (headless review brain for the reviewer lanes) ═══
# Installed in a node stage exactly like the proven basalt-reviewer image;
# the runner copies the binary + runtime out of here. Declared BEFORE the
# runner stage so COPY --from references stay forward-free.
FROM node:24-bookworm-slim AS pi
RUN npm install -g @earendil-works/pi-coding-agent # scripts required — newer pi generates cli-runtime.js at install

# alpine is a hard blocker for the builder: @solidjs/compiler ships no musl
# native binary and its wasm32-wasi fallback fails to initialize under bun.
# The runner stays debian (glibc, matching the exe + pi's node binary); the
# ffmpeg win comes from static binaries instead of the apt dependency stack.
FROM debian:bookworm-slim AS runner
WORKDIR /app
# debian-slim ships no CA trust store (oven/bun did) — git/gh in the pi lanes
# and anything resolving the system store needs it for outbound TLS.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Static ffmpeg/ffprobe: re-encodes oversized meeting audio before Supabase
# upload (the Free plan caps every storage object at 50MB globally) and
# splices meeting drafts in /admin/meetings. Static binaries replace the
# 406MB debian apt dependency stack.
COPY --from=mwader/static-ffmpeg@sha256:a8090df5f5608daef387e1b2e93b98aaacb4d92153ad904e7d715c725724fca4 /ffmpeg /ffprobe /usr/local/bin/

# The AOT binary embeds server code, npm deps, dist/client and the api fonts.
COPY --from=builder /app/web/dist/basalt-server ./web/dist/basalt-server
# pdfkit reads .afm metrics via its absolute build-time __dirname (/app/web/...)
# — the runner carries just that tiny data dir at the identical path.
COPY --from=builder /app/web/node_modules/pdfkit/js/data ./web/node_modules/pdfkit/js/data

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
CMD ["./dist/basalt-server"]
