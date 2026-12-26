import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "./EnvironmentAuth.ts";

/**
 * Runs an upgraded connection no longer than the session that opened it. Signing in is checked once,
 * at the start, so without this a revoked device keeps watching and controlling.
 */
export const whileSessionLasts = <E, R>(
  session: EnvironmentAuth.AuthenticatedSession,
  connection: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.flatMap(EnvironmentAuth.EnvironmentAuth, (auth) =>
    Effect.raceFirst(
      connection,
      Effect.as(auth.awaitSessionEnd(session), HttpServerResponse.empty()),
    ),
  );

/** The same for the body of a plain HTTP answer, such as a live picture. */
export const streamWhileSessionLasts = <E, R>(
  session: EnvironmentAuth.AuthenticatedSession,
  body: Stream.Stream<Uint8Array, E, R>,
) =>
  Effect.map(EnvironmentAuth.EnvironmentAuth, (auth) =>
    Stream.interruptWhen(body, auth.awaitSessionEnd(session)),
  );
