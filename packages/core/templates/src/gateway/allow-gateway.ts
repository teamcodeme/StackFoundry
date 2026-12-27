/** infrastructure/keycloak/allow-gateway.generated.sh (ADR 0068): lets the gateway of another project read this project's services. */
import { GENERATED_HASH, file } from '../nest/shared/code.js';

export interface OfferedService {
  readonly name: string;
  /** service:<entity>:read of every entity it offers. */
  readonly roles: readonly string[];
}

export function allowGatewayScript(project: string, services: readonly OfferedService[]): string {
  return file(`#!/usr/bin/env bash
${GENERATED_HASH}
# Lets the gateway of another project read the services of ${project} (ADR 0068). Both use the same Keycloak realm.
# Each service gets a client scope of its own. A token the gateway asks for with that scope names this service only.
#   kcadm.sh config credentials --server https://id.example.com --realm master --user admin
#   REALM=company bash infrastructure/keycloak/allow-gateway.generated.sh           # allow
#   REALM=company bash infrastructure/keycloak/allow-gateway.generated.sh --revoke  # take it away again
# KCADM: the command to run, such as "docker exec keycloak /opt/keycloak/bin/kcadm.sh". NAMESPACE: where this project runs.
set -euo pipefail
: "\${REALM:?the Keycloak realm both projects use}"
NAMESPACE="\${NAMESPACE:-${project}}"
CLIENT="\${GATEWAY_CLIENT:-composer-discovery}"
read -r -a kcadm <<< "\${KCADM:-kcadm.sh}"
revoke=false
[ "\${1:-}" = --revoke ] && revoke=true
[[ "$NAMESPACE" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || { echo 'NAMESPACE must be the name of a namespace' >&2; exit 2; }

kc() { local verb="$1"; shift; "\${kcadm[@]}" "$verb" "$@" -r "$REALM"; }
# id_of <resource> <field> <value>: empty when there is none.
# awk reads to the end: leaving early breaks the pipe, and pipefail would stop the script.
id_of() { kc get "$1" --fields "id,$2" --format csv --noquotes --limit 10000 | tr -d '\\r' | awk -F, -v v="$3" '$2 == v && !id { id = $1 } END { if (id) print id }'; }

client_id="$(id_of clients clientId "$CLIENT")"
[ -n "$client_id" ] || { echo "the realm $REALM has no client $CLIENT: import the realm of the gateway's project first" >&2; exit 1; }

allow() { # service role...
  local audience="$1-api" scope="$1-api.$NAMESPACE" scope_id; shift
  scope_id="$(id_of client-scopes name "$scope")"
  if [ "$revoke" = true ]; then
    [ -z "$scope_id" ] || kc delete "client-scopes/$scope_id"
    echo "$scope: taken away"
    return
  fi
  if [ -z "$scope_id" ]; then
    kc create client-scopes -s "name=$scope" -s protocol=openid-connect -s 'attributes."include.in.token.scope"=true' >/dev/null
    scope_id="$(id_of client-scopes name "$scope")"
    kc create "client-scopes/$scope_id/protocol-mappers/models" -s name=audience -s protocol=openid-connect -s protocolMapper=oidc-audience-mapper \\
      -s "config.\\"included.custom.audience\\"=$audience" -s 'config."access.token.claim"=true' -s 'config."id.token.claim"=false' >/dev/null
  fi
  local role
  for role in "$@"; do
    kc get "roles/$role" >/dev/null 2>&1 || kc create roles -s "name=$role" >/dev/null
    kc add-roles --uusername "service-account-$CLIENT" --rolename "$role"
    kc create "client-scopes/$scope_id/scope-mappings/realm" -b "[$(kc get "roles/$role" --fields id,name)]" >/dev/null
  done
  kc update "clients/$client_id/optional-client-scopes/$scope_id"
  echo "$scope: $CLIENT may read it"
}

${services.map(s => `allow ${s.name} ${s.roles.join(' ')}`).join('\n')}
`);
}
