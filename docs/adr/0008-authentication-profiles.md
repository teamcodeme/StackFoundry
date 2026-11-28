# ADR 0008 — Authentication profiles
Status: accepted direction; selection contract only.

Support native application-issued JWT, Keycloak, external OIDC and local server sessions. JWT is the default planning selection; no runtime support implied. Validate exact provider capabilities, deny by default, verify tenant membership independently of token claims, and require security tests before release. No implicit downgrade. See ../architecture/authentication.md.
