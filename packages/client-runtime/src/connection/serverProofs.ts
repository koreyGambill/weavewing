import { EnvironmentId, type ExecutionEnvironmentDescriptor } from "@weave/contracts";
import {
  makeServerProofAsk,
  readSignInToken,
  type ServerProofAnswer,
  type ServerProofSessionState,
  SERVER_PROOF_NONCE_BYTES,
  SERVER_PROOF_VERSION,
  verifyServerProof,
} from "@weave/shared/serverProof";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import { FetchHttpClient } from "effect/http";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { formatRelativeElapsed } from "../relativeTime.ts";
import { executeEnvironmentHttpRequest, makeEnvironmentHttpApiGroupClient } from "../rpc/http.ts";

const PROOF_TIMEOUT_MS = 2_000;
const MAX_FAILURES = 20;
const DAY_MS = 24 * 60 * 60 * 1_000;
/** About as long as a sign-in lasts without use, so a failure is shown while it can still matter. */
const FAILURE_SHOWN_MS = 30 * DAY_MS;

/**
 * `mismatch`: a complete answer whose check value is wrong. `refused`: the question itself was, as a
 * server does that was reset and no longer knows the sign-in. `unanswered`: anything else, such as a
 * slow network, another page or an older version. `paired-unproven`: the saved sign-in was refused
 * and this device paired again, though the server had not proved itself.
 */
const ServerProofEventKind = Schema.Literals([
  "mismatch",
  "refused",
  "unanswered",
  "paired-unproven",
]);

const ServerProofEvent = Schema.Struct({
  kind: ServerProofEventKind,
  /** The checked origin, or the kind of route where that address is a secret or a local forward. */
  address: Schema.String,
  firstAt: Schema.Number,
  lastAt: Schema.Number,
  count: Schema.Int,
  /** How long the last such check took. */
  durationMs: Schema.Number,
});

/**
 * Why the saved sign-in was sent although a proof was possible or expected. Each reason is explained
 * in docs/internals/connection-runtime.md, whose list has to be empty before a check may block.
 */
export type SavedSignInReason =
  | "question"
  | "token"
  | "stale"
  | "pause"
  | "unprovable"
  | "ended"
  | "socket"
  | "ssh"
  | "no-capability"
  | "second-ticket"
  | "connection";

const SavedSignInUses = Schema.Struct({
  firstAt: Schema.Number,
  lastAt: Schema.Number,
  count: Schema.Int,
});
type SavedSignInUses = typeof SavedSignInUses.Type;
/** Uses after a reason's first are saved this often, so the last few before a restart can be lost. */
const SAVE_USES_EVERY_MS = 10_000;

const StoredServerProofs = Schema.Struct({
  proven: Schema.optionalKey(Schema.Struct({ firstAt: Schema.Number, lastAt: Schema.Number })),
  /** When the user last paired at each address. Checks that began before then no longer count. */
  pairedAt: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  /**
   * How often the saved sign-in was sent, at least, by `SavedSignInReason`. The keys are open, and
   * older apps ignore the field, so neither a new reason nor this record costs a server its history.
   */
  savedSignIn: Schema.optionalKey(Schema.Record(Schema.String, SavedSignInUses)),
  /** Newest last. Repeats of one kind at one address share an entry. */
  events: Schema.Array(ServerProofEvent),
});
export type StoredServerProofs = typeof StoredServerProofs.Type;
const StoredServerProofsJson = Schema.fromJsonString(StoredServerProofs);
const decodeStored = Schema.decodeEffect(StoredServerProofsJson);
const encodeStored = Schema.encodeEffect(StoredServerProofsJson);

export type ServerProofResult = "proven" | "unsupported" | "mismatch" | "refused" | "unanswered";

export interface ServerProofCheck {
  readonly address: string;
  readonly result: ServerProofResult | "paired-unproven";
  readonly durationMs: number;
}

/** Remembers on this device how each saved server's checks went. Nothing acts on it yet. */
export class ServerProofHistory extends Context.Reference<{
  readonly watch: (environmentId: EnvironmentId) => Stream.Stream<StoredServerProofs | undefined>;
  /** Call before a check; the returned function drops a result whose sign-in was replaced since. */
  readonly begin: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<(check: ServerProofCheck) => Effect.Effect<void>>;
  /** The user paired at `address`, so what the earlier sign-in met there no longer counts. */
  readonly paired: (environmentId: EnvironmentId, address: string) => Effect.Effect<void>;
  /** Counts one time that the saved sign-in was sent although a proof was possible or expected. */
  readonly sentSavedSignIn: (
    environmentId: EnvironmentId,
    reason: SavedSignInReason,
  ) => Effect.Effect<void>;
  readonly forget: (environmentId: EnvironmentId) => Effect.Effect<void>;
}>("@weave/client-runtime/connection/ServerProofHistory", {
  defaultValue: () => ({
    watch: () => Stream.succeed(undefined),
    begin: () => Effect.succeed(() => Effect.void),
    paired: () => Effect.void,
    sentSavedSignIn: () => Effect.void,
    forget: () => Effect.void,
  }),
}) {}

