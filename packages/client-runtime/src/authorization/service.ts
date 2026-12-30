import {
  type AuthSessionState,
  type ClientConnectionMethod,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@weave/contracts";
import {
  makeProofSignIn,
  readSessionByProof,
  type RecordProofResult,
  type SavedSignInNeededError,
} from "./proofSignIn.ts";
import { resolveRemoteWebSocketConnectionUrl, resolveRemoteWebSocketUrl } from "./remote.ts";
import { environmentMismatchError, mapRemoteEnvironmentError } from "../connection/errors.ts";
import {
  type ConnectionAttemptError,
  type PreparedHttpAuthorization,
} from "../connection/model.ts";
import { isNearbyAddress } from "../connection/routes.ts";
import { fetchRemoteEnvironmentDescriptor } from "../environment/descriptor.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import {
  type AskedServerProof,
  askServerProof,
  proofAddress,
  ServerProofHistory,
  type SavedSignInReason,
  type ServerProofSubject,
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
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";

export interface AuthorizedRemoteEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly socketUrl: string;
  readonly signSocketUrl?: (address: string) => string;
  readonly socketNotOpened?: Effect.Effect<void>;
  readonly httpAuthorization: PreparedHttpAuthorization;
  readonly descriptor?: ExecutionEnvironmentDescriptor;
}

export type CheckedRoute = "direct" | "ssh" | "tailcat";

export interface ServerCheck {
  /** Notes that this device paired with the server again, if the check does not prove it. */
  readonly pairedAgain: Effect.Effect<void>;
  /**
   * The saved sign-in's session, read without sending the sign-in. None when the server did not
   * prove itself, does not take proofs, or did not say that the session is active.
   */
  readonly session: Effect.Effect<Option.Option<AuthSessionState>>;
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
      /**
       * How a saved sign-in reaches its server, which is then checked and signed in to with proofs
       * where it takes them. Absent for other tokens.
       */
      readonly checkedRoute?: CheckedRoute;
      /** `checkServer` already ran for this attempt, so an older server is not checked again. */
      readonly alreadyChecked?: boolean;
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

  const runningChecks = new Map<string, Deferred.Deferred<AskedServerProof>>();
  // Outlives the attempt that started it, whose result still counts, and never fails it.
  const beside = <E>(effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catchCause((cause) => Effect.logDebug("Could not check a server.", { cause })),
      Effect.forkIn(serviceScope),
      Effect.asVoid,
    );
  /** The session an answer belongs to, or why the saved sign-in has to be sent to read it. */
  const provenSession = Effect.fn("clientRuntime.connection.remote.provenSession")(function* (
    input: ServerProofSubject,
    outcome: AskedServerProof,
  ) {
    if (outcome.result !== "proven") return Result.fail<SavedSignInReason>("question");
    if (outcome.state !== "active") return Result.fail<SavedSignInReason>("ended");
    const session = yield* Effect.option(readSessionByProof(input.httpBaseUrl, outcome.answer));
    return Option.isSome(session) && session.value.authenticated
      ? Result.succeed(session.value)
      : Result.fail<SavedSignInReason>("ssh");
  });

  // Servers whose last socket with a proof did not open, also when the app itself ended the attempt.
  // Something between may rewrite addresses, so one socket is opened with a ticket next.
  const ticketNext = new Set<string>();

