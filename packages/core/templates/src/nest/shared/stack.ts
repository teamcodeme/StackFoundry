/**
 * What the files around the API say about its language: how it is built, started, tested and migrated. Everything else in a
 * project (contracts, compose, security, recovery, conformance suites) is the same for every backend (ADR 0078).
 */
import { basePackage, packageName } from '../../java/names.js';
import type { ProjectModel } from '../model.js';

export type BackendLanguage = 'nodejs' | 'golang' | 'java';

export interface Stack {
  readonly language: BackendLanguage;
  /** For documents: "NestJS (Fastify) API with TypeORM on PostgreSQL". */
  readonly summary: string;
  /** Command in the container image, in its working directory. */
  readonly migrateInImage: readonly string[];
  /** Command from a checkout with a built API. `$ROOT` is the project folder. */
  readonly migrateInCheckout: string;
  /** The tool for databases of tenants (ADR 0023, 0058): in the image, as a program below the project folder, and as people type it. */
  readonly tenants: { readonly inImage: readonly string[]; readonly program: string; readonly command: (action: string, ...values: string[]) => string };
  /** Manages the users that the service keeps itself (ADR 0018), as people and scripts type it in the project folder. */
  readonly users: (action: string, ...values: string[]) => string;
  /** Starts the built service, from the project folder. */
  readonly program: string;
  /** The built program that migrates, below the project folder. */
  readonly migrateProgram: string;
  /** What runs that program, where it is not a program of the operating system. */
  readonly launcher?: readonly string[] | undefined;
  readonly migrationsDir: string;
  /** npm scripts of the project root. The names are the same in every language. */
  readonly scripts: {
    readonly build: string;
    readonly typecheckContracts: string;
    readonly lint: string;
    readonly test: string;
    readonly unit: string;
    readonly recovery: string;
    /** Only in projects with tenants. */
    readonly tenancy: string;
    readonly migrate: string;
    readonly start: string;
  };
  /** Folders and programs that a build leaves behind. */
  readonly buildOutput: readonly string[];
  readonly sonarExclusions: readonly string[];
  readonly containerUser: string;
  /** Its numeric id: Pod Security `restricted` accepts only a number that is not 0. */
  readonly containerUid: number;
  /** The memory that a container of the service may use. */
  readonly containerMemory: string;
  /** AWS Lambda (ADR 0054): the runtime and what it starts, and how a script in the project folder fills `$out`. */
  readonly lambda: { readonly runtime: string; readonly handler: string; readonly contents: string; readonly build: readonly string[]; readonly ownAuthority: readonly [setting: string, value: string] };
  /** For operators: how the service learns about a certificate authority of your own. */
  readonly ownAuthority: string;
  readonly supplyChain: { readonly lockfile: string; readonly audit: string };
  readonly validation: string;
  readonly policyExtensions: string;
  readonly runtimeMetrics: string;
  /** Where your event handlers are, and what a step of a saga calls its idempotency key. */
  readonly eventHandlers: string;
  /** Runs work with the service's own account (ADR 0046), as people write it. */
  readonly ownAccount: string;
  readonly idempotencyKey: string;
  /** Compares the files of the records with the bucket (ADR 0050), as a runbook shows it. */
  readonly checkFiles: string;
  /** Where your scheduled jobs are, what a job calls the id of its run, and how it hears that it must stop. */
  readonly jobs: { readonly file: string; readonly runId: string; readonly end: string };
  /**
   * The programs that copy the documents of whole tenants, and that queue documents for the search (ADR 0044), as a shell
   * script calls them. `$DR_DIR` is the folder disaster-recovery.
   */
  readonly documents: { readonly tenants: string; readonly reindex: string; readonly needs: string; readonly prepared: string };
  /** Lines for AGENTS.md and the architecture page. */
  readonly customFiles: (domain: string) => readonly string[];
  readonly entityFolder: (domain: string, kebab: string) => string;
  readonly folders: (domain: string) => readonly string[];
  readonly requestPath: readonly string[];
  readonly codeRule: string;
}

