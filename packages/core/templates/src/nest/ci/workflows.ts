import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, file } from '../shared/code.js';

// Actions are pinned to full commit SHAs (supply-chain baseline).
const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4';

const install = `      - name: Install
        run: if [ -f package-lock.json ]; then npm ci --ignore-scripts --no-audit --no-fund; else npm install --ignore-scripts --no-audit --no-fund; fi`;

const postgres = (db: string) => `    services:
      postgres:
        image: postgres:17-alpine
        env:
          POSTGRES_USER: postgres
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: ${db}
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s
          --health-timeout 3s
          --health-retries 20`;

// PostgreSQL 17 server tools (initdb, pg_ctl, pg_basebackup) for the point-in-time recovery test, plus the client
// tools and age for backups. No cluster is created: the database under test is the service container.
const pgTools = `      - name: PostgreSQL 17 tools and age
        run: |
          sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
          echo 'create_main_cluster = false' | sudo tee -a /etc/postgresql-common/createcluster.conf
          sudo apt-get install -y --no-install-recommends postgresql-17 age
          echo "PG_BIN=/usr/lib/postgresql/17/bin" >> "$GITHUB_ENV"
          echo "PG_DUMP=/usr/lib/postgresql/17/bin/pg_dump" >> "$GITHUB_ENV"
          echo "PG_RESTORE=/usr/lib/postgresql/17/bin/pg_restore" >> "$GITHUB_ENV"
          echo "PSQL=/usr/lib/postgresql/17/bin/psql" >> "$GITHUB_ENV"`;

/** Starts a disposable Keycloak for the integration test (service containers cannot pass start-dev). */
export const KEYCLOAK_IMAGE = 'quay.io/keycloak/keycloak:26.4';
const keycloak = `      - name: Keycloak integration (real server)
        env:
          KEYCLOAK_TEST_URL: http://localhost:8080
        run: |
          docker run -d --name keycloak -p 8080:8080 -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin ${KEYCLOAK_IMAGE} start-dev
          for i in $(seq 1 60); do curl -sf "$KEYCLOAK_TEST_URL/realms/master" >/dev/null && break; sleep 3; done
          npm run test:keycloak`;

/** .github/workflows/ci.generated.yml — lint, build and every generated test against real PostgreSQL. */
export function ciWorkflow(m: ProjectModel): string {
  const db = `${m.name.replace(/-/g, '_')}_test`;
  return file(`${GENERATED_HASH}
name: CI
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  build-and-test:
    runs-on: ubuntu-latest
    timeout-minutes: 30
${postgres(db)}
    env:
      NODE_ENV: test
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/${db}
      DATABASE_SSL: 'false'
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - uses: ${SETUP_NODE}
        with:
          node-version: 22
${install}
      - run: npm run lint
      - run: npm run build
      - name: Unit, API contract${m.tenancy.mode === 'shared' ? ', tenant isolation' : ''} and security tests (real PostgreSQL)
        run: npm test
${m.auth.mode === 'keycloak' ? keycloak + '\n' : ''}${pgTools}
      - name: Disaster recovery (encrypted backup, restore${m.dr.pointInTimeRecovery ? ', point-in-time recovery' : ''}${m.tenancy.mode === 'shared' ? ', tenant restore' : ''}, RPO/RTO)
        run: npm run test:dr
`);
}

/** .github/workflows/security.generated.yml */
export function securityWorkflow(): string {
  return file(`${GENERATED_HASH}
name: Security
on:
  push:
    branches: [main]
  pull_request:
  schedule:
    - cron: '17 4 * * 1'
permissions:
  contents: read
jobs:
  dependencies:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - uses: ${SETUP_NODE}
        with:
          node-version: 22
${install}
      - name: Known vulnerabilities (high and critical fail the build)
        run: npm audit --audit-level=high
      - name: No secrets committed
        run: |
          if git ls-files | grep -E '(^|/)\\.env$|\\.pem$|\\.key$|id_rsa'; then echo "secret-like files are tracked" && exit 1; fi
          if git grep -nE '(BEGIN (RSA|EC|OPENSSH) PRIVATE KEY|AKIA[0-9A-Z]{16})' -- . ':!*.generated.yml'; then echo "possible secret in the repository" && exit 1; fi
`);
}

/** .github/workflows/dr-drill.generated.yml — scheduled restore drill (disasterRecovery.restoreDrill). */
export function drDrillWorkflow(m: ProjectModel): string {
  const db = `${m.name.replace(/-/g, '_')}_drill`;
  return file(`${GENERATED_HASH}
# ${m.dr.restoreDrill} restore drill: migrate, back up (encrypted), restore into a scratch database, verify, measure RPO/RTO.
# This drill uses a disposable database; point DRILL_ADMIN_URL at your recovery environment to drill real backups.
name: DR drill
on:
  schedule:
    - cron: '${m.dr.drillCron}'
  workflow_dispatch:
permissions:
  contents: read
jobs:
  restore-drill:
    runs-on: ubuntu-latest
    timeout-minutes: ${Math.max(15, Math.min(360, m.dr.rtoMinutes + 15))}
${postgres(db)}
    env:
      NODE_ENV: test
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/${db}
      DATABASE_SSL: 'false'
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - uses: ${SETUP_NODE}
        with:
          node-version: 22
${install}
${pgTools}
      - run: npm run build && npm run migration:run
      - name: Restore drill
        run: npm run test:dr
`);
}
