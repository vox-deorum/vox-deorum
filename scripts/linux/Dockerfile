FROM node:22-bookworm-slim AS node
FROM ubuntu:24.04
COPY --from=node /usr/local/ /usr/local/
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wine wine64 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/vd
COPY package*.json ./
COPY bridge-service/package.json bridge-service/
COPY mcp-server/package.json mcp-server/
COPY vox-agents/package.json vox-agents/
COPY patches/ patches/
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY . .
RUN node vox-agents/dist/portable/validate.js --runtime && mkdir /results && touch /opt/vd-config.json
USER ubuntu
ENTRYPOINT ["/bin/bash", "/opt/vd/batch.sh"]
