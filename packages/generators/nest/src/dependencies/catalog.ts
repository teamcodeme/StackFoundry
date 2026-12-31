/**
 * Pinned versions for generated NestJS projects. Exact versions (no ranges) so every generated project resolves the
 * same tree; the generated CI runs `npm audit`. Update deliberately, regenerate the golden fixtures and run the
 * generated-app CI job (.github/workflows/ci.yml) before merging.
 *
 * Stack: NestJS 12 (ESM) on Fastify 5, TypeORM 1.1 on PostgreSQL 17, TypeScript 6.0, Node 22+ test runner.
 */
export const CATALOG: Readonly<Record<string, string>> = {
  // runtime
  '@fastify/helmet': '13.2.1',
  '@fastify/static': '10.1.12',
  '@nestjs/common': '12.6.3',
  '@nestjs/core': '12.6.3',
  '@nestjs/platform-fastify': '12.6.3',
  '@nestjs/swagger': '12.1.3',
  '@nestjs/throttler': '6.8.0',
  '@nestjs/typeorm': '12.0.3',
  // Response cache (integrations.cache, ADR 0026): speaks to Redis and Valkey alike.
  '@redis/client': '6.4.0',
  // Messaging (integrations.messaging: nats, ADR 0031): NATS client and JetStream.
  '@nats-io/jetstream': '3.5.0',
  '@nats-io/transport-node': '3.5.0',
  // MQTT 5 client (integrations.messaging: mqtt, ADR 0031).
  mqtt: '5.18.1',
  // WebSocket live events (ADR 0041).
  ws: '8.23.4',
  // Elasticsearch client (integrations.search, ADR 0034).
  '@elastic/elasticsearch': '9.6.1',
  mongodb: '8.0.0',
  // Object storage (integrations.storage: s3, ADR 0050): S3 client and presigned URLs, AWS S3 or any S3-compatible server.
  '@aws-sdk/client-s3': '3.1197.0',
  '@aws-sdk/s3-request-presigner': '3.1197.0',
  // AWS Lambda (deployment.serverless: aws-lambda, ADR 0054): Fastify adapter and the secret loaded at cold start.
  '@fastify/aws-lambda': '6.4.2',
  '@aws-sdk/client-secrets-manager': '3.1197.0',
  // The Claude API (ai.provider: anthropic, ADR 0076).
  '@anthropic-ai/sdk': '1.25.0',
  graphql: '17.1.0',
  '@grpc/grpc-js': '1.14.7',
  '@grpc/proto-loader': '0.8.1',
  // Reads the schedules of jobs (jobs: true, ADR 0071): time zones and summer time, no dependencies of its own.
  croner: '11.2.0',
  // Prometheus metrics (observability.metrics, ADR 0032).
  'prom-client': '15.1.3',
  // OpenTelemetry tracing over OTLP/HTTP (observability.tracing, ADR 0033). api 1.10 pairs with the 3.x SDK.
  '@opentelemetry/api': '1.10.0',
  '@opentelemetry/context-async-hooks': '3.2.0',
  '@opentelemetry/core': '3.2.0',
  '@opentelemetry/exporter-trace-otlp-http': '0.303.0',
  '@opentelemetry/resources': '3.2.0',
  '@opentelemetry/sdk-trace': '3.2.0',
  'class-transformer': '0.5.1',
  // Same version @nestjs/platform-fastify pins; imported for request/reply types (identity cookies).
  fastify: '5.12.8',
  'class-validator': '0.15.1',
  jose: '6.3.1',
  pg: '8.23.1',
  'reflect-metadata': '0.2.2',
  rxjs: '7.8.2',
  typeorm: '1.1.4',
  // development
  '@eslint/js': '10.0.1',
  '@types/node': '22.20.8',
  '@types/ws': '8.18.2',
  eslint: '10.17.0',
  typescript: '6.0.3',
  'typescript-eslint': '8.75.0',
};

/** Packages a generated project needs although no generated file imports them directly. */
export const IMPLIED: {
  readonly runtime: Readonly<Record<string, readonly string[]>>;
  readonly dev: Readonly<Record<string, readonly string[]>>;
  readonly types: Readonly<Record<string, readonly string[]>>;
  readonly always: { readonly dev: readonly string[] };
} = {
  runtime: {
    typeorm: ['pg'],
    '@nestjs/common': ['rxjs', 'reflect-metadata', 'class-validator', 'class-transformer'],
    '@nestjs/core': ['@nestjs/common'],
    '@nestjs/swagger': ['@fastify/static'],
    '@nestjs/platform-fastify': ['@nestjs/core'],
  },
  dev: {
    'typescript-eslint': ['eslint', 'typescript'],
  },
  // Runtime packages that ship no types of their own: their @types package is a dev dependency.
  types: {
    ws: ['@types/ws'],
  },
  // tsc builds the project, eslint lints it, @types/node backs `types: ["node"]` in tsconfig.
  always: { dev: ['typescript', '@types/node', 'eslint'] },
};
