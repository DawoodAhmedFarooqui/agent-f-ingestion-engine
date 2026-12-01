# Image for the ingestion engine (API + CLI). The customer export is NOT copied into the image:
# docker-compose.yml mounts ./export read-only at run time.
FROM node:22-slim
# Prisma's migration engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Dependencies first (cached layer). The api postinstall runs `prisma generate`, which needs the schema.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
COPY apps/web/package.json apps/web/
RUN npm ci

COPY apps/api apps/api
COPY apps/web apps/web
COPY scripts scripts
# The API serves the built review UI (apps/web/dist) on the same port.
RUN npm run build -w apps/api && npm run build -w apps/web

ENV PRISMA_HIDE_UPDATE_MESSAGE=1
CMD ["sh", "scripts/start.sh"]
