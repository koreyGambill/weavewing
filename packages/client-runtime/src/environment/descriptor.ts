import { ENVIRONMENT_DESCRIPTOR_PATH, LEGACY_ENVIRONMENT_DESCRIPTOR_PATH } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { environmentEndpointUrl } from "./endpoint.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "../rpc/http.ts";

const DEFAULT_REMOTE_REQUEST_TIMEOUT_MS = 10_000;
const isUndeclaredStatusError = Schema.is(RemoteEnvironmentAuthUndeclaredStatusError);

export const fetchRemoteEnvironmentDescriptor = Effect.fn(
  "clientRuntime.environment.fetchRemoteEnvironmentDescriptor",
)(function* (input: { readonly httpBaseUrl: string; readonly timeoutMs?: number }) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "metadata");
  const timeoutMs = input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS;
  return yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, ENVIRONMENT_DESCRIPTOR_PATH),
    timeoutMs,
    client.descriptor(),
  ).pipe(
    // A server from before the Weave rename serves its descriptor only at the old path.
    Effect.catchIf(
      (error) => isUndeclaredStatusError(error) && error.status === 404,
      (notFound) =>
        executeEnvironmentHttpRequest(
          environmentEndpointUrl(input.httpBaseUrl, LEGACY_ENVIRONMENT_DESCRIPTOR_PATH),
          timeoutMs,
          client.legacyDescriptor(),
        ).pipe(Effect.mapError(() => notFound)),
    ),
  );
});
