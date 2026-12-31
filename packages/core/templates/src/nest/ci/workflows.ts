import type { ProjectModel } from '../model.js';
import { GENERATED_HASH, file } from '../shared/code.js';
import { GO_RELEASE, JAVA_RELEASE, OSV_SCANNER, stackOf, type BackendLanguage } from '../shared/stack.js';

// Actions are pinned to full commit SHAs (supply-chain baseline).
const CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4';
const SETUP_NODE = 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4';

const SETUP_GO = 'actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff # v5';

/** The language of the API, where Node.js is not enough. */
const LANGUAGE: Readonly<Record<BackendLanguage, string>> = {
  nodejs: '',
  golang: `
      - uses: ${SETUP_GO}
        with:
          go-version: '${GO_RELEASE}'
          check-latest: true
          cache-dependency-path: apps/api/go.sum`,
  // The runners of GitHub have these releases of Java, and Maven.
  java: `
      - name: Java ${JAVA_RELEASE}
        run: |
          echo "JAVA_HOME=$JAVA_HOME_${JAVA_RELEASE}_X64" >> "$GITHUB_ENV"
          echo "$JAVA_HOME_${JAVA_RELEASE}_X64/bin" >> "$GITHUB_PATH"`,
};

/** Node for the contracts, the suites and the scripts of the project; and the language of the API. */
const toolchain = (m: ProjectModel): string => `      - uses: ${SETUP_NODE}
        with:
          node-version: 22${LANGUAGE[stackOf(m).language]}`;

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

/** A disposable Redis/Valkey for the response cache suite (ADR 0026). */
const cacheService = (provider: 'redis' | 'valkey') => `
      cache:
        image: ${provider === 'valkey' ? 'valkey/valkey:8.1-alpine' : 'redis:8.2-alpine'}
        ports:
          - 6379:6379
        options: >-
          --health-cmd "${provider === 'valkey' ? 'valkey-cli' : 'redis-cli'} ping"
          --health-interval 5s
          --health-timeout 3s
          --health-retries 20`;

/** Starts a disposable Keycloak for the integration test (service containers cannot pass start-dev). */
export const KEYCLOAK_IMAGE = 'quay.io/keycloak/keycloak:26.4';
const keycloak = `      - name: Keycloak integration (real server)
        env:
          KEYCLOAK_TEST_URL: http://localhost:8080
        run: |
          docker run -d --name keycloak -p 8080:8080 -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin ${KEYCLOAK_IMAGE} start-dev
          for i in $(seq 1 60); do curl -sf "$KEYCLOAK_TEST_URL/realms/master" >/dev/null && break; sleep 3; done
          npm run test:keycloak`;

/**
 * Full-stack projects: web unit tests, then the real serving path in the browser: the web container (nginx, CSP)
 * in front of the built API, which connects as a role without BYPASSRLS. Built-in identity creates its users here;
 * with an external IdP the browser tests need E2E_* secrets for a test user and run only when they are set.
 */
