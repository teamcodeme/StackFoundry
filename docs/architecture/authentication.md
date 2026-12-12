# Authentication profiles

Status: Phase 0 selection and validation only. No runtime authentication is implemented.

## Modes
- jwt: native application identity, signed JWT access tokens, rotating opaque refresh tokens stored hashed server-side.
- keycloak: Keycloak identity provider via OIDC, validated access tokens.
- oidc: external OpenID Connect identity provider, validated access tokens.
- local: application identity with opaque server-side session and secure cookie.
Omitting authentication selects jwt in the planning contract only. Explicit modes are independent of backend/frontend choice, but runtime generation requires tested capabilities of the exact provider and version. No unsupported mode may silently fall back to another; public routes must be explicit, not a global authentication bypass. JWT is a token format; Keycloak/OIDC may also issue JWTs. Never accept an ID token as an API access token.

## Native JWT security contract
Use maintained framework-native libraries, not hand-written cryptography. Prefer asymmetric signing for distributed services, keys in secret management, pinned algorithm allowlist, controlled key rotation and trusted JWKS configuration. Validate signature, issuer, audience, expiration, not-before as applicable, subject, token purpose and required claims. Reject unsigned tokens, algorithm confusion, untrusted keys and wrong token types. Short-lived access tokens (illustrative 15 minutes); refresh token rotation, reuse detection, revocation and session invalidation. Password hashing with Argon2id or validated equivalent; login throttling, reset verification, optional MFA and audit redaction. Never log tokens or store raw refresh tokens. Browser clients prefer BFF/secure HttpOnly cookies with CSRF controls as appropriate; otherwise in-memory access tokens and reviewed refresh flow. Do not prescribe persistent localStorage for tokens. HTTPS required in production. OIDC clients use authorization code + PKCE and appropriate state/nonce; verify opaque access tokens via configured introspection if applicable. Local session requires secure cookie flags, rotation, revocation and CSRF controls.

## Tenancy and authorization
After identity validation, independently verify current tenant membership/status and authorize resource/action. X-Tenant-ID is a selector, never authorization. JWT claims are not sufficient evidence of current tenant membership; revocation/status changes must take effect according to defined policy. Distinguish service identities, management-plane privileges and ordinary business requests. Use backend authoritative enforcement for every transport, background job and frontend.

## Proposed configuration (not executable)
```yaml
security:
  provider: jwt
  issuer: "https://auth.example.com"
  audience: "example-api"
  accessTokenTtl: 15m
  refreshTokenRotation: true
  signingKeyRef: "secret://identity/signing-key"
  defaultPolicy: deny
```
Proposed CLI: stackfoundry create example --preset api --backend nodejs --backend-framework nestjs --backend-generator native --schema ./example.gdl --auth jwt
Other modes: --auth keycloak | oidc | local. Config values are illustrative; no real secrets.

## Provider targets
Node/NestJS: maintained JWT/Passport or JOSE library; Go: vetted JWT/OIDC middleware; Java: Spring Security; Python: FastAPI plus vetted JOSE library; PHP: Laravel-compatible vetted JWT library (Sanctum opaque tokens are not JWT). External GO-DUCK/JHipster adapters must prove selected auth profile support or fail. No promise that all profiles are implemented in any external provider. Generated UI must match actual authentication flow and verify backend contracts. Native JWT must not imply an automatically generated OAuth2/OIDC authorization server.

## Release gates
Real signed-token tests, tampered/expired/wrong issuer/audience/algorithm/type, rotation and revoked sessions, refresh reuse, login throttling, password reset, CSRF/session fixation where applicable, tenant escape/membership revocation, service credentials and role/field/row policy tests across enabled transports. No security capability is production-ready until tested against generated backend and actual frontend. Phase 0 tests selection, independence and validation only.