function withCheck(
  previous: StoredServerProofs,
  check: ServerProofCheck,
  now: number,
): StoredServerProofs {
  if (check.result === "proven") {
    return { ...previous, proven: { firstAt: previous.proven?.firstAt ?? now, lastAt: now } };
  }
  // An older server that never proved itself has not failed at anything.
  if (check.result === "unsupported" && previous.proven === undefined) return previous;
  const kind = check.result === "unsupported" ? "unanswered" : check.result;
  const isSame = (event: StoredEvent) => isSameEvent(event, { kind, address: check.address });
  const earlier = previous.events.find(isSame);
  const events = [
    ...previous.events.filter((event) => !isSame(event)),
    {
      kind,
      address: check.address,
      firstAt: earlier?.firstAt ?? now,
      lastAt: now,
      count: (earlier?.count ?? 0) + 1,
      durationMs: check.durationMs,
    },
  ];
  if (events.length > MAX_FAILURES) {
    // A run of slow addresses must not push out the entries that say more.
    const dropped = events.findIndex((event) => event.kind === "unanswered");
    events.splice(Math.max(dropped, 0), 1);
  }
  return { ...previous, events };
}

type StoredEvent = StoredServerProofs["events"][number];
const isSameEvent = (
  a: Pick<StoredEvent, "kind" | "address">,
  b: Pick<StoredEvent, "kind" | "address">,
) => a.kind === b.kind && a.address === b.address;

/** What is saved, brought up to date with what this window has not saved yet. */
const withUnsaved = (
  saved: StoredServerProofs,
  here: StoredServerProofs | undefined,
): StoredServerProofs => {
  const proven =
    here?.proven !== undefined && here.proven.lastAt > (saved.proven?.lastAt ?? 0)
      ? here.proven
      : saved.proven;
  return {
    ...saved,
    ...(proven === undefined ? {} : { proven }),
    events: saved.events.map((event) => {
      const own = here?.events.find((candidate) => isSameEvent(candidate, event));
      return own !== undefined && own.lastAt > event.lastAt ? own : event;
    }),
  };
};

/** Routine results are saved once a day; whatever is new, or may mean something, at once. */
function isWorthSaving(saved: StoredServerProofs, next: StoredServerProofs, isProof: boolean) {
  const isDue = (savedAt: number | undefined, at: number) =>
    savedAt === undefined || at - savedAt >= DAY_MS;
  if (isProof) return isDue(saved.proven?.lastAt, next.proven!.lastAt);
  const latest = next.events.at(-1)!;
  return (
    latest.kind === "mismatch" ||
    latest.kind === "paired-unproven" ||
    isDue(saved.events.find((event) => isSameEvent(event, latest))?.lastAt, latest.lastAt)
  );
}

function addUses(
  before: Readonly<Record<string, SavedSignInUses>> | undefined,
  more: Readonly<Record<string, SavedSignInUses>>,
): Record<string, SavedSignInUses> {
  const all = { ...before };
  for (const [reason, uses] of Object.entries(more)) {
    const earlier = all[reason];
    all[reason] = {
      firstAt: Math.min(earlier?.firstAt ?? uses.firstAt, uses.firstAt),
      lastAt: Math.max(earlier?.lastAt ?? uses.lastAt, uses.lastAt),
      count: (earlier?.count ?? 0) + uses.count,
    };
  }
  return all;
}

