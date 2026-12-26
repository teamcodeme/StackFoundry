import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, GENERATED_TS, SCAFFOLD_TS, file } from '../shared/code.js';

export interface PackageManifest {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
}

const sorted = (o: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));

/** apps/api/package.json — shared: dependencies and scripts are generated; keys you add are kept on regeneration. */
export function apiPackageJson(m: ProjectModel, deps: PackageManifest): string {
  return file(JSON.stringify({
    name: `@${m.name}/api`,
    version: '0.1.0',
    private: true,
    license: 'UNLICENSED',
    type: 'module',
    engines: { node: '>=22.14.0' },
    scripts: {
      // Output folders are emptied first: after a regeneration removes or renames a file, its stale compiled copy
      // must not be started or tested.
      build: "node -e \"require('node:fs').rmSync('dist',{recursive:true,force:true})\" && tsc -p tsconfig.json",
      start: 'node dist/main.js',
      'migration:run': 'node dist/database/migrate.generated.js',
      ...((m.tenancy.mode === 'database' || m.tenancy.mode === 'hybrid') ? {
        'tenants:status': 'node dist/database/tenants.generated.js status',
        'tenants:migrate': 'node dist/database/tenants.generated.js migrate',
        'tenants:provision': 'node dist/database/tenants.generated.js provision',
        'tenants:revert': 'node dist/database/tenants.generated.js revert',
        'tenants:watch': 'node dist/database/tenants.generated.js watch',
        ...(m.tenancy.mode === 'hybrid' ? { 'tenants:move': 'node dist/database/tenants.generated.js move' } : {}),
      } : {}),
      ...(m.identity ? {
        'user:create': 'node dist/identity/manage-users.generated.js create',
        'user:password': 'node dist/identity/manage-users.generated.js password',
        'user:disable': 'node dist/identity/manage-users.generated.js disable',
        'user:enable': 'node dist/identity/manage-users.generated.js enable',
      } : {}),
      lint: 'eslint .',
      typecheck: 'tsc -p tsconfig.json --noEmit',
      'test:build': "node -e \"require('node:fs').rmSync('dist-test',{recursive:true,force:true})\" && tsc -p tsconfig.test.generated.json",
      'test:unit': 'npm run test:build && node --test "dist-test/apps/api/src/**/*.spec.js"',
      'test:contract': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/contract/**/*.test.js"',
      'test:security': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/security/**/*.test.js"',
      'test:dr': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/disaster-recovery/**/*.test.js"',
      ...(m.auth.mode === 'keycloak' ? { 'test:keycloak': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/security/keycloak.integration.test.js"' } : {}),
      ...(m.messaging ? { 'test:messaging': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/messaging/**/*.test.js"' } : {}),
      ...(m.search ? { 'test:search': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/search/**/*.test.js"' } : {}),
      ...(m.documents ? { 'test:documents': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/documents/**/*.test.js"' } : {}),
      ...(m.tenancy.mode !== 'single' ? { 'test:tenancy': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/generated/tenancy/**/*.test.js"' } : {}),
      'test:custom': 'npm run test:build && node --test --test-concurrency=1 "dist-test/tests/custom/**/*.test.js"',
      test: `npm run test:build && node --test --test-concurrency=1 "dist-test/apps/api/src/**/*.spec.js" "dist-test/tests/generated/contract/**/*.test.js" "dist-test/tests/generated/security/**/*.test.js"${m.tenancy.mode !== 'single' ? ' "dist-test/tests/generated/tenancy/**/*.test.js"' : ''}${m.messaging ? ' "dist-test/tests/generated/messaging/**/*.test.js"' : ''}${m.search ? ' "dist-test/tests/generated/search/**/*.test.js"' : ''}${m.documents ? ' "dist-test/tests/generated/documents/**/*.test.js"' : ''}${m.storage ? ' "dist-test/tests/generated/storage/**/*.test.js"' : ''}${m.topology?.references?.length ? ' "dist-test/tests/generated/federation/**/*.test.js"' : ''}${m.graphql ? ' "dist-test/tests/generated/graphql/**/*.test.js"' : ''}${m.grpc ? ' "dist-test/tests/generated/grpc/**/*.test.js"' : ''}${m.serverless ? ' "dist-test/tests/generated/serverless/**/*.test.js"' : ''}${m.observability.metering ? ' "dist-test/tests/generated/usage/**/*.test.js"' : ''}`,
    },
    dependencies: sorted(deps.dependencies),
    devDependencies: sorted(deps.devDependencies),
  }, null, 2));
}

export function apiTsconfigGenerated(): string {
  return file(JSON.stringify({
    $comment: 'Generated by StackFoundry. Do not edit: put your changes in tsconfig.json, which extends this file.',
    compilerOptions: {
      target: 'ES2023',
      lib: ['ES2023'],
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      noImplicitOverride: true,
      noUnusedLocals: true,
      noFallthroughCasesInSwitch: true,
      useUnknownInCatchVariables: true,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      declaration: false,
      sourceMap: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      types: ['node'],
      rootDir: 'src',
      outDir: 'dist',
    },
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.spec.ts', 'node_modules', 'dist', 'dist-test'],
  }, null, 2));
}

export function apiTsconfigCustom(): string {
  return file(JSON.stringify({
    $comment: 'Scaffolded once by StackFoundry. This file is yours: regeneration never overwrites it.',
    extends: './tsconfig.generated.json',
    compilerOptions: {},
  }, null, 2));
}

/** Compiles sources plus tests/generated and tests/custom into dist-test/ for `node --test`. */
export function apiTsconfigTest(m?: ProjectModel): string {
  return file(JSON.stringify({
    $comment: 'Generated by StackFoundry. Do not edit.',
    extends: './tsconfig.json',
    compilerOptions: { rootDir: '../..', outDir: 'dist-test', noUnusedLocals: false },
    include: ['src/**/*.ts', '../../tests/generated/**/*.ts', '../../tests/custom/**/*.ts'],
    // Browser E2E tests run with Playwright from apps/web.
    exclude: ['node_modules', 'dist', 'dist-test', ...(m?.frontend ? ['../../tests/generated/e2e/**'] : [])],
  }, null, 2));
}

export function eslintGenerated(): string {
  return file(`${GENERATED_TS}
// Base lint rules. Add yours in eslint.config.mjs, which spreads this config.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'dist-test/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
    },
  },
);
`);
}

export function eslintCustom(): string {
  return file(`${SCAFFOLD_TS}
import generated from './eslint.config.generated.mjs';

export default [...generated];
`);
}

/**
 * database/migrate.generated.ts — runs pending migrations (deployments, the DR restore drill, safe-migrate).
 *   (no argument)  apply every pending migration, each in its own transaction
 *   --status       print {"applied":n,"pending":n,"names":[…pending]} as JSON
 *   --revert <n>   run down() of the last n applied migrations, newest first
 */
export function migrateScript(m?: ProjectModel): string {
  const perDatabase = m?.tenancy.mode === 'database' || m?.tenancy.mode === 'hybrid';
  return file(`${GENERATED_TS}
import 'reflect-metadata';
import dataSource from './data-source.generated.js';${perDatabase ? `
import { TENANT_MIGRATIONS, TenantMigrator } from './tenant-migrator.generated.js';

// Database tenancy (ADR 0023): the control database first, then every tenant database (the [tenant] part of each
// migration). --status counts tenant databases that are behind as one pending step; --revert reverts the same
// migrations in the tenant databases first.` : ''}

const [command, value] = process.argv.slice(2);
// Never apply migrations as a side effect of connecting: --status must not change the schema (safe-migrate reads
// it before taking the pre-migration backup).
dataSource.setOptions({ migrationsRun: false });
await dataSource.initialize();${perDatabase ? `
const tenants = await TenantMigrator.open();` : ''}
try {
  if (command === '--status') {
    const executed = await dataSource.query('SELECT name FROM migrations').catch(() => [] as { name: string }[]) as { name: string }[];
    const done = new Set(executed.map(r => r.name));
    const pending = dataSource.migrations.map(m => m.name ?? m.constructor.name).filter(n => !done.has(n));${perDatabase ? `
    const registry = await tenants.status().catch(() => []);
    const behind = registry.filter(t => t.status === 'provisioning' || t.version !== TENANT_MIGRATIONS.length).length;
    if (!pending.length && behind) pending.push(\`\${behind} tenant database(s)\`);
    console.log(JSON.stringify({ applied: done.size, pending: pending.length, names: pending, tenantsBehind: behind }));` : `
    console.log(JSON.stringify({ applied: done.size, pending: pending.length, names: pending }));`}
  } else if (command === '--revert') {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) throw new Error('--revert needs a positive number of migrations');${perDatabase ? `
    // The control migrations to revert, newest first: the same names are reverted in every tenant database first.
    const executed = await dataSource.query('SELECT name FROM migrations ORDER BY id DESC LIMIT $1', [count]) as { name: string }[];
    await tenants.revert(executed.map(r => r.name));` : ''}
    for (let i = 0; i < count; i++) await dataSource.undoLastMigration({ transaction: 'each' });
    console.log(\`Reverted \${count} migration(s).\`);
  } else if (command === undefined) {
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    console.log(\`Applied \${applied.length} migration(s).\`);${perDatabase ? `
    const result = await tenants.migrate();
    console.log(\`Tenant databases: \${result.provisioned.length} provisioned, \${result.migrated.length} migrated, \${result.current} current, \${result.failed.length} failed.\`);
    if (result.failed.length) throw new Error('tenant migration failed: ' + JSON.stringify(result.failed));` : ''}
  } else {
    throw new Error(\`unknown option \${command}; use --status or --revert <n>\`);
  }
} finally {${perDatabase ? `
  await tenants.close();` : ''}
  await dataSource.destroy();
}
`);
}

/** apps/api/Dockerfile.generated — multi-stage, non-root, no build tools or secrets in the final image. */
export function dockerfile(): string {
  return file(`# syntax=docker/dockerfile:1
${GENERATED_HASH}
# Build from the project root: docker build -f apps/api/Dockerfile.generated .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
RUN --mount=type=cache,target=/root/.npm if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
COPY apps/api apps/api
RUN npm run build -w apps/api && npm prune --omit=dev --ignore-scripts

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apk add --no-cache tini && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY --from=build --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=root:root /app/apps/api/dist ./apps/api/dist
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:3000/api/health/live || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
`);
}

/** apps/api/Dockerfile.generated.dockerignore — BuildKit reads <Dockerfile>.dockerignore next to the Dockerfile. */
export function apiDockerignore(): string {
  return file(`${GENERATED_HASH}
# Applies to docker build -f apps/api/Dockerfile.generated (BuildKit).
**/node_modules
**/dist
**/dist-test
**/.env
**/.env.*
!**/.env.example
.git
.stackfoundry
disaster-recovery/backups
`);
}

export type { ProjectModel };
