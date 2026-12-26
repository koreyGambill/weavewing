import { AuthAccessWriteScope, type AuthSessionId, EnvironmentHttpApi } from "@weave/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";

/** The running server closes the session's open connections itself, once it is told. */
const revokeOnServer = Effect.fn("cli.revokeOnServer")(function* (
  origin: string,
  sessionId: AuthSessionId,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return yield* Effect.acquireUseRelease(
    auth.issueSession({
      scopes: [AuthAccessWriteScope],
      label: "weavewing auth cli",
      ttl: Duration.minutes(1),
    }),
    ({ token }) =>
      HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin }).pipe(
        Effect.flatMap((client) =>
          client.auth.revokeClient({
            headers: { authorization: `Bearer ${token}` },
            payload: { sessionId },
          }),
        ),
        Effect.timeout("10 seconds"),
      ),
    (issued) => auth.revokeSession(issued.sessionId).pipe(Effect.ignore({ log: true })),
  );
});

/**
 * Revokes a session. `connections` says what became of the ones it had open: `ended` by the running
 * server, `none` because no server runs, `older-server` because the running one may leave some open,
 * or `unanswered`, when the session is revoked but the running server did not confirm it.
 */
export const revokeSession = Effect.fn("cli.revokeSession")(function* (
  statePath: string,
  sessionId: AuthSessionId,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  // Asked before anything is sent: a process id can be reused, and another program may listen on
  // the old port. Only a server that holds this home's lock gets a token; a lock that cannot be
  // read proves no server.
  const lock = yield* holdServerOwnershipLock(statePath).pipe(
    Effect.as("free" as const),
    Effect.catchTags({ ServerAlreadyRunningError: () => Effect.succeed("held" as const) }),
    Effect.orElseSucceed(() => "unreadable" as const),
    Effect.scoped,
  );
  const live = yield* readLiveServerRuntimeState(statePath);
  if (lock === "held" && Option.isSome(live)) {
    const answer = yield* revokeOnServer(live.value.origin, sessionId).pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("The running server did not revoke the session.", { cause }),
      ),
      Effect.option,
    );
    if (Option.isSome(answer)) {
      const { revoked, endsConnections } = answer.value;
      return {
        revoked,
        connections: endsConnections ? ("ended" as const) : ("older-server" as const),
      };
    }
  }
  const revoked = yield* auth.revokeSession(sessionId);
  // A server from before the lock leaves it free and records no owner.
  const mayRun = lock !== "free" || Option.exists(live, (state) => state.ownerId === undefined);
  return { revoked, connections: mayRun ? ("unanswered" as const) : ("none" as const) };
});
