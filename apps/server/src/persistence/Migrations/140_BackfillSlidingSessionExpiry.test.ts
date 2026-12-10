import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import BackfillSlidingSessionExpiry from "./140_BackfillSlidingSessionExpiry.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("140_BackfillSlidingSessionExpiry", (it) => {
  it.effect("marks stored paired-device and peer-link sessions and link lifetimes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 139 });
      const sessions = [
        // id, subject, method, proofKeyThumbprint, revokedAt
        ["paired", "one-time-token", "bearer-access-token", null, null],
        ["peer-link", "mcp-peer-link:environment-box", "bearer-access-token", null, null],
        ["dpop", "one-time-token", "dpop-access-token", "proof-key", null],
        ["dpop-bearer", "one-time-token", "bearer-access-token", "proof-key", null],
        ["revoked", "one-time-token", "bearer-access-token", null, "2026-12-02T00:00:00.000Z"],
        ["browser", "one-time-token", "browser-session-cookie", null, null],
        ["mcp-client", "mcp-client", "bearer-access-token", null, null],
        ["desktop", "desktop-bootstrap", "bearer-access-token", null, null],
        ["administrative", "administrative-bootstrap", "bearer-access-token", null, null],
      ] as const;
      for (const [sessionId, subject, method, proofKey, revokedAt] of sessions) {
        yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at,
            expires_at, revoked_at, proof_key_thumbprint)
          VALUES (${sessionId}, ${subject}, '[]', ${method}, '2026-12-01T00:00:00.000Z',
            '2026-12-31T00:00:00.000Z', ${revokedAt}, ${proofKey})`;
      }
      const links = [
        // id, linkedAt, expiresAt, fenced, lifetimeSeconds
        ["thirty-days", "2026-12-01T10:00:00.250Z", "2026-12-31T10:00:00.250Z", 1, null],
        ["one-hour", "2026-12-01T10:00:00.000Z", "2026-12-01T11:00:00.000Z", 1, null],
        ["over-long", "2026-12-01T10:00:00.000Z", "2027-12-01T10:00:00.000Z", 1, null],
        ["no-span", "2026-12-01T10:00:00.000Z", "2026-12-01T10:00:00.000Z", 1, null],
        ["unfenced", "2026-12-01T10:00:00.000Z", "2026-12-31T10:00:00.000Z", 0, null],
        ["stored", "2026-12-01T10:00:00.000Z", "2026-12-31T10:00:00.000Z", 1, 60],
      ] as const;
      for (const [environmentId, linkedAt, expiresAt, fenced, lifetimeSeconds] of links) {
        yield* sql`INSERT INTO peer_environment_links (environment_id, secret_name, label,
            urls_json, access, linked_at, expires_at, fenced, lifetime_seconds)
          VALUES (${environmentId}, ${`secret-${environmentId}`}, 'Box', '[]', 'auto',
            ${linkedAt}, ${expiresAt}, ${fenced}, ${lifetimeSeconds})`;
      }

      yield* runMigrations();
      // Rerunning the backfill changes nothing.
      yield* BackfillSlidingSessionExpiry;

      assert.deepStrictEqual(
        yield* sql`SELECT session_id, extends_on_use FROM auth_sessions ORDER BY session_id`,
        [
          { session_id: "administrative", extends_on_use: 0 },
          { session_id: "browser", extends_on_use: 0 },
          { session_id: "desktop", extends_on_use: 0 },
          { session_id: "dpop", extends_on_use: 0 },
          { session_id: "dpop-bearer", extends_on_use: 0 },
          { session_id: "mcp-client", extends_on_use: 0 },
          { session_id: "paired", extends_on_use: 1 },
          { session_id: "peer-link", extends_on_use: 1 },
          { session_id: "revoked", extends_on_use: 0 },
        ],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT environment_id, lifetime_seconds FROM peer_environment_links
          ORDER BY environment_id`,
        [
          { environment_id: "no-span", lifetime_seconds: null },
          { environment_id: "one-hour", lifetime_seconds: 3600 },
          { environment_id: "over-long", lifetime_seconds: 2_592_000 },
          { environment_id: "stored", lifetime_seconds: 60 },
          { environment_id: "thirty-days", lifetime_seconds: 2_592_000 },
          { environment_id: "unfenced", lifetime_seconds: null },
        ],
      );
    }),
  );
});
