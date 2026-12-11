# Build context: repository root.  docker build -f apps/server/Dockerfile .
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY packages/field/package.json packages/field/
COPY packages/telemetry/package.json packages/telemetry/
RUN pnpm install --frozen-lockfile --prod --filter @kinetics/server...
COPY packages/field packages/field
COPY packages/telemetry packages/telemetry
COPY apps/server apps/server
WORKDIR /repo/apps/server
ENV HOST=0.0.0.0 PORT=4000
EXPOSE 4000
USER node
CMD ["node_modules/.bin/tsx", "src/index.ts"]
