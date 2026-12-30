import {
  type ClientConnectionMethod,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@weave/contracts";
import { resolveRemoteWebSocketConnectionUrl } from "./remote.ts";
import { environmentMismatchError, mapRemoteEnvironmentError } from "../connection/errors.ts";
import {
  type ConnectionAttemptError,
  type PreparedHttpAuthorization,
} from "../connection/model.ts";
import { isNearbyAddress } from "../connection/routes.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import {
  askServerProof,
  proofAddress,
  ServerProofHistory,
  type ServerProofResult,
} from "../connection/serverProofs.ts";
import { readSignInToken } from "@weave/shared/serverProof";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";

export interface AuthorizedRemoteEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly socketUrl: string;
  readonly httpAuthorization: PreparedHttpAuthorization;
  readonly descriptor?: ExecutionEnvironmentDescriptor;
}

export type CheckedRoute = "direct" | "ssh" | "tailcat";

export interface ServerCheck {
  /** Notes that this device paired with the server again, if the check does not prove it. */
  readonly pairedAgain: Effect.Effect<void>;
}

export class RemoteEnvironmentAuthorization extends Context.Service<
  RemoteEnvironmentAuthorization,
  {
    readonly authorizeBearer: (input: {
      readonly expectedEnvironmentId: EnvironmentId;
      readonly httpBaseUrl: string;
      readonly wsBaseUrl: string;
      readonly bearerToken: string;
      readonly connectionMethod: ClientConnectionMethod;
      /** How a saved sign-in reaches its server, which is then checked; absent for other tokens. */
      readonly checkedRoute?: CheckedRoute;
    }) => Effect.Effect<AuthorizedRemoteEnvironment, ConnectionAttemptError>;
    /**
     * Starts checking that the server issued `token` and returns at once. The result is only
     * recorded: it never holds up, fails or changes the sign-in beside it.
     */
    readonly checkServer: (input: {
      readonly environmentId: EnvironmentId;
      readonly httpBaseUrl: string;
      readonly token: string;
      readonly descriptor: ExecutionEnvironmentDescriptor;
      readonly route: CheckedRoute;
    }) => Effect.Effect<ServerCheck>;
    /**
     * Lets the next direct authorization of this address skip its own descriptor
     * read. Kept only where the address reaches the same machine on every network.
     */
    readonly rememberCheckedDescriptor: (
      httpBaseUrl: string,
      descriptor: Option.Option<ExecutionEnvironmentDescriptor>,
      keepsItsHost: boolean,
    ) => Effect.Effect<void>;
  }
>()("@weave/client-runtime/authorization/service/RemoteEnvironmentAuthorization") {}

const CHECKED_DESCRIPTOR_TTL_NANOS = 5_000_000_000n;
// A loopback or LAN host answers well inside this, so a dead one frees its attempt sooner.
const NEARBY_DESCRIPTOR_TIMEOUT_MS = 3_000;

const fetchDescriptor = Effect.fn("clientRuntime.connection.remote.fetchDescriptor")(function* (
  httpBaseUrl: string,
  timeoutMs?: number,
) {
  return yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }).pipe(Effect.mapError(mapRemoteEnvironmentError));
});

