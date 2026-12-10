import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The longest lifetime a peer link stores, matching the peer's own session lifetime. */
const MAX_LINK_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Sessions issued as the ones that now extend on use: a bearer token
  // exchanged from a pairing code, or a peer link that names its environment.
  // The subject is all a stored row keeps of its origin, so a token issued by
  // hand with one of these subjects is flagged too.
  yield* sql`
    UPDATE auth_sessions
    SET extends_on_use = 1
    WHERE method = 'bearer-access-token'
      AND proof_key_thumbprint IS NULL
      AND revoked_at IS NULL
      AND (subject = 'one-time-token' OR subject GLOB 'mcp-peer-link:?*')
  `;

  // A link's granted lifetime was the span between linking and its expiry.
  yield* sql`
    UPDATE peer_environment_links
    SET lifetime_seconds = MIN(
      ${MAX_LINK_LIFETIME_SECONDS},
      CAST(strftime('%s', expires_at) AS INTEGER) - CAST(strftime('%s', linked_at) AS INTEGER)
    )
    WHERE fenced = 1
      AND lifetime_seconds IS NULL
      AND CAST(strftime('%s', expires_at) AS INTEGER)
        - CAST(strftime('%s', linked_at) AS INTEGER) > 0
  `;
});