/** `storage` keeps one text per server, so no server's record can damage another's or a sign-in. */
export const makeServerProofHistory = Effect.fn("makeServerProofHistory")(function* <E>(storage: {
  readonly read: (environmentId: EnvironmentId) => Effect.Effect<string | null, E>;
  readonly write: (environmentId: EnvironmentId, raw: string | null) => Effect.Effect<void, E>;
}) {
  const known = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, StoredServerProofs>>(
    new Map(),
  );
  const lock = yield* Semaphore.make(1);
  const timesForgotten = new Map<EnvironmentId, number>();
  /** Uses of the saved sign-in that are not in storage yet, which other windows add to as well. */
  const unsavedUses = new Map<EnvironmentId, Record<string, SavedSignInUses>>();
  const usesSavedAt = new Map<EnvironmentId, Map<string, number>>();
  const remember = (environmentId: EnvironmentId, stored: StoredServerProofs | undefined) =>
    SubscriptionRef.update(known, (all) => {
      const next = new Map(all);
      if (stored === undefined) next.delete(environmentId);
      else next.set(environmentId, stored);
      return next;
    });
  // Read each time, because another window may have written. A damaged text counts as none.
  const read = (environmentId: EnvironmentId) =>
    storage
      .read(environmentId)
      .pipe(
        Effect.flatMap((raw) =>
          raw === null
            ? Effect.undefined
            : decodeStored(raw).pipe(Effect.orElseSucceed(() => undefined)),
        ),
      );
  const quietly = <A, F>(effect: Effect.Effect<A, F>) =>
    effect.pipe(
      Effect.asVoid,
      Effect.catch((cause) =>
        Effect.logDebug("Could not use the record of a server's checks.", { cause }),
      ),
    );

  return ServerProofHistory.of({
    watch: (environmentId) =>
      Stream.unwrap(
        lock
          .withPermits(1)(
            quietly(
              Effect.gen(function* () {
                if ((yield* SubscriptionRef.get(known)).has(environmentId)) return;
                yield* remember(environmentId, yield* read(environmentId));
              }),
            ),
          )
          .pipe(
            Effect.as(
              SubscriptionRef.changes(known).pipe(
                Stream.map((all) => all.get(environmentId)),
                Stream.changes,
              ),
            ),
          ),
      ),
    begin: Effect.fn("ServerProofHistory.begin")(function* (environmentId: EnvironmentId) {
      const forgotten = timesForgotten.get(environmentId);
      const startedAt = yield* Clock.currentTimeMillis;
      return Effect.fn("ServerProofHistory.record")(function* (check: ServerProofCheck) {
        const now = yield* Clock.currentTimeMillis;
        yield* lock.withPermits(1)(
          quietly(
            Effect.gen(function* () {
              if (timesForgotten.get(environmentId) !== forgotten) return;
              const saved = yield* read(environmentId);
              // Read from storage, so a pairing in another window counts too.
              if ((saved?.pairedAt?.[check.address] ?? -1) >= startedAt) return;
              const here = (yield* SubscriptionRef.get(known)).get(environmentId);
              const previous = saved === undefined ? { events: [] } : withUnsaved(saved, here);
              const next = withCheck(previous, check, now);
              if (next === previous) return;
              yield* remember(environmentId, next);
              if (saved === undefined || isWorthSaving(saved, next, check.result === "proven")) {
                yield* storage.write(environmentId, yield* encodeStored(next));
              }
            }),
          ),
        );
      });
    }),
    paired: Effect.fn("ServerProofHistory.paired")(function* (
      environmentId: EnvironmentId,
      address: string,
    ) {
      const now = yield* Clock.currentTimeMillis;
      yield* lock.withPermits(1)(
        quietly(
          Effect.gen(function* () {
            const saved = yield* read(environmentId);
            const here = (yield* SubscriptionRef.get(known)).get(environmentId);
            const current = saved === undefined ? { events: [] } : withUnsaved(saved, here);
            const next = { ...current, pairedAt: { ...saved?.pairedAt, [address]: now } };
            yield* remember(environmentId, next);
            yield* storage.write(environmentId, yield* encodeStored(next));
          }),
        ),
      );
    }),
    sentSavedSignIn: Effect.fn("ServerProofHistory.sentSavedSignIn")(function* (
      environmentId: EnvironmentId,
      reason: SavedSignInReason,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const addUnsaved = (uses: Record<string, SavedSignInUses>) =>
        unsavedUses.set(environmentId, addUses(unsavedUses.get(environmentId), uses));
      addUnsaved({ [reason]: { firstAt: now, lastAt: now, count: 1 } });
      const savedAt = usesSavedAt.get(environmentId)?.get(reason);
      if (savedAt !== undefined && now - savedAt < SAVE_USES_EVERY_MS) return;
      yield* lock.withPermits(1)(
        quietly(
          Effect.gen(function* () {
            const unsaved = unsavedUses.get(environmentId);
            if (unsaved === undefined) return;
            // Taken out first, so that what is counted during the write stays for the next one.
            unsavedUses.delete(environmentId);
            yield* Effect.gen(function* () {
              const saved = yield* read(environmentId);
              const next = {
                ...saved,
                events: saved?.events ?? [],
                savedSignIn: addUses(saved?.savedSignIn, unsaved),
              };
              yield* storage.write(environmentId, yield* encodeStored(next));
            }).pipe(Effect.onError(() => Effect.sync(() => addUnsaved(unsaved))));
            const times = usesSavedAt.get(environmentId) ?? new Map<string, number>();
            usesSavedAt.set(environmentId, times);
            for (const saving of Object.keys(unsaved)) times.set(saving, now);
          }),
        ),
      );
    }),
    forget: Effect.fn("ServerProofHistory.forget")(function* (environmentId: EnvironmentId) {
      timesForgotten.set(environmentId, (timesForgotten.get(environmentId) ?? 0) + 1);
      yield* lock.withPermits(1)(
        quietly(
          Effect.gen(function* () {
            unsavedUses.delete(environmentId);
            usesSavedAt.delete(environmentId);
            yield* remember(environmentId, undefined);
            yield* storage.write(environmentId, null);
          }),
        ),
      );
    }),
  });
});