const NODE: Stack = {
  language: 'nodejs',
  summary: 'NestJS (Fastify) API with TypeORM on PostgreSQL',
  migrateInImage: ['node', 'dist/database/migrate.generated.js'],
  migrateInCheckout: 'node $ROOT/apps/api/dist/database/migrate.generated.js',
  tenants: {
    inImage: ['node', 'dist/database/tenants.generated.js'],
    program: 'node apps/api/dist/database/tenants.generated.js',
    command: (action, ...values) => [`npm run tenants:${action} -w apps/api`, ...(values.length ? ['--', ...values] : [])].join(' '),
  },
  users: (action, ...values) => [`npm run user:${action} -w apps/api --`, ...values].join(' '),
  program: 'node apps/api/dist/main.js',
  migrateProgram: 'apps/api/dist/database/migrate.generated.js',
  migrationsDir: 'apps/api/src/database/migrations/',
  scripts: {
    build: 'npm run build -w apps/api',
    typecheckContracts: 'npm exec -w apps/api -- tsc -p ../../packages/contracts/tsconfig.generated.json',
    lint: 'npm run lint -w apps/api',
    test: 'npm test -w apps/api',
    unit: 'npm run test:unit -w apps/api',
    recovery: 'npm run test:dr -w apps/api',
    tenancy: 'npm run test:tenancy -w apps/api',
    migrate: 'npm run migration:run -w apps/api',
    start: 'npm start -w apps/api',
  },
  buildOutput: ['dist/', 'dist-test/', 'coverage/'],
  sonarExclusions: ['**/node_modules/**', '**/dist/**', '**/dist-test/**', '**/coverage/**'],
  containerUser: 'node (non-root)',
  containerUid: 1000,
  containerMemory: '512Mi',
  lambda: {
    runtime: 'nodejs22.x',
    handler: 'dist/serverless/lambda.generated.handler',
    contents: 'with its production dependencies only',
    build: [
      'npm ci --no-audit --no-fund',
      'npm run build -w apps/api',
      'rm -rf "$out"',
      'mkdir -p "$out"',
      'cp -R apps/api/dist "$out/dist"',
      'cp apps/api/package.json "$out/package.json"',
      '# Exact versions come from the package.json; install scripts never run.',
      '(cd "$out" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --no-package-lock)',
    ],
    ownAuthority: ['NODE_EXTRA_CA_CERTS', '/var/task/certificates/authority.pem'],
  },
  ownAuthority: 'is not in Node.js, mount its certificate as a secret and point `NODE_EXTRA_CA_CERTS` at it',
  supplyChain: { lockfile: 'commit package-lock.json', audit: 'npm audit --audit-level=high in CI' },
  validation: 'class-validator from schema constraints; unknown properties rejected',
  policyExtensions: 'apps/api/src/security/policies/policy-extensions.ts',
  runtimeMetrics: '`process_*`, `nodejs_*`',
  eventHandlers: 'apps/api/src/messaging/event-handlers.ts',
  ownAccount: 'runAsService(...)',
  idempotencyKey: 'ctx.idempotencyKey',
  checkFiles: 'DATABASE_URL=... STORAGE_BUCKET=... node disaster-recovery/storage/check-objects.generated.mjs',
  jobs: { file: 'apps/api/src/jobs/jobs.ts', runId: 'ctx.runId', end: 'its `signal`' },
  documents: {
    tenants: 'node "$DR_DIR/mongodb/tenant-documents.generated.mjs"', reindex: 'node "$DR_DIR/search/reindex-documents.generated.mjs"', needs: 'node',
    prepared: '`npm install` done (it uses the API\'s MongoDB driver)',
  },
  customFiles: domain => [
    `- Change behaviour in the custom files next to them: \`apps/api/src/modules/${domain}/entities/<entity>/services/<entity>.service.ts\` (extends the`,
    '  generated service), `<entity>.module.ts`, `security/policies/custom/`, `tests/custom/`.',
  ],
  entityFolder: (domain, kebab) => `apps/api/src/modules/${domain}/entities/${kebab}/`,
  folders: domain => [
    `- \`apps/api/src/modules/${domain}/entities/<entity>/\`: models, dto, repositories, services, controllers, mappers, validators, constants, testing`,
    '- `apps/api/src/{config,security,audit,database,health,common,bootstrap}/`: cross-cutting code',
  ],
  requestPath: [
    'Fastify assigns a request id and applies body limits; Helmet sets security headers',
    'Guards run in order',
    'DTOs are validated (unknown properties rejected), then the entity service runs the use case in a transaction.',
  ],
  codeRule: '- Validate all input through the DTOs; use the repositories (bound parameters), never string-built SQL.',
};

