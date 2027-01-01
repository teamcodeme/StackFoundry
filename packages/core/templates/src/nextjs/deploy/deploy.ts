/**
 * The Next.js web container: the standalone Node server, as an unprivileged user on a read-only root file system.
 * Security headers come from next.config, the per-request CSP from src/proxy.ts (ADR 0020).
 */
import type { ProjectModel } from '../../nest/model.js';
import { GENERATED_HASH, file } from '../../nest/shared/code.js';
import { stackOf } from '../../nest/shared/stack.js';

/** apps/web/Dockerfile.generated */
export function nextDockerfile(m: ProjectModel): string {
  return file(`# syntax=docker/dockerfile:1
${GENERATED_HASH}
# Build from the project root: docker build -f apps/web/Dockerfile.generated .
FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json* ./
${stackOf(m).language === 'nodejs' ? 'COPY apps/api/package.json apps/api/\n' : ''}COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN --mount=type=cache,target=/root/.npm if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN npm run build -w apps/web

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \\
    NEXT_TELEMETRY_DISABLED=1 \\
    PORT=8080 \\
    HOSTNAME=0.0.0.0 \\
    API_UPSTREAM=http://api:3000
WORKDIR /app
# Root-owned files, run as the unprivileged node user: the app cannot change its own code.
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
# ${m.title}: see apps/web/src/proxy.ts and next.config.generated.ts for the CSP, the headers and the /api proxy.
CMD ["node", "apps/web/server.js"]
`);
}

/** apps/web/Dockerfile.generated.dockerignore */
export function nextDockerignore(): string {
  return file(`${GENERATED_HASH}
# Applies to docker build -f apps/web/Dockerfile.generated (BuildKit).
**/node_modules
**/.next
**/dist
**/dist-test
**/.env
**/.env.*
!**/.env.example
.git
.stackfoundry
disaster-recovery/backups
tests/generated/e2e/results
`);
}