export interface ServerProofSubject {
  readonly httpBaseUrl: string;
  readonly token: string;
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly environmentId: EnvironmentId;
}

/** `answer` is what a proven server's answer can be used with, by whoever holds the sign-in. */
export type AskedServerProof =
  | {
      readonly result: "proven";
      readonly answer: ServerProofAnswer;
      /** What the server says about the session of the sign-in it was asked about. */
      readonly state: ServerProofSessionState;
    }
  | { readonly result: Exclude<ServerProofResult, "proven"> };

/**
 * Asks the server at `httpBaseUrl` to prove that it issued `token`, sending only the token's
 * readable part. A proof says the issuing server is reachable, not that nothing sits in between.
 */
export const askServerProof = Effect.fn("clientRuntime.connection.askServerProof")(function* (
  input: ServerProofSubject,
) {
  const signIn = readSignInToken(input.token);
  // The number is the highest version a server supports, so one above ours still answers ours.
  const highest = input.descriptor.capabilities.serverProofVersion ?? 0;
  if (signIn === null || highest < SERVER_PROOF_VERSION) {
    return { result: "unsupported" } as const;
  }
  const random = yield* SecureRandom.SecureRandom;
  const question = {
    ...signIn,
    environmentId: input.environmentId,
    clientNonce: Base64Url.encode(yield* random.randomBytes(SERVER_PROOF_NONCE_BYTES)),
    offeredVersions: [SERVER_PROOF_VERSION],
  };
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "auth");
  return yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, "/api/auth/server-proof"),
    PROOF_TIMEOUT_MS,
    client.serverProof({
      payload: {
        versions: question.offeredVersions,
        session: question.description,
        clientNonce: question.clientNonce,
        check: makeServerProofAsk(question),
      },
    }),
  ).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "omit",
      redirect: "error",
    }),
    // A version nobody offered is no answer to this question, so it proves nothing either way.
    Effect.map(({ version, serverNonce, proof }): AskedServerProof => {
      if (version !== SERVER_PROOF_VERSION) return { result: "unanswered" };
      const answer = { ...question, version, serverNonce };
      const state = verifyServerProof({ ...answer, proof });
      return state === null ? { result: "mismatch" } : { result: "proven", answer, state };
    }),
    Effect.catch((error) =>
      Effect.succeed<AskedServerProof>({
        result:
          error._tag === "RemoteEnvironmentAuthUndeclaredStatusError" && error.status === 404
            ? "unsupported"
            : error._tag === "EnvironmentRequestInvalidError" &&
                error.reason === "server_proof_refused"
              ? "refused"
              : "unanswered",
      }),
    ),
  );
});

const dayFormatter = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });

const elapsedText = (elapsedMs: number) => {
  const { value, suffix } = formatRelativeElapsed(Math.max(0, elapsedMs));
  if (suffix === null) return value;
  const count = Number.parseInt(value, 10);
  const unit = value.endsWith("m") ? "minute" : value.endsWith("h") ? "hour" : "day";
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
};

/** Where a check is recorded. SSH and Tailcat go through a local forward, whose port says nothing. */
export const proofAddress = (route: "direct" | "ssh" | "tailcat", httpBaseUrl: string): string =>
  route === "direct" ? (URL.parse(httpBaseUrl)?.origin ?? route) : route;

/** What the connection details say about a server's checks: a wrong answer first, then its proof. */
export function serverProofSentences(
  stored: StoredServerProofs | undefined,
  nowMs: number,
): ReadonlyArray<string> {
  const mismatch = stored?.events.findLast(
    (event) => event.kind === "mismatch" && event.lastAt > (stored.pairedAt?.[event.address] ?? -1),
  );
  return [
    ...(mismatch !== undefined && nowMs - mismatch.lastAt < FAILURE_SHOWN_MS
      ? [
          `On ${dayFormatter.format(mismatch.lastAt)}, something else may have answered at this address.`,
        ]
      : []),
    ...(stored?.proven === undefined
      ? []
      : [`Your paired server last answered a check ${elapsedText(nowMs - stored.proven.lastAt)}.`]),
  ];
}
