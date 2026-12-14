# Build context: repository root.  docker build -f apps/web/Dockerfile .
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
# Copied files keep their checkout modes; a private checkout (0700 directories, 0600 files) would leave
# root-owned sources the non-root runtime user cannot read, so the runtime user owns them (audit #2).
COPY --chown=node:node pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json .npmrc ./
COPY --chown=node:node apps/web/package.json apps/web/
COPY --chown=node:node packages/field/package.json packages/field/
COPY --chown=node:node packages/metrics/package.json packages/metrics/
COPY --chown=node:node packages/playbook/package.json packages/playbook/
COPY --chown=node:node packages/telemetry/package.json packages/telemetry/
RUN pnpm install --frozen-lockfile --filter @kinetics/web...
COPY --chown=node:node packages/field packages/field
COPY --chown=node:node packages/metrics packages/metrics
COPY --chown=node:node packages/playbook packages/playbook
COPY --chown=node:node packages/telemetry packages/telemetry
COPY --chown=node:node apps/web apps/web
# The web server forwards /v1/* to the API; Next.js fixes the rewrite target at build time.
ARG INTERNAL_API_URL=http://server:4000
ENV INTERNAL_API_URL=$INTERNAL_API_URL
RUN pnpm --filter @kinetics/web build
WORKDIR /repo/apps/web
EXPOSE 3000
USER node
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
