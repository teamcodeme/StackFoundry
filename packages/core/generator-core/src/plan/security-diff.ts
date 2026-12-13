/**
 * Security diff (ADR 0013, P3): every plan lists the security and disaster recovery settings that change, and
 * whether each change makes the application weaker. Regeneration never applies a weaker setting unless the project
 * config explicitly accepts reduced security (`security.acceptReducedSecurity: true`).
 */

/** Stack-neutral snapshot of the security and DR posture a generation produced (.stackfoundry/snapshots/security.json). */
export interface SecurityPosture {
  readonly postureVersion: 1;
  readonly level: 'high' | 'standard';
  readonly authMode: string;
  readonly tenancy: string;
  readonly encryptionAtRest: boolean;
  readonly auditLog: boolean;
  readonly rateLimiting: boolean;
  readonly rateLimitPerMinute: number;
  readonly maxPageSize: number;
  readonly corsOrigins: readonly string[];
  readonly secretsProvider: string;
  readonly disasterRecovery: {
    readonly tier: string;
    readonly rpoMinutes: number;
    readonly rtoMinutes: number;
    readonly retentionDays: number;
    readonly pointInTimeRecovery: boolean;
    readonly offsite: boolean;
    readonly immutable: boolean;
    readonly restoreDrill: string;
    readonly standby: string;
  };
}

/** weaker: lowers protection. stronger: raises it. changed: neither, but security-relevant and worth a review. */
export type SecurityEffect = 'weaker' | 'stronger' | 'changed';

export interface SecurityChange {
  readonly setting: string;
  readonly from: unknown;
  readonly to: unknown;
  readonly effect: SecurityEffect;
}

type Rule = (from: never, to: never) => SecurityEffect;
const flag: Rule = (a: boolean, b: boolean) => (b ? 'stronger' : 'weaker');
const lowerIsStronger: Rule = (a: number, b: number) => (b < a ? 'stronger' : 'weaker');
const higherIsStronger: Rule = (a: number, b: number) => (b > a ? 'stronger' : 'weaker');
const ordinal = (strongestFirst: readonly string[]): Rule => (a: string, b: string) => {
  const ia = strongestFirst.indexOf(a); const ib = strongestFirst.indexOf(b);
  return ia < 0 || ib < 0 ? 'changed' : ib < ia ? 'stronger' : 'weaker';
};
const origins: Rule = (a: readonly string[], b: readonly string[]) => (b.some(o => !a.includes(o)) ? 'weaker' : 'stronger');
const secrets: Rule = (a: string, b: string) => (b === 'env' ? 'weaker' : a === 'env' ? 'stronger' : 'changed');
const review: Rule = () => 'changed';

const RULES: readonly (readonly [string, Rule])[] = [
  ['level', ordinal(['high', 'standard'])],
  ['authMode', review],
  ['tenancy', review],
  ['encryptionAtRest', flag],
  ['auditLog', flag],
  ['rateLimiting', flag],
  ['rateLimitPerMinute', lowerIsStronger],
  ['maxPageSize', lowerIsStronger],
  ['corsOrigins', origins],
  ['secretsProvider', secrets],
  ['disasterRecovery.tier', ordinal(['critical', 'standard', 'basic'])],
  ['disasterRecovery.rpoMinutes', lowerIsStronger],
  ['disasterRecovery.rtoMinutes', lowerIsStronger],
  ['disasterRecovery.retentionDays', higherIsStronger],
  ['disasterRecovery.pointInTimeRecovery', flag],
  ['disasterRecovery.offsite', flag],
  ['disasterRecovery.immutable', flag],
  ['disasterRecovery.restoreDrill', ordinal(['weekly', 'monthly', 'quarterly'])],
  ['disasterRecovery.standby', ordinal(['hot', 'warm', 'none'])],
];

const get = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Changes from `before` to `after`. No previous snapshot (first generation) means nothing to compare. */
export function diffSecurity(before: SecurityPosture | undefined, after: SecurityPosture): SecurityChange[] {
  if (!before) return [];
  const out: SecurityChange[] = [];
  for (const [setting, rule] of RULES) {
    const from = get(before, setting); const to = get(after, setting);
    if (equal(from, to)) continue;
    const effect = from === undefined || to === undefined ? 'changed' : (rule as (a: unknown, b: unknown) => SecurityEffect)(from, to);
    out.push({ setting, from, to, effect });
  }
  return out;
}

export function isSecurityPosture(v: unknown): v is SecurityPosture {
  return typeof v === 'object' && v !== null && (v as { postureVersion?: unknown }).postureVersion === 1;
}