function webSteps(m: ProjectModel, db: string): string {
  const shared = m.tenancy.mode !== 'single';
  const stack = stackOf(m);
  const users = m.identity ? `
          export STACKFOUNDRY_USER_PASSWORD="$E2E_PASSWORD"
          ${stack.users('create', '"$E2E_USERNAME"', shared ? 'ROLE_USER' : 'ROLE_ADMIN')}${shared ? `
          STACKFOUNDRY_USER_PASSWORD="$E2E_ADMIN_PASSWORD" ${stack.users('create', '"$E2E_ADMIN_USERNAME"', m.tenancy.platformRole)}` : ''}` : '';
  return `      - name: Web unit tests
        run: npm run test:web
      - name: Browser end-to-end tests (web container + API + PostgreSQL)
${m.identity ? '' : "        if: ${{ env.E2E_USERNAME != '' }}\n"}        env:
          NODE_ENV: test
          JWT_SECRET: ${m.auth.mode === 'jwt' ? 'ci-only-secret-0123456789abcdef0123456789abcdef' : "''"}
          E2E_BASE_URL: http://localhost:8080
          E2E_USERNAME: ${m.identity ? 'e2e-user' : '${{ secrets.E2E_USERNAME }}'}
          E2E_PASSWORD: ${m.identity ? 'Browser-Test-Pass-0123456789' : '${{ secrets.E2E_PASSWORD }}'}${m.identity && shared ? `
          E2E_ADMIN_USERNAME: e2e-platform
          E2E_ADMIN_PASSWORD: Platform-Admin-Pass-0123456789` : ''}
        run: |
          psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
          DO $$ BEGIN CREATE ROLE e2e_app LOGIN PASSWORD 'e2e_app' NOSUPERUSER NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
          GRANT USAGE ON SCHEMA public TO e2e_app;
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO e2e_app;
          GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO e2e_app;${m.tenancy.mode === 'schema' ? `
          ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO e2e_app;
          ALTER DEFAULT PRIVILEGES GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO e2e_app;` : ''}
          SQL${users}${m.tenancy.mode === 'database' ? `
          # Database tenancy: the tenant provisioner (owner role) creates tenant databases for the e2e_app role.
          TENANT_APP_ROLE=e2e_app nohup ${stackOf(m).tenants.program} watch 2 > tenants-e2e.log 2>&1 &` : ''}
          DATABASE_URL=postgres://e2e_app:e2e_app@localhost:5432/${db} DATABASE_MIGRATIONS_RUN=false TRUST_PROXY=true${m.identity ? ' RATE_LIMIT_LOGIN_PER_MINUTE=1000' : ''} \\
            nohup ${stack.program} > api-e2e.log 2>&1 &
          docker build -f apps/web/Dockerfile.generated -t web-e2e .
          docker run -d --name web-e2e --network host --read-only --tmpfs /tmp -e API_UPSTREAM=http://127.0.0.1:3000 web-e2e
          for i in $(seq 1 60); do curl -sf http://localhost:8080/api/health/ready >/dev/null && break; sleep 2; done
          npm exec -w apps/web -- playwright install --with-deps chromium
          npm run test:e2e
      - name: E2E logs
        if: failure()
        run: |
          cat api-e2e.log || true${m.tenancy.mode === 'database' ? `
          cat tenants-e2e.log || true` : ''}
          docker logs web-e2e || true
      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        if: failure()
        with:
          name: e2e-results
          path: tests/generated/e2e/results
          retention-days: 7`;
}

