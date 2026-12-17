# syntax=docker/dockerfile:1.7
# One image for the API and the worker:
#   API:     node dist/main.js        (default)
#   Worker:  node dist/worker.js
#   Migrate: node dist/database/migrate.js   (the stack's one-shot migrate service; see vsla-infra/coolify)
#
# While @vsla/rules is a path dependency (link:../vsla-rules), pass it as a named build context:
#   docker build --build-context rules=../vsla-rules -t vsla-api .
# Once it is published to GitHub Packages, drop the two "rules" lines and pass NPM_TOKEN as a build secret.

ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable

FROM base AS build
COPY --from=rules . /src/vsla-rules
RUN --mount=type=cache,id=pnpm,target=/pnpm/store cd /src/vsla-rules && pnpm install --frozen-lockfile && pnpm build
WORKDIR /src/vsla-api
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production PORT=3000
RUN addgroup -S app && adduser -S app -G app
COPY --from=build /src/vsla-rules/package.json /src/vsla-rules/package.json
COPY --from=build /src/vsla-rules/dist /src/vsla-rules/dist
WORKDIR /src/vsla-api
COPY --from=build --chown=app:app /src/vsla-api/package.json ./
COPY --from=build --chown=app:app /src/vsla-api/node_modules ./node_modules
COPY --from=build --chown=app:app /src/vsla-api/dist ./dist
COPY --from=build --chown=app:app /src/vsla-api/drizzle ./drizzle
COPY --from=build --chown=app:app /src/vsla-api/data ./data
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
CMD ["node", "dist/main.js"]
