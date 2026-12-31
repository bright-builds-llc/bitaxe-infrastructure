# Disposable offline qualification runtime. No operator credentials or volume in the image.
FROM node:24.13.0-bookworm-slim
RUN apt-get -o Acquire::Retries=3 update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    python3 jq iproute2 netcat-openbsd libdigest-sha-perl libzmq5 procps ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
USER 65534:65534
WORKDIR /tmp
