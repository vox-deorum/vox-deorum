FROM node:22-bookworm-slim AS node
FROM ubuntu:24.04
COPY --from=node /usr/local/ /usr/local/
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wine wine64 python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*
# Tracking runtime for VDRL's Puma workers, which run their W&B tracker from this image beside the games. The
# version follows wandb in VDRL's learning/requirements.txt. The games never use it, and no key enters the image.
RUN python3 -m venv /opt/vd-python && /opt/vd-python/bin/pip install --no-cache-dir "wandb>=0.28.2" \
    && /opt/vd-python/bin/python -c "import wandb" && mkdir /opt/vd-tracker /opt/vd-wandb

WORKDIR /opt/vd
COPY package*.json ./
COPY bridge-service/package.json bridge-service/
COPY mcp-server/package.json mcp-server/
COPY vox-agents/package.json vox-agents/
COPY patches/ patches/
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY . .
RUN node vox-agents/dist/portable/validate.js --runtime && mkdir /results /recordings && touch /opt/vd-config.json
USER ubuntu
ENTRYPOINT ["/bin/bash", "/opt/vd/batch.sh"]
