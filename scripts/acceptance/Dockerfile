# Build from the reviewed trial source and pinned release exports, never a running service.
FROM oven/bun:1.4.2 AS assets
WORKDIR /build
COPY management/package.json management/bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY candidate/web web
COPY candidate/vite.config.ts .
ARG BUNDLE
RUN BUILD_REVISION=$BUNDLE BUILD_TIME=2026-12-29T00:00:00Z bun --bun vite build

FROM oven/bun:1.4.2 AS service
WORKDIR /build
COPY management/package.json management/bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts

FROM ubuntu:24.04
ENV PATH="/usr/lib/postgresql/16/bin:${PATH}"
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    postgresql-16 ca-certificates openssl && rm -rf /var/lib/apt/lists/* /var/lib/postgresql/16/main
COPY --from=service /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /opt/trial/bitaxe-worker-management
COPY --from=service /build/node_modules node_modules
COPY --from=assets /build/dist dist
COPY candidate/src src
WORKDIR /opt/trial/bitaxe-turnstile-system
COPY bin/gate-authority bin/reference-service bin/pool-adapter target/debug/
COPY gate/reference reference
COPY gate/dist/reference-page dist/reference-page
COPY gate/web/crypto-bytes.ts web/
COPY gate/scripts/serve-gate-origin.ts gate/scripts/deployment-health.ts gate/scripts/gate-deployment-keys.ts scripts/
WORKDIR /opt/trial/bitaxe-infrastructure
COPY infra/scripts/acceptance/front.mjs infra/scripts/acceptance/gate.mjs infra/scripts/acceptance/ledger.mjs infra/scripts/acceptance/routes.mjs infra/scripts/acceptance/runtime.mjs infra/scripts/acceptance/operator.mjs scripts/acceptance/
COPY infra/scripts/preflight/m4.mjs infra/scripts/preflight/pool-earned-server.mjs infra/scripts/preflight/pool-earned-work.mjs scripts/preflight/
COPY infra/scripts/rehearsal/worker.mjs scripts/rehearsal/
COPY infra/.codex/preflight .codex/preflight
COPY infra/scripts/acceptance/boot scripts/acceptance/
RUN printf 'regtest\n' >/run/bwg-chain
USER ubuntu
ENTRYPOINT ["bash","scripts/acceptance/boot"]
CMD ["check"]
