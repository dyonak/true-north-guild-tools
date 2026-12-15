# One image for every service; docker-compose.yml picks the command.
FROM node:22-alpine AS base
RUN apk add --no-cache postgresql17-client tzdata \
 && corepack enable
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/bot/package.json apps/bot/
COPY apps/web/package.json apps/web/
COPY apps/backup/package.json apps/backup/
COPY packages/config/package.json packages/config/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @tn/web build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app /app
