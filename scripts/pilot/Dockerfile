# Build dependencies with network access before any test data or keys exist.
FROM node:24-bookworm AS node
FROM oven/bun:1.4.2 AS bun
FROM ubuntu:24.04
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV PATH="/usr/lib/postgresql/16/bin:${PATH}" PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    postgresql-16 ca-certificates curl jq libdigest-sha-perl netcat-openbsd python3 openssl \
    && rm -rf /var/lib/apt/lists/* /var/lib/postgresql/16/main
WORKDIR /opt/drill/bitaxe-turnstile-system
COPY gate/package.json gate/bun.lock ./
RUN bun install --ignore-scripts --frozen-lockfile --production
WORKDIR /opt/drill/bitaxe-worker-management
COPY management/package.json management/bun.lock ./
RUN bun install --ignore-scripts --frozen-lockfile && \
    node node_modules/playwright-core/cli.js install --with-deps chromium --no-shell && \
    mkdir -p /opt/google/chrome && \
    ln -s "$(node -p 'require("playwright-core").chromium.executablePath()')" /opt/google/chrome/chrome && \
    rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://bitcoincore.org/bin/bitcoin-core-31.1/bitcoin-31.1-x86_64-linux-gnu.tar.gz -o /opt/core.tar.gz && \
    echo "b80d9c3e04da78fb6f0569685673418cf686fadba9042d926d13fb87ff503f9e  /opt/core.tar.gz" | sha256sum -c -
COPY bin/ /usr/local/bin/
COPY gate/ ../bitaxe-turnstile-system/
COPY pool/ ../hydrapool-p1-port/
COPY management/ ./
RUN printf 'regtest\n' >/run/bwg-chain && mkdir -p /opt/drill/bitaxe-turnstile-system/target/debug && \
    cd /opt/drill/bitaxe-turnstile-system/target/debug && \
    ln -s /usr/local/bin/gate-authority . && ln -s /usr/local/bin/pool-adapter . && ln -s /usr/local/bin/reference-service .
WORKDIR /opt/drill/bitaxe-infrastructure
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nginx libnginx-mod-stream && rm -rf /var/lib/apt/lists/*
USER ubuntu
