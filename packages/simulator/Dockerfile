# Build context: repository root.  docker build -f packages/simulator/Dockerfile .
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json .npmrc ./
COPY packages/simulator/package.json packages/simulator/
COPY packages/field/package.json packages/field/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/playbook/package.json packages/playbook/
# Tests only (devDependency): the install needs its manifest.
COPY packages/metrics/package.json packages/metrics/
RUN pnpm install --frozen-lockfile --filter @kinetics/simulator...
COPY packages/field packages/field
COPY packages/telemetry packages/telemetry
COPY packages/playbook packages/playbook
COPY packages/simulator packages/simulator
WORKDIR /repo/packages/simulator
USER node
ENTRYPOINT ["node_modules/.bin/tsx", "src/cli.ts"]
