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
# The web server forwards /v1/* to the API; Next.js fixes the rewrite target at build time.
ARG INTERNAL_API_URL=http://server:4000
ENV INTERNAL_API_URL=$INTERNAL_API_URL
RUN pnpm --filter @kinetics/web build
WORKDIR /repo/apps/web
EXPOSE 3000
USER node
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