const ciBroker = (m: ProjectModel): string => (m.messaging?.provider === 'mqtt' ? 'mqtt://ci:ci-only-password@localhost:1883' : 'nats://ci:ci-only-password@localhost:4222');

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
${postgres(db)}${m.cache ? cacheService(m.cache.provider) : ''}
    env:
      NODE_ENV: test
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/${db}
      DATABASE_SSL: 'false'${stackOf(m).language !== 'nodejs' ? `
      # The tests of ${stackOf(m).language === 'golang' ? 'apps/api/internal/platform' : 'the platform package'} make themselves a schema here.
      TEST_DATABASE_URL: postgres://postgres:postgres@localhost:5432/${db}?sslmode=disable` : ''}${m.cache ? `
      # ${stackOf(m).language !== 'nodejs' ? 'The tests of the cache run' : 'The response cache suite (tests/generated/security/cache.test.ts) runs'} against this disposable server.
      TEST_CACHE_URL: redis://localhost:6379` : ''}${m.messaging ? `
      # The messaging tests run against this disposable ${m.messaging.provider === 'mqtt' ? 'MQTT' : 'NATS'} server.
      TEST_MESSAGING_URL: ${ciBroker(m)}${stackOf(m).language !== 'nodejs' ? `
      MESSAGING_URL: ${ciBroker(m)}` : ''}` : ''}${m.search ? `
      # ${stackOf(m).language !== 'nodejs' ? 'The tests of the search run' : 'The search suite (tests/generated/search/search.test.ts) runs'} against this disposable Elasticsearch.
      TEST_SEARCH_URL: http://elastic:ci-only-password@localhost:9200` : ''}${m.documents ? `
      # Document entities (ADR 0044) and their recovery drill run against this disposable MongoDB.
      TEST_MONGO_URL: mongodb://ci:ci-only-password@localhost:27017/?authSource=admin` : ''}${m.storage ? `
      # ${stackOf(m).language !== 'nodejs' ? 'The tests of the files run' : 'The object storage suite (tests/generated/storage/object-storage.test.ts) runs'} against this disposable S3 server.
      TEST_STORAGE_URL: http://ci:ci-only-password@localhost:8333` : ''}
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
${toolchain(m)}
${install}
      - run: npm run lint
      - run: npm run build${m.messaging?.provider === 'mqtt' ? `
      - name: Mosquitto MQTT 5 broker (service containers cannot pass a command)
        run: |
          docker run -d --name mqtt --user 1883:1883 -p 127.0.0.1:1883:1883 eclipse-mosquitto:2.0 sh -c 'mosquitto_passwd -b -c /tmp/passwd ci ci-only-password && printf "listener 1883\\nallow_anonymous false\\npassword_file /tmp/passwd\\n" > /tmp/m.conf && exec mosquitto -c /tmp/m.conf'
          for i in $(seq 1 30); do (echo > /dev/tcp/127.0.0.1/1883) 2>/dev/null && break; sleep 1; done` : m.messaging ? `
      - name: NATS with JetStream (service containers cannot pass server flags)
        run: |
          docker run -d --name nats -p 127.0.0.1:4222:4222 nats:2.15-alpine -js --user ci --pass ci-only-password
          for i in $(seq 1 30); do (echo > /dev/tcp/127.0.0.1/4222) 2>/dev/null && break; sleep 1; done` : ''}
${m.search ? `      - name: Elasticsearch (security on, single node)
        run: |
          docker run -d --name search -p 127.0.0.1:9200:9200 -e discovery.type=single-node -e ELASTIC_PASSWORD=ci-only-password -e xpack.security.http.ssl.enabled=false -e ES_JAVA_OPTS="-Xms512m -Xmx512m" elasticsearch:9.6.0
          for i in $(seq 1 90); do curl -fsS -u elastic:ci-only-password 'http://127.0.0.1:9200/_cluster/health?wait_for_status=yellow&timeout=1s' >/dev/null 2>&1 && break; sleep 2; done
` : ''}${m.storage ? `      - name: S3-compatible object storage (SeaweedFS)
        run: |
          docker run -d --name storage -p 127.0.0.1:8333:8333 --entrypoint sh chrislusf/seaweedfs:3.97 -c 'printf "{\\"identities\\":[{\\"name\\":\\"ci\\",\\"credentials\\":[{\\"accessKey\\":\\"ci\\",\\"secretKey\\":\\"ci-only-password\\"}],\\"actions\\":[\\"Admin\\",\\"Read\\",\\"Write\\",\\"List\\",\\"Tagging\\"]}]}" > /tmp/s3.json && mkdir -p /tmp/data && exec weed server -dir=/tmp/data -s3 -s3.port=8333 -s3.config=/tmp/s3.json -master.volumeSizeLimitMB=64 -volume.max=100'
          for i in \$(seq 1 90); do curl -fsS http://127.0.0.1:8333/healthz >/dev/null 2>&1 && break; sleep 2; done
` : ''}${m.documents ? `      - name: MongoDB (authentication on) and its database tools
        run: |
          docker run -d --name mongo -p 127.0.0.1:27017:27017 -e MONGO_INITDB_ROOT_USERNAME=ci -e MONGO_INITDB_ROOT_PASSWORD=ci-only-password mongo:8.2
          for i in $(seq 1 60); do docker exec mongo mongosh --quiet --norc --eval 'db.adminCommand({ ping: 1 }).ok' >/dev/null 2>&1 && break; sleep 2; done
          # mongodump/mongorestore for the recovery drill, the same version as the server.
          command -v mongodump >/dev/null || { sudo docker cp mongo:/usr/bin/mongodump /usr/local/bin/ && sudo docker cp mongo:/usr/bin/mongorestore /usr/local/bin/; }
` : ''}      - name: Unit, API contract${m.tenancy.mode !== 'single' ? ', tenant isolation' : ''} and security tests (real PostgreSQL)
        run: ${stackOf(m).language !== 'nodejs' ? 'npm run migration:run && npm test' : 'npm test'}