/** The Go release that builds the service, in CI and in the container image. */
export const GO_RELEASE = '1.27';
const STATICCHECK = 'honnef.co/go/tools/cmd/staticcheck@v0.8.2';

const GO: Stack = {
  language: 'golang',
  summary: 'Go API with Gin and pgx on PostgreSQL',
  migrateInImage: ['/app/api', 'migrate'],
  migrateInCheckout: '$ROOT/apps/api/bin/api migrate',
  tenants: {
    inImage: ['/app/api', 'tenants'],
    program: 'apps/api/bin/api tenants',
    command: (action, ...values) => ['apps/api/bin/api tenants', action, ...values].join(' '),
  },
  users: (action, ...values) => ['apps/api/bin/api users', action, ...values].join(' '),
  program: 'apps/api/bin/api',
  migrateProgram: 'apps/api/bin/api',
  migrationsDir: 'apps/api/internal/database/migrations/',
  scripts: {
    build: 'go build -C apps/api -trimpath -o bin/api ./cmd/api',
    typecheckContracts: 'npm run typecheck -w packages/contracts',
    lint: `test -z "$(gofmt -l apps/api)" && go vet -C apps/api ./... && go run -C apps/api ${STATICCHECK} ./...`,
    test: 'npm run test:unit && npm run test:conformance',
    unit: 'go test -C apps/api ./...',
    recovery: 'cd apps/api && node --test --test-concurrency=1 "../../tests/generated/disaster-recovery/**/*.test.ts"',
    tenancy: 'cd apps/api && node --test --test-concurrency=1 "../../tests/generated/tenancy/**/*.test.ts"',
    migrate: 'apps/api/bin/api migrate',
    start: 'apps/api/bin/api',
  },
  buildOutput: ['apps/api/bin/', 'coverage/'],
  sonarExclusions: ['**/node_modules/**', 'apps/api/bin/**', '**/coverage/**'],
  containerUser: 'nonroot (uid 65532, no shell in the image)',
  containerUid: 65532,
  containerMemory: '512Mi',
  lambda: {
    runtime: 'provided.al2023',
    handler: 'bootstrap',
    contents: 'one program without dependencies',
    build: [
      'rm -rf "$out"',
      'mkdir -p "$out"',
      'CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -C apps/api -trimpath -tags lambda.norpc -ldflags="-s -w" -o "$out/bootstrap" ./cmd/api',
    ],
    // The authorities of Amazon Linux are in a file, which Go reads next to this folder.
    ownAuthority: ['SSL_CERT_DIR', '/var/task/certificates'],
  },
  ownAuthority: 'is not in the image, mount its certificate as a secret and point `SSL_CERT_FILE` at it',
  supplyChain: { lockfile: 'commit apps/api/go.sum and package-lock.json', audit: 'govulncheck and npm audit --audit-level=high in CI' },
  validation: 'record descriptors from schema constraints; unknown properties rejected',
  policyExtensions: 'apps/api/internal/security/policy-extensions.go',
  runtimeMetrics: '`process_*`, `go_*`',
  eventHandlers: 'apps/api/internal/app/event-handlers.go',
  ownAccount: 'reference.AsService(ctx)',
  idempotencyKey: 'work.IdempotencyKey',
  checkFiles: 'DATABASE_URL=... STORAGE_BUCKET=... apps/api/bin/api files',
  jobs: { file: 'apps/api/internal/app/jobs.go', runId: 'run.ID', end: 'the end of its `ctx`' },
  documents: {
    tenants: '"$DR_DIR/../apps/api/bin/api" documents', reindex: '"$DR_DIR/../apps/api/bin/api" documents reindex', needs: '"$DR_DIR/../apps/api/bin/api"',
    prepared: 'the API built (`apps/api/bin/api documents` does the work)',
  },
  customFiles: domain => [
    `- Change behaviour in the custom files next to them: \`apps/api/internal/modules/${domain}/<entity>/<entity>.go\` (rules that run`,
    '  before a record is saved or deleted, and after the change is stored), `apps/api/internal/app/extensions.go` (your own',
    '  routes), `apps/api/internal/security/policy-extensions.go`, `security/policies/custom/`, `tests/custom/`.',
  ],
  entityFolder: (domain, kebab) => `apps/api/internal/modules/${domain}/${goPackage(kebab)}/`,
  folders: domain => [
    '- `apps/api/cmd/api/`: the program; `api` serves, `api migrate` changes the database',
    `- \`apps/api/internal/modules/${domain}/<entity>/\`: one package per entity with its type, its description and your rules`,
    '- `apps/api/internal/platform/`: what every entity uses: records, queries, policies, audit log, HTTP server (generated)',
    '- `apps/api/internal/{app,security,database,contract}/`: how this project puts it together',
  ],
  requestPath: [
    'The server assigns a request id, applies body limits and sets security headers',
    'Checks run in order',
    'The body is checked against the description of the entity (unknown properties rejected), then the change runs in a transaction.',
  ],
  codeRule: '- Validate all input before you use it, and pass values to SQL as parameters, never inside its text.',
};

