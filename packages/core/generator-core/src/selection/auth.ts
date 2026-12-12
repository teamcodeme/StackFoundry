/** Authentication selection contract only; no token issuance or verification in Phase 0. */
export const AUTH_PROFILES = Object.freeze([
  { mode: 'jwt', identity: 'application', credential: 'jwt-access-token' },
  { mode: 'keycloak', identity: 'keycloak', credential: 'oidc-access-token' },
  { mode: 'oidc', identity: 'external-oidc', credential: 'oidc-access-token' },
  { mode: 'local', identity: 'application', credential: 'server-session' },
] as const);
for (const profile of AUTH_PROFILES) Object.freeze(profile);
export type AuthMode = typeof AUTH_PROFILES[number]['mode'];
export type AuthProfile = typeof AUTH_PROFILES[number];
export interface AuthPlan {
  readonly profile: AuthProfile;
  readonly status: 'planned';
  readonly requiresVerifiedBackendCapability: true;
  readonly tenantMembershipRequiredWhenEnabled: true;
  readonly denyByDefault: true;
}
/** JWT is the native self-issued option, not an OIDC provider. */
export function planAuthentication(mode: unknown = 'jwt'): AuthPlan {
  const profile = AUTH_PROFILES.find(item => item.mode === mode);
  if (!profile) throw new Error('Unsupported authentication mode');
  return {
    profile: { ...profile },
    status: 'planned',
    requiresVerifiedBackendCapability: true,
    tenantMembershipRequiredWhenEnabled: true,
    denyByDefault: true,
  };
}