  const checkServer: RemoteEnvironmentAuthorization["Service"]["checkServer"] = Effect.fn(
    "clientRuntime.connection.remote.checkServer",
  )(function* (input) {
    const address = proofAddress(input.route, input.httpBaseUrl);
    const record = yield* proofs.begin(input.environmentId);
    // The sign-in's readable part, so a check of an earlier sign-in never answers for a new one.
    const signIn = readSignInToken(input.token)?.description;
    const key = `${input.environmentId} ${input.httpBaseUrl} ${signIn}`;
    const askToRecord = Effect.gen(function* () {
      const [duration, outcome] = yield* Effect.timed(askServerProof(input));
      const durationMs = Math.round(Duration.toMillis(duration));
      return { outcome, recorded: record({ address, result: outcome.result, durationMs }) };
    });
    let result = runningChecks.get(key);
    if (result === undefined) {
      const started = yield* Deferred.make<AskedServerProof>();
      result = started;
      runningChecks.set(key, started);
      yield* beside(
        Effect.gen(function* () {
          const { outcome, recorded } = yield* askToRecord;
          yield* Deferred.succeed(started, outcome);
          yield* recorded;
        }).pipe(
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(SecureRandom.SecureRandom, random),
          Effect.ensuring(
            Effect.suspend(() => {
              runningChecks.delete(key);
              return Deferred.succeed(started, { result: "unanswered" });
            }),
          ),
        ),
      );
    }
    const checked = Deferred.await(result);
    return {
      pairedAgain: beside(
        Effect.flatMap(checked, ({ result: outcome }) =>
          outcome === "proven"
            ? Effect.void
            : record({ address, result: "paired-unproven", durationMs: 0 }),
        ),
      ),
      session: Effect.gen(function* () {
        const outcome = yield* checked;
        let reason: SavedSignInReason = "no-capability";
        if (input.descriptor.capabilities.serverProofSignIn === true) {
          const first = yield* provenSession(input, outcome);
          // Another preparation may have used the shared answer, so one of its own decides.
          const session =
            Result.isFailure(first) && first.failure === "ssh"
              ? yield* askToRecord.pipe(
                  Effect.tap(({ recorded }) => recorded),
                  Effect.flatMap(({ outcome: own }) => provenSession(input, own)),
                )
              : first;
          if (Result.isSuccess(session)) return Option.some(session.success);
          reason = session.failure;
        }
        yield* proofs.sentSavedSignIn(input.environmentId, reason);
        return Option.none();
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(SecureRandom.SecureRandom, random),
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

  const prepareProofSignIn = Effect.fnUntraced(function* (
    subject: ServerProofSubject,
    begin: Effect.Effect<RecordProofResult>,
  ): Effect.fn.Return<{
    readonly connect: Effect.Effect<(address: string) => string, SavedSignInNeededError>;
    readonly httpAuthorization: PreparedHttpAuthorization;
  }> {
    const signIn = yield* makeProofSignIn(subject, begin, (reason) =>
      proofs.sentSavedSignIn(subject.environmentId, reason),
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(SecureRandom.SecureRandom, random),
    );
    const httpAuthorization: PreparedHttpAuthorization = {
      _tag: "Proof",
      token: subject.token,
      withSignIn: signIn.withSignIn,
      withToken: (token) =>
        Effect.map(
          prepareProofSignIn({ ...subject, token }, begin),
          (renewed) => renewed.httpAuthorization,
        ),
    };
    return { connect: signIn.connect, httpAuthorization };
  });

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
      readonly alreadyChecked?: boolean;
    }) {
      const descriptor = yield* verifyDirectEndpoint(input);
      const sendingSavedSignIn = (reason: SavedSignInReason) =>
        proofs.sentSavedSignIn(input.expectedEnvironmentId, reason);
      let signSocketUrl: AuthorizedRemoteEnvironment["signSocketUrl"];
      if (input.checkedRoute !== undefined) {
        const server = `${input.expectedEnvironmentId} ${input.httpBaseUrl}`;
        const opensWithTicket = ticketNext.has(server);
        let reason: SavedSignInReason = opensWithTicket ? "socket" : "no-capability";
        const subject = {
          environmentId: input.expectedEnvironmentId,
          httpBaseUrl: input.httpBaseUrl,
          token: input.bearerToken,
          descriptor,
        };
        if (descriptor.capabilities.serverProofSignIn === true && !opensWithTicket) {
          const address = proofAddress(input.checkedRoute, input.httpBaseUrl);
          const { connect, httpAuthorization } = yield* prepareProofSignIn(
            subject,
            Effect.map(
              proofs.begin(input.expectedEnvironmentId),
              (record) => (result, durationMs) => record({ address, result, durationMs }),
            ),
          );
          const connected = yield* Effect.result(connect);
          if (Result.isSuccess(connected)) {
            return {
              environmentId: descriptor.environmentId,
              label: descriptor.label,
              httpBaseUrl: input.httpBaseUrl,
              socketUrl: yield* resolveRemoteWebSocketUrl({
                wsBaseUrl: input.wsBaseUrl,
                clientMetadata: presentation.metadata,
                connectionMethod: input.connectionMethod,
              }),
              signSocketUrl: connected.success,
              socketNotOpened: Effect.sync(() => void ticketNext.add(server)),
              descriptor,
              httpAuthorization,
            };
          }
          // Checks are only recorded so far, so the saved sign-in goes on below. It also meets the
          // error to show, such as an ended access or an app that is too old.
          reason = connected.failure.reason;
        } else if (input.alreadyChecked !== true) {
          yield* checkServer({ ...subject, route: input.checkedRoute });
        }
        yield* sendingSavedSignIn(reason);
        if (opensWithTicket) {
          // Only here, because a check for a better route prepares a connection and opens none.
          signSocketUrl = (address) => {
            ticketNext.delete(server);
            return address;
          };
        }
      }
      const socketUrl = yield* resolveRemoteWebSocketConnectionUrl({
        wsBaseUrl: input.wsBaseUrl,
        httpBaseUrl: input.httpBaseUrl,
        bearerToken: input.bearerToken,
        clientMetadata: presentation.metadata,
        connectionMethod: input.connectionMethod,
        ...(input.checkedRoute === undefined
          ? {}
          : { askingAgain: sendingSavedSignIn("second-ticket") }),
      }).pipe(
        Effect.mapError(mapRemoteEnvironmentError),
        Effect.provideService(HttpClient.HttpClient, httpClient),
      );
      return {
        environmentId: descriptor.environmentId,
        label: descriptor.label,
        httpBaseUrl: input.httpBaseUrl,
        socketUrl,
        ...(signSocketUrl === undefined ? {} : { signSocketUrl }),
        descriptor,
        httpAuthorization: {
          _tag: "Bearer" as const,
          token: input.bearerToken,
          ...(input.checkedRoute === undefined
            ? {}
            : { sending: sendingSavedSignIn("connection") }),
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
