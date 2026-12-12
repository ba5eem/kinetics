# Build context: repository root.  docker build -f apps/web/Dockerfile .
FROM node:22-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json .npmrc ./
COPY apps/web/package.json apps/web/
COPY packages/field/package.json packages/field/
COPY packages/metrics/package.json packages/metrics/
COPY packages/playbook/package.json packages/playbook/
COPY packages/telemetry/package.json packages/telemetry/
RUN pnpm install --frozen-lockfile --filter @kinetics/web...
COPY packages/field packages/field
COPY packages/metrics packages/metrics
COPY packages/playbook packages/playbook
COPY packages/telemetry packages/telemetry
COPY apps/web apps/web
# The browser-visible API address is inlined at build time.
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN pnpm --filter @kinetics/web build
WORKDIR /repo/apps/web
EXPOSE 3000
USER node
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
