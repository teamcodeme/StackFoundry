/** The gateway store in Docker Compose (ADR 0059): its own PostgreSQL on a network only the composer joins. */

/** Compose network, services and volume names. */
export const STORE_NETWORK = 'gateway-store';
const DB = 'composer-db';
const MIGRATE = 'composer-migrate';

const url = (role: string, secret: string) => `postgres://${role}:\${${secret}:?set ${secret} in .env (see .env.example)}@${DB}:5432/composer`;

/** Added to the composer's service. */
export const storeComposerSettings = {
  dependsOn: ['    depends_on:', `      ${MIGRATE}:`, '        condition: service_completed_successfully'],
  environment: [
    '      # The gateway store, as the role that can change data but not the schema or the audit log.',
    `      DATABASE_URL: ${url('app', 'GATEWAY_DB_APP_PASSWORD')}`,
    '      # Plain TCP to the store is allowed on its private network only.',
    '      DATABASE_SSL: "false"',
    '      DATABASE_SSL_EXEMPT_PRIVATE_NETWORK: "true"',
    '      COMPOSER_ADMIN_CLIENT_SECRET: ${COMPOSER_ADMIN_CLIENT_SECRET:?set COMPOSER_ADMIN_CLIENT_SECRET in .env (see .env.example)}',
  ],
} as const;

const hardened = [
  '    cap_drop:',
  '      - ALL',
  '    security_opt:',
  '      - no-new-privileges:true',
];

export function storeComposeServices(): string[] {
  return [
    `  ${DB}:`,
    '    # APIs, clients, blocks and the audit log of the managed gateway. Back it up: disaster-recovery/gateway/.',
    '    image: postgres:17-alpine',
    '    restart: unless-stopped',
    '    user: "70:70"',
    `    networks: [${STORE_NETWORK}]`,
    '    environment:',
    '      POSTGRES_DB: composer',
    '      POSTGRES_USER: postgres',
    '      POSTGRES_PASSWORD: ${GATEWAY_DB_OWNER_PASSWORD:?set GATEWAY_DB_OWNER_PASSWORD in .env (see .env.example)}',
    '      APP_DB_PASSWORD: ${GATEWAY_DB_APP_PASSWORD:?set GATEWAY_DB_APP_PASSWORD in .env (see .env.example)}',
    '      POSTGRES_INITDB_ARGS: --auth-host=scram-sha-256 --data-checksums',
    '    command: [postgres, -c, password_encryption=scram-sha-256, -c, log_connections=on]',
    '    volumes:',
    `      - ${DB}:/var/lib/postgresql/data`,
    '      - ./composer-db-init.generated.sh:/docker-entrypoint-initdb.d/10-app-role.sh:ro',
    '    healthcheck:',
    '      test: [CMD-SHELL, pg_isready -h 127.0.0.1 -U postgres -d composer]',
    '      interval: 5s',
    '      timeout: 3s',
    '      retries: 20',
    '    read_only: true',
    '    tmpfs:',
    '      - /tmp',
    '      - /var/run/postgresql:uid=70,gid=70,mode=0775',
    ...hardened,
    '    deploy:',
    '      resources:',
    '        limits:',
    '          memory: 256m',
    `  ${MIGRATE}:`,
    '    # Runs once per start as the owner, then exits; the composer waits for it.',
    '    build:',
    '      context: ../..',
    '      dockerfile: apps/composer/Dockerfile.generated',
    '    command: [node, src/management/migrate.generated.mjs]',
    '    restart: "no"',
    `    networks: [${STORE_NETWORK}]`,
    '    depends_on:',
    `      ${DB}:`,
    '        condition: service_healthy',
    '    environment:',
    '      NODE_ENV: production',
    `      DATABASE_URL: ${url('postgres', 'GATEWAY_DB_OWNER_PASSWORD')}`,
    '      DATABASE_SSL: "false"',
    '      DATABASE_SSL_EXEMPT_PRIVATE_NETWORK: "true"',
    '    read_only: true',
    ...hardened,
  ];
}

/** Top-level network and volume entries. */
export const storeComposeNetwork = [`  ${STORE_NETWORK}:`, '    # No route out: only the composer and its migration reach the database.', '    internal: true'];
export const storeComposeVolumes = ['volumes:', `  ${DB}: {}`];

export const storeEnvExample = [
  '',
  '# The managed gateway (ADR 0059). Its store: the owner (migrations, backups) and the composer\'s own role. Letters',
  '# and digits only, because they are part of a URL: openssl rand -hex 24',
  'GATEWAY_DB_OWNER_PASSWORD=',
  'GATEWAY_DB_APP_PASSWORD=',
  '# The client secret of composer-admin in the realm, which makes API clients (at least 32 characters): openssl rand -hex 24',
  'COMPOSER_ADMIN_CLIENT_SECRET=',
];
