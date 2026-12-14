# Build context: repository root.  docker build -f apps/server/Dockerfile .
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
# Copied files keep their checkout modes; a private checkout (0700 directories, 0600 files) would leave
# root-owned sources the non-root runtime user cannot read, so the runtime user owns them (audit #2).
COPY --chown=node:node pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json .npmrc ./
COPY --chown=node:node apps/server/package.json apps/server/
COPY --chown=node:node packages/field/package.json packages/field/
COPY --chown=node:node packages/metrics/package.json packages/metrics/
COPY --chown=node:node packages/playbook/package.json packages/playbook/
COPY --chown=node:node packages/telemetry/package.json packages/telemetry/
COPY --chown=node:node packages/simulator/package.json packages/simulator/
RUN pnpm install --frozen-lockfile --prod --filter @kinetics/server...
COPY --chown=node:node packages/field packages/field
COPY --chown=node:node packages/metrics packages/metrics
COPY --chown=node:node packages/playbook packages/playbook
COPY --chown=node:node packages/telemetry packages/telemetry
# The Simulation Lab (P03-M04) runs phantom devices inside the API process.
COPY --chown=node:node packages/simulator packages/simulator
COPY --chown=node:node apps/server apps/server
WORKDIR /repo/apps/server
ENV HOST=0.0.0.0 PORT=4000
EXPOSE 4000
USER node
CMD ["node_modules/.bin/tsx", "src/index.ts"]
