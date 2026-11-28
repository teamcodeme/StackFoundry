# Generator core foundation

The layout planner defines the default CRUDForge-inspired feature layout v1 and ownership metadata. It is pure and does not create files, parse schemas, generate templates or perform regeneration. See ../../docs/architecture/generated-source-layout.md.

Use planEntityLayout(domain, entity, {mode: 'api'}) or {mode: 'fullstack', frontend: 'angular' | 'react' | 'nextjs'}. The selection is explicit; no framework fallback.

For Angular with frontendGenerator: 'crudforge', planEntityLayout returns only backend/contracts and planFrontendDelegation returns the external provider boundary. No external CLI executes.

planBackend validates language/framework/provider tuples and ownership. Pass optional backend to planEntityLayout; non-Node backend paths are deliberately not emitted until target-specific planning or provider reports exist.