${m.frontend ? webSteps(m, db) + '\n' : ''}${m.auth.mode === 'keycloak' && stackOf(m).language === 'nodejs' ? keycloak + '\n' : ''}${pgTools}
      - name: Disaster recovery (encrypted backup, restore${m.dr.pointInTimeRecovery ? ', point-in-time recovery' : ''}${m.tenancy.mode !== 'single' ? ', tenant restore' : ''}, RPO/RTO)
        run: npm run test:dr
`);
}

/** .github/workflows/security.generated.yml */
export function securityWorkflow(m: ProjectModel): string {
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
${toolchain(m)}
${install}
      - name: Known vulnerabilities (high and critical fail the build)
        run: npm audit --audit-level=high${stackOf(m).language === 'golang' ? `
      - name: Known vulnerabilities that the Go code can reach
        run: go run -C apps/api golang.org/x/vuln/cmd/govulncheck@v1.11.0 ./...` : stackOf(m).language === 'java' ? `
      - name: Known vulnerabilities in the Java libraries
        run: docker run --rm -v "$PWD/apps/api:/src:ro" ${OSV_SCANNER} scan source --lockfile /src/pom.xml` : ''}
      - name: No secrets committed
        run: |
          if git ls-files | grep -E '(^|/)\\.env$|\\.pem$|\\.key$|id_rsa'; then echo "secret-like files are tracked" && exit 1; fi
          if git grep -nE '(BEGIN (RSA|EC|OPENSSH) PRIVATE KEY|AKIA[0-9A-Z]{16})' -- . ':!*.generated.yml'; then echo "possible secret in the repository" && exit 1; fi
  # SonarQube (or SonarQube Cloud) analysis with sonar-project.properties. Off until the repository variable
  # SONAR_HOST_URL and the secret SONAR_TOKEN are set; never runs for pull requests from forks (no secrets there).
  sonarqube:
    if: \${{ vars.SONAR_HOST_URL != '' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) }}
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - name: SonarQube scan
        uses: SonarSource/sonarqube-scan-action@df8fcbf68e4d0aa897a60b23717c13dec6bfe079 # v9.0.0
        with:
          projectBaseDir: .
        env:
          SONAR_TOKEN: \${{ secrets.SONAR_TOKEN }}
          SONAR_HOST_URL: \${{ vars.SONAR_HOST_URL }}
`);
}

/** sonar-project.properties: what SonarQube analyses. Shared, so your settings are kept on regeneration. */
export function sonarProperties(m: ProjectModel): string {
  const { name } = m;
  return [
    '# SonarQube analysis (the Security workflow runs it once SONAR_HOST_URL and SONAR_TOKEN are set).',
    `sonar.projectKey=${name}`,
    `sonar.projectName=${name}`,
    'sonar.sources=apps,packages',
    'sonar.tests=tests',
    `sonar.exclusions=${stackOf(m).sonarExclusions.join(',')}`,
    '# Generated code is analysed for bugs and vulnerabilities but not counted as duplication.',
    'sonar.cpd.exclusions=**/*.generated.*',
    'sonar.sourceEncoding=UTF-8',
    '',
  ].join('\n');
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
${toolchain(m)}
${install}
${pgTools}
      - run: npm run build && npm run migration:run
      - name: Restore drill
        run: npm run test:dr
`);
}
