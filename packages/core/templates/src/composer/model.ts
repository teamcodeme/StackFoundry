/**
 * Composed APIs (P5, ADR 0046 build 3). The CLI reads `compositions/<name>.composition.yaml`, checks it against the
 * topology's services and entities, and hands the composer generator this model. The runtime reads the same model
 * as JSON, so what was checked is exactly what runs.
 */

import type { GatewayCatalog } from './management/definitions.js';

/** A value: a literal, or a string holding `{expression}` (whole value) or text with `{expression}` parts. */
export type CompositionValue = string | number | boolean | null;

export interface CompositionStepModel {
  readonly name: string;
  readonly service: string;
  /** `get`: one record by id (`/api/<resource>/{id}`); `list`: a page of records (`/api/<resource>`). */
  readonly kind: 'get' | 'list';
  readonly resource: string;
  /** For `get`: the id expression. */
  readonly id?: string | undefined;
  /** For `list`: query parameters (`<field>.<op>`, `page`, `size`, `sort`). */
  readonly query: Readonly<Record<string, CompositionValue>>;
  /** optional: a failure yields null and the Composition-Partial header; required: the API answers 503. */
  readonly optional: boolean;
  /** caller: forward the caller's token (default); service: the composer's own account. */
  readonly as: 'caller' | 'service';
  /** Steps whose values this step uses (they run first). */
  readonly after: readonly string[];
}

/** A response node: a value, an object of nodes, or a mapped list (`forEach` with `fields`, `item` in scope). */
export type CompositionResponseNode =
  | CompositionValue
  | { readonly forEach: string; readonly fields: Readonly<Record<string, CompositionResponseNode>> }
  | { readonly [key: string]: CompositionResponseNode };

export interface CompositionModel {
  readonly name: string;
  readonly method: 'GET';
  /** The path under /api/compose, Fastify style (`/products/:productId/sales`). */
  readonly path: string;
  readonly params: readonly string[];
  /** authenticated: /api/compose, token + api:<name>; open: /open, no token, the composer's own account. */
  readonly exposure: 'authenticated' | 'open';
  /** The Keycloak role a caller needs: api:<name>. */
  readonly role: string;
  readonly rateLimitPerMinute: number;
  readonly timeoutMs: number;
  readonly steps: readonly CompositionStepModel[];
  readonly response: Readonly<Record<string, CompositionResponseNode>>;
  /** Machine clients granted the role (client credentials). */
  readonly clients: readonly string[];
  /** Entity fields each step returns (used by the generated tests' stubs). */
  readonly fields: Readonly<Record<string, readonly string[]>>;
}

export interface ComposerModel {
  readonly project: string;
  readonly authMode: string;
  /** Services the compositions call. */
  readonly services: readonly string[];
  readonly compositions: readonly CompositionModel[];
  /** gateway.management (ADR 0059): what APIs made at runtime may read. */
  readonly catalog?: GatewayCatalog | undefined;
}

/** The URL prefix of an API: /api/compose (signed in) or /open (no token). */
export const routePrefix = (c: Pick<CompositionModel, 'exposure'>): string => (c.exposure === 'open' ? '/open' : '/api/compose');
export const apiRole = (name: string): string => `api:${name}`;
/** <SERVICE>_URL: base URL of a service's API, as the composer sees it. */
export const composerUpstreamVariable = (service: string): string => `${service.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_URL`;
