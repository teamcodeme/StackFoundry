# ADR 0010 — Versioned working branches

Status: proposed for integration; owner requested version clustering.

Use v<major>.<minor>/<kind>/<topic> for working branches, starting with the planned v1.0 family. Backwards-compatible additions target the next minor (v1.1, v1.2); breaking public contracts target the next major (v2.0, v3.0); compatible bug fixes target the maintained minor family and a future patch version. Development remains the single integration branch, main the owner-approved release branch. No published versions or tags implied. Keep the original legacy archive separate. Existing merged pre-policy branch refs are historical and may be removed by owner after reachability verification; do not erase commit history. See docs/architecture/versioned-branch-strategy.md.
