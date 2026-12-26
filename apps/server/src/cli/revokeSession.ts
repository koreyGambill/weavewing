import { AuthAccessWriteScope, type AuthSessionId, EnvironmentHttpApi } from "@weave/contracts";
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
    auth.issueSession({ scopes: [AuthAccessWriteScope], label: "weavewing auth cli" }),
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
 * server, `none` because no server runs, or `unknown` because a running server did not answer.
 */
export const revokeSession = Effect.fn("cli.revokeSession")(function* (
  statePath: string,
  sessionId: AuthSessionId,
) {
  const live = yield* readLiveServerRuntimeState(statePath);
  if (Option.isSome(live)) {
    const answer = yield* revokeOnServer(live.value.origin, sessionId).pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("The running server did not revoke the session.", { cause }),
      ),
      Effect.option,
    );
    if (Option.isSome(answer)) {
      return { revoked: answer.value.revoked, connections: "ended" as const };
    }
  }
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const revoked = yield* auth.revokeSession(sessionId);
  // The state file can be missing or outdated; the lock says for certain whether a server runs.
  const noServer = yield* holdServerOwnershipLock(statePath).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
    Effect.scoped,
  );
  return { revoked, connections: noServer ? ("none" as const) : ("unknown" as const) };
});