const make = Effect.gen(function* () {
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const proofs = yield* ServerProofHistory;
  const serviceScope = yield* Scope.Scope;

  const runningChecks = new Map<string, Deferred.Deferred<ServerProofResult>>();
  // Outlives the attempt that started it, whose result still counts, and never fails it.
  const beside = <E>(effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catchCause((cause) => Effect.logDebug("Could not check a server.", { cause })),
      Effect.forkIn(serviceScope),
      Effect.asVoid,
    );
  const checkServer: RemoteEnvironmentAuthorization["Service"]["checkServer"] = Effect.fn(
    "clientRuntime.connection.remote.checkServer",
  )(function* (input) {
    const address = proofAddress(input.route, input.httpBaseUrl);
    const record = yield* proofs.begin(input.environmentId);
    // The sign-in's readable part, so a check of an earlier sign-in never answers for a new one.
    const signIn = readSignInToken(input.token)?.description;
    const key = `${input.environmentId} ${input.httpBaseUrl} ${signIn}`;
    let result = runningChecks.get(key);
    if (result === undefined) {
      const started = yield* Deferred.make<ServerProofResult>();
      result = started;
      runningChecks.set(key, started);
      yield* beside(
        Effect.gen(function* () {
          const [duration, checked] = yield* Effect.timed(askServerProof(input));
          yield* Deferred.succeed(started, checked);
          yield* record({
            address,
            result: checked,
            durationMs: Math.round(Duration.toMillis(duration)),
          });
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(SecureRandom.SecureRandom, random),
          Effect.ensuring(
            Effect.suspend(() => {
              runningChecks.delete(key);
              return Deferred.succeed(started, "unanswered");
            }),
          ),
        ),
      );
    }
    const checked = Deferred.await(result);
    return {
      pairedAgain: beside(
        Effect.flatMap(checked, (outcome) =>
          outcome === "proven"
            ? Effect.void
            : record({ address, result: "paired-unproven", durationMs: 0 }),
        ),
      ),
    };
  });

  // A route or host check hands its descriptor to the connect it leads to, once,
  // so the connect skips a round trip. Only over HTTPS or loopback: any other
  // plain http address can belong to another machine after a network change.
  const checkedDescriptors = new Map<
    string,
    { readonly descriptor: ExecutionEnvironmentDescriptor; readonly at: bigint }
  >();

  /**
   * A saved LAN address can belong to another machine on a different network.
   */
  const verifyDirectEndpoint = Effect.fn("clientRuntime.connection.remote.verifyDirectEndpoint")(
    function* (input: {
      readonly expectedEnvironmentId: EnvironmentId;
      readonly httpBaseUrl: string;
      readonly connectionMethod: ClientConnectionMethod;
    }) {
      const checked = checkedDescriptors.get(input.httpBaseUrl);
      checkedDescriptors.delete(input.httpBaseUrl);
      // A remembered mismatch still reads again, so a host that answers for the
      // right environment a moment later is not blocked.
      const descriptor =
        checked !== undefined &&
        checked.descriptor.environmentId === input.expectedEnvironmentId &&
        (yield* Clock.monotonicTimeNanos) - checked.at <= CHECKED_DESCRIPTOR_TTL_NANOS
          ? checked.descriptor
          : yield* fetchDescriptor(
              input.httpBaseUrl,
              // An SSH forward listens on loopback but reaches a remote host.
              input.connectionMethod === "direct" && isNearbyAddress(input.httpBaseUrl)
                ? NEARBY_DESCRIPTOR_TIMEOUT_MS
                : undefined,
            ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
      if (descriptor.environmentId !== input.expectedEnvironmentId) {
        return yield* environmentMismatchError({
          expected: input.expectedEnvironmentId,
          actual: descriptor.environmentId,
        });
      }
      return descriptor;
    },
  );

  const authorizeBearer = Effect.fn("clientRuntime.connection.remote.authorizeBearer")(
    function* (input: {
      readonly expectedEnvironmentId: Parameters<
        RemoteEnvironmentAuthorization["Service"]["authorizeBearer"]
      >[0]["expectedEnvironmentId"];
      readonly httpBaseUrl: string;
      readonly wsBaseUrl: string;
      readonly bearerToken: string;
      readonly connectionMethod: ClientConnectionMethod;
      readonly checkedRoute?: CheckedRoute;
    }) {
      const descriptor = yield* verifyDirectEndpoint(input);
      if (input.checkedRoute !== undefined) {
        yield* checkServer({
          environmentId: input.expectedEnvironmentId,
          httpBaseUrl: input.httpBaseUrl,
          token: input.bearerToken,
          descriptor,
          route: input.checkedRoute,
        });
      }
      const socketUrl = yield* resolveRemoteWebSocketConnectionUrl({
        wsBaseUrl: input.wsBaseUrl,
        httpBaseUrl: input.httpBaseUrl,
        bearerToken: input.bearerToken,
        clientMetadata: presentation.metadata,
        connectionMethod: input.connectionMethod,
      }).pipe(
        Effect.mapError(mapRemoteEnvironmentError),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      );
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        httpBaseUrl: input.httpBaseUrl,
        socketUrl,
        descriptor,
        httpAuthorization: {
          _tag: "Bearer" as const,
          token: input.bearerToken,
        },
      };
    },
  );

  return RemoteEnvironmentAuthorization.of({
    authorizeBearer,
    checkServer,
    // Untraced: it runs on every route and host check.
    rememberCheckedDescriptor: Effect.fnUntraced(function* (httpBaseUrl, descriptor, keepsItsHost) {
      if (Option.isNone(descriptor) || !keepsItsHost) {
        checkedDescriptors.delete(httpBaseUrl);
        return;
      }
      checkedDescriptors.set(httpBaseUrl, {
        descriptor: descriptor.value,
        at: yield* Clock.monotonicTimeNanos,
      });
    }),
  });
});

export const layer = Layer.effect(RemoteEnvironmentAuthorization, make);