/** The Go package of an entity: lower-case letters and digits, and never a word of the language. */
export function goPackage(kebab: string): string {
  const name = kebab.replaceAll('-', '');
  return GO_WORDS.has(name) ? `${name}entity` : name;
}

const GO_WORDS = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map',
  'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var',
  // Names that the generated code uses for its own packages, and folders that Go treats in its own way.
  'ask', 'awslambda', 'broadcast', 'chat', 'claude', 'database', 'document', 'graphql', 'jobs', 'messaging', 'mqttbroker', 'natsbroker', 'otlp', 'policy', 'redis', 'reference', 'rpc', 's3', 'saga', 'server', 'web',
  'record', 'query', 'app', 'config', 'contract', 'enums', 'migrations', 'security', 'service', 'internal', 'testdata', 'vendor', 'main', 'time', 'json', 'string', 'nil', 'any', 'error', 'bool', 'true', 'false',
]);

/** The Java release that the service is written for, in CI and in the container image. */
export const JAVA_RELEASE = '21';
/** Finds known vulnerabilities in the libraries of a pom.xml, also in those that come with others. */
export const OSV_SCANNER = 'ghcr.io/google/osv-scanner:v2.8.1';
const MAVEN = 'mvn -q -B -f apps/api/pom.xml';
const JAR = 'java -jar apps/api/target/api.jar';

