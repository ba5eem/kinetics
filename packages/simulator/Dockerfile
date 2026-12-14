# Build context: repository root.  docker build -f packages/simulator/Dockerfile .
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
# Copied files keep their checkout modes; a private checkout (0700 directories, 0600 files) would leave
# root-owned sources the non-root runtime user cannot read, so the runtime user owns them (audit #2).
COPY --chown=node:node pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json .npmrc ./
COPY --chown=node:node packages/simulator/package.json packages/simulator/
COPY --chown=node:node packages/field/package.json packages/field/
COPY --chown=node:node packages/telemetry/package.json packages/telemetry/
COPY --chown=node:node packages/playbook/package.json packages/playbook/
# Tests only (devDependency): the install needs its manifest.
COPY --chown=node:node packages/metrics/package.json packages/metrics/
RUN pnpm install --frozen-lockfile --filter @kinetics/simulator...
COPY --chown=node:node packages/field packages/field
COPY --chown=node:node packages/telemetry packages/telemetry
COPY --chown=node:node packages/playbook packages/playbook
COPY --chown=node:node packages/simulator packages/simulator
WORKDIR /repo/packages/simulator
USER node
ENTRYPOINT ["node_modules/.bin/tsx", "src/cli.ts"]