function java(m: Pick<ProjectModel, 'name'>): Stack {
  const own = `apps/api/src/main/java/${basePackage(m).replaceAll('.', '/')}`;
  const command = (group: string) => (action: string, ...values: string[]) => [JAR, group, action, ...values].join(' ');
  return {
    language: 'java',
    summary: 'Java API with Spring Boot and JDBC on PostgreSQL',
    migrateInImage: ['java', '-jar', '/app/api.jar', 'migrate'],
    migrateInCheckout: 'java -jar $ROOT/apps/api/target/api.jar migrate',
    tenants: { inImage: ['java', '-jar', '/app/api.jar', 'tenants'], program: `${JAR} tenants`, command: command('tenants') },
    users: command('users'),
    program: JAR,
    migrateProgram: 'apps/api/target/api.jar',
    launcher: ['java', '-jar'],
    migrationsDir: 'apps/api/src/main/resources/db/migrations/',
    scripts: {
      ...GO.scripts,
      build: `${MAVEN} -DskipTests package`,
      lint: `${MAVEN} compile spotbugs:check`,
      unit: `${MAVEN} test`,
      migrate: `${JAR} migrate`,
      start: JAR,
    },
    buildOutput: ['apps/api/target/', 'coverage/'],
    sonarExclusions: ['**/node_modules/**', 'apps/api/target/**', '**/coverage/**'],
    containerUser: 'nonroot (uid 65532, no shell in the image)',
    containerUid: 65532,
    containerMemory: '768Mi', // 60% of it is the heap (see the Dockerfile)
    // AWS Lambda is refused for Java until its part is written.
    lambda: { runtime: 'java21', handler: '', contents: 'with its libraries', build: [], ownAuthority: ['SSL_CERT_FILE', '/var/task/certificates/authority.pem'] },
    ownAuthority: 'is not in the image, mount a trust store with its certificate as a secret and add `-Djavax.net.ssl.trustStore` to the command',
    supplyChain: { lockfile: 'exact versions in apps/api/pom.xml; commit package-lock.json', audit: 'osv-scanner and npm audit --audit-level=high in CI' },
    validation: 'entity descriptions from schema constraints; unknown properties rejected',
    policyExtensions: `${own}/security/OwnPolicies.java`,
    runtimeMetrics: '`process_*`, `jvm_*`',
    eventHandlers: `${own}/app/OwnEventHandlers.java`,
    ownAccount: 'Request.current().asService().run(...)',
    idempotencyKey: 'work.idempotencyKey()',
    checkFiles: `DATABASE_URL=... STORAGE_BUCKET=... ${JAR} files`,
    jobs: { file: `${own}/app/OwnJobs.java`, runId: 'run.id()', end: 'an interrupt' },
    documents: {
      tenants: 'java -jar "$DR_DIR/../apps/api/target/api.jar" documents', reindex: 'java -jar "$DR_DIR/../apps/api/target/api.jar" documents reindex', needs: 'java',
      prepared: `the API built (\`${JAR} documents\` does the work)`,
    },
    customFiles: domain => [
      `- Change behaviour in the custom files next to them: \`${own}/modules/${packageName(domain, 'domain')}/<entity>/<Entity>Rules.java\``,
      '  (rules that run before a record is saved or deleted, and after the change is stored), `app/OwnRoutes.java` (your own routes),',
      '  `security/OwnPolicies.java`, `security/policies/custom/`, `tests/custom/`. Components of your own go in any package below',
      `  \`${own}/\`. A Java file is named after its class, so its first line says whether it is generated.`,
    ],
    entityFolder: (domain, kebab) => `${own}/modules/${packageName(domain, 'domain')}/${packageName(kebab, 'entity')}/`,
    folders: domain => [
      `- \`${own}/Application.java\`: the program; it serves, and \`migrate\` changes the database`,
      `- \`${own}/modules/${packageName(domain, 'domain')}/<entity>/\`: one package per entity with its class, its description and your rules`,
      `- \`${own}/platform/\`: what every entity uses: records, queries, policies, audit log, HTTP server (generated)`,
      `- \`${own}/{app,security,enums}/\`: how this project puts it together`,
    ],
    requestPath: [
      'The server assigns a request id, applies body limits and sets security headers',
      'Checks run in order',
      'The body is checked against the description of the entity (unknown properties rejected), then the change runs in a transaction.',
    ],
    codeRule: GO.codeRule,
  };
}

export const stackOf = (m: Pick<ProjectModel, 'language' | 'name'>): Stack => (m.language === 'golang' ? GO : m.language === 'java' ? java(m) : NODE);
