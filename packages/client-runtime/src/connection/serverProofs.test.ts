import {
  type AuthServerProofRequest,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@weave/contracts";
import { makeServerProof, readSignInToken, SERVER_PROOF_VERSION } from "@weave/shared/serverProof";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RpcHttp from "../rpc/http.ts";
import {
  makeServerProofHistory,
  ServerProofHistory,
  type ServerProofCheck,
  serverProofSentences,
  type StoredServerProofs,
} from "./serverProofs.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const ORIGIN = "http://192.168.1.2:3773";
const TOKEN = `ZGVzY3JpcHRpb24.${"A".repeat(43)}`;
const DAY_MS = 24 * 60 * 60 * 1_000;

/** Storage as a device keeps it, and how often it was written. */
const memoryStorage = () => {
  const texts = new Map<EnvironmentId, string>();
  const storage = {
    writes: 0,
    texts,
    read: (environmentId: EnvironmentId) => Effect.sync(() => texts.get(environmentId) ?? null),
    write: (environmentId: EnvironmentId, raw: string | null) =>
      Effect.sync(() => {
        storage.writes++;
        if (raw === null) texts.delete(environmentId);
        else texts.set(environmentId, raw);
      }),
  };
  return storage;
};

const stored = (history: Effect.Success<ReturnType<typeof makeServerProofHistory>>) =>
  Stream.runHead(history.watch(ENVIRONMENT_ID)).pipe(Effect.map(Option.getOrThrow));

type Answer = (question: AuthServerProofRequest) => unknown;

/** A server that accepts every sign-in, and what it was asked. */
const makeServer = (options: { readonly version?: number; readonly answer?: Answer }) => {
  const asked: Array<string> = [];
  let proofAsked = Promise.withResolvers<void>();
  const descriptor = {
    environmentId: ENVIRONMENT_ID,
    label: "Server",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "0.0.0-test",
    capabilities: {
      repositoryIdentity: true,
      ...(options.version === undefined ? {} : { serverProofVersion: options.version }),
    },
  } as ExecutionEnvironmentDescriptor;
  const fetchFn = (async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    asked.push(pathname);
    if (pathname.endsWith("/environment")) return Response.json(descriptor);
    if (!pathname.endsWith("/server-proof")) {
      return Response.json({ ticket: "ticket", expiresAt: "2026-06-06T01:00:00.000Z" });
    }
    const body = await new Response(init?.body).text();
    expect(body).not.toContain(TOKEN.split(".")[1]);
    proofAsked.resolve();
    const answer = options.answer?.(JSON.parse(body));
    return answer === undefined
      ? new Promise<Response>(() => {})
      : answer instanceof Response
        ? answer
        : Response.json(answer);
  }) satisfies typeof fetch;
  return {
    asked,
    descriptor,
    fetchFn,
    /** Resolves once a proof was asked for since the last call. */
    proofAsked: async () => {
      await proofAsked.promise;
      proofAsked = Promise.withResolvers();
    },
  };
};

const genuine: Answer = ({ versions, session, clientNonce }) => {
  const serverNonce = "server-nonce";
  const { signature } = readSignInToken(TOKEN)!;
  return {
    version: SERVER_PROOF_VERSION,
    serverNonce,
    proof: makeServerProof(
      {
        signature,
        environmentId: ENVIRONMENT_ID,
        description: session,
        clientNonce,
        offeredVersions: versions,
        version: SERVER_PROOF_VERSION,
        serverNonce,
      },
      "active",
    ),
  };
};
const madeUp: Answer = () => ({
  version: SERVER_PROOF_VERSION,
  serverNonce: "server-nonce",
  proof: "C".repeat(43),
});

/** A client that saved `TOKEN` for the server, as one run of the app. */
const openClient = Effect.fn(function* (
  server: ReturnType<typeof makeServer>,
  storage: Parameters<typeof makeServerProofHistory<string>>[0] = memoryStorage(),
) {
  const history = yield* makeServerProofHistory(storage);
  const recorded = yield* Queue.unbounded<void>();
  const context = yield* Layer.build(
    RemoteEnvironmentAuthorization.layer.pipe(
      Layer.provide([
        RpcHttp.layerRemoteHttpClient(server.fetchFn),
        SecureRandom.layerWebCrypto,
        Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: {} }),
        Layer.succeed(ServerProofHistory, {
          ...history,
          begin: (environmentId) =>
            history
              .begin(environmentId)
              .pipe(
                Effect.map(
                  (record) => (check) =>
                    record(check).pipe(Effect.andThen(Queue.offer(recorded, undefined))),
                ),
              ),
        }),
      ]),
    ),
  );
  const remote = Context.get(
    context,
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );
  return {
    history,
    remote,
    checkEnded: Queue.take(recorded),
    signIn: remote.authorizeBearer({
      expectedEnvironmentId: ENVIRONMENT_ID,
      httpBaseUrl: ORIGIN,
      wsBaseUrl: ORIGIN.replace("http", "ws"),
      bearerToken: TOKEN,
      connectionMethod: "direct",
      checkedRoute: "direct",
    }),
  };
});

describe("checking a server beside the sign-in", () => {
  it.effect("remembers when the server first and last proved itself, across restarts", () =>
    Effect.gen(function* () {
      const server = makeServer({ version: SERVER_PROOF_VERSION, answer: genuine });
      const storage = memoryStorage();
      yield* TestClock.setTime(1_000);
      const client = yield* openClient(server, storage);
      yield* client.signIn;
      yield* client.checkEnded;

      yield* TestClock.setTime(5_000);
      const restarted = yield* openClient(server, storage);
      yield* restarted.signIn;
      yield* restarted.checkEnded;
      expect(yield* stored(restarted.history)).toEqual({
        proven: { firstAt: 1_000, lastAt: 5_000 },
        events: [],
        // It proves itself, but does not announce that it takes proofs for signing in.
        savedSignIn: { "no-capability": { firstAt: 1_000, lastAt: 5_000, count: 2 } },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("signs in without waiting for a check that reaches its limit every time", () =>
    Effect.gen(function* () {
      const server = makeServer({ version: SERVER_PROOF_VERSION, answer: () => undefined });
      const client = yield* openClient(server);
      for (let time = 0; time < 3; time++) {
        // The clock stands still, so a sign-in that waited for the check would never return.
        expect((yield* client.signIn).socketUrl).toContain("wsTicket=ticket");
        yield* Effect.promise(() => server.proofAsked());
        yield* TestClock.adjust("2 seconds");
        yield* client.checkEnded;
      }
      expect(yield* stored(client.history)).toMatchObject({
        events: [{ kind: "unanswered", address: ORIGIN, count: 3, durationMs: 2_000 }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["a made-up check value", madeUp, "mismatch"],
    [
      "another kind of page",
      () => new Response("<html>Sign in to this network</html>"),
      "unanswered",
    ],
    [
      "an answer cut off halfway",
      () =>
        new Response('{"version":1,"serverNonce":"ser', {
          headers: { "content-type": "application/json" },
        }),
      "unanswered",
    ],
    [
      "a version nobody offered",
      () => ({ ...Object(madeUp({} as never)), version: 9 }),
      "unanswered",
    ],
    ["another program's error", () => new Response(null, { status: 400 }), "unanswered"],
    [
      "a refused question",
      () =>
        Response.json(
          {
            _tag: "EnvironmentRequestInvalidError",
            code: "invalid_request",
            reason: "server_proof_refused",
            traceId: "trace",
          },
          { status: 400 },
        ),
      "refused",
    ],
    ["too many questions", () => new Response(null, { status: 429 }), "unanswered"],
  ] satisfies ReadonlyArray<readonly [string, Answer, string]>)(
    "still signs in after %s, and only a complete wrong answer is a mismatch",
    ([, answer, kind]) =>
      Effect.gen(function* () {
        const client = yield* openClient(makeServer({ version: SERVER_PROOF_VERSION, answer }));
        expect((yield* client.signIn).httpAuthorization?.token).toBe(TOKEN);
        yield* client.checkEnded;
        expect((yield* stored(client.history))?.events).toMatchObject([{ kind }]);
      }).pipe(Effect.scoped),
  );

  it.effect("asks a server that also supports later versions with its own", () =>
    Effect.gen(function* () {
      const asked: Array<ReadonlyArray<number>> = [];
      const client = yield* openClient(
        makeServer({
          version: SERVER_PROOF_VERSION + 1,
          answer: (question) => {
            asked.push(question.versions);
            return genuine(question);
          },
        }),
      );
      yield* client.signIn;
      yield* client.checkEnded;
      expect(asked).toEqual([[SERVER_PROOF_VERSION]]);
      expect(yield* stored(client.history)).toMatchObject({ proven: {}, events: [] });
    }).pipe(Effect.scoped),
  );

  it.effect("checks a new sign-in itself while an earlier one is still being checked", () =>
    Effect.gen(function* () {
      const server = makeServer({ version: SERVER_PROOF_VERSION, answer: () => undefined });
      const client = yield* openClient(server);
      const check = (token: string) =>
        client.remote.checkServer({
          environmentId: ENVIRONMENT_ID,
          httpBaseUrl: ORIGIN,
          token,
          descriptor: server.descriptor,
          route: "direct",
        });
      yield* check(TOKEN);
      yield* check(TOKEN);
      yield* Effect.promise(() => server.proofAsked());
      yield* check(`bmV3ZXI.${"A".repeat(43)}`);
      yield* Effect.promise(() => server.proofAsked());
      expect(server.asked.filter((path) => path.endsWith("/server-proof"))).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("notes a new pairing with a server that did not prove itself", () =>
    Effect.gen(function* () {
      const pairAgainWith = Effect.fn(function* (answer: Answer) {
        const server = makeServer({ version: SERVER_PROOF_VERSION, answer });
        const client = yield* openClient(server);
        const check = yield* client.remote.checkServer({
          environmentId: ENVIRONMENT_ID,
          httpBaseUrl: "http://127.0.0.1:4010",
          token: TOKEN,
          descriptor: server.descriptor,
          route: "ssh",
        });
        yield* client.checkEnded;
        yield* check.pairedAgain;
        if (answer !== genuine) yield* client.checkEnded;
        return (yield* stored(client.history))?.events.map(({ kind, address }) => [kind, address]);
      });
      expect(yield* pairAgainWith(genuine)).toEqual([]);
      expect(yield* pairAgainWith(madeUp)).toEqual([
        ["mismatch", "ssh"],
        ["paired-unproven", "ssh"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "records no failed check of a server too old for one, unless it once proved itself",
    () =>
      Effect.gen(function* () {
        const storage = memoryStorage();
        const old = makeServer({});
        const client = yield* openClient(old, storage);
        yield* client.signIn;
        yield* client.checkEnded;
        expect(old.asked.some((path) => path.endsWith("/server-proof"))).toBe(false);
        expect(yield* stored(client.history)).toMatchObject({
          events: [],
          savedSignIn: { "no-capability": { count: 1 } },
        });

        const updated = yield* openClient(
          makeServer({ version: SERVER_PROOF_VERSION, answer: genuine }),
          storage,
        );
        yield* updated.signIn;
        yield* updated.checkEnded;
        const wentBack = yield* openClient(old, storage);
        yield* wentBack.signIn;
        yield* wentBack.checkEnded;
        expect((yield* stored(wentBack.history))?.events).toMatchObject([{ kind: "unanswered" }]);
      }).pipe(Effect.scoped),
  );

  it.effect("signs in when the record cannot be read or saved", () =>
    Effect.gen(function* () {
      const client = yield* openClient(
        makeServer({ version: SERVER_PROOF_VERSION, answer: genuine }),
        { read: () => Effect.fail("locked"), write: () => Effect.die("full") },
      );
      expect((yield* client.signIn).socketUrl).toContain("wsTicket=ticket");
      yield* client.checkEnded;
    }).pipe(Effect.scoped),
  );
});

describe("the record of checks", () => {
  const checked = (address: string, result: ServerProofCheck["result"]): ServerProofCheck => ({
    address,
    result,
    durationMs: 1,
  });

  it.effect("saves a failure at once and routine results once a day", () =>
    Effect.gen(function* () {
      const storage = memoryStorage();
      const history = yield* makeServerProofHistory(storage);
      const record = yield* history.begin(ENVIRONMENT_ID);
      const writesFor = Effect.fnUntraced(function* (check: ServerProofCheck) {
        const before = storage.writes;
        yield* record(check);
        return storage.writes - before;
      });
      expect(yield* writesFor(checked("a", "proven"))).toBe(1);
      expect(yield* writesFor(checked("a", "unanswered"))).toBe(1);
      yield* TestClock.adjust("1 hour");
      expect(yield* writesFor(checked("a", "proven"))).toBe(0);
      expect(yield* writesFor(checked("a", "unanswered"))).toBe(0);
      expect(yield* writesFor(checked("a", "mismatch"))).toBe(1);
      expect(yield* writesFor(checked("a", "mismatch"))).toBe(1);
      // What was not saved is still shown while the app runs, and the next save includes it.
      yield* TestClock.adjust("1 hour");
      yield* record(checked("a", "proven"));
      expect((yield* stored(history))?.proven?.lastAt).toBe(2 * 60 * 60 * 1_000);
      yield* TestClock.adjust("1 day");
      expect(yield* writesFor(checked("a", "proven"))).toBe(1);
    }),
  );

  it.effect("counts each reason to send the saved sign-in, across windows and restarts", () =>
    Effect.gen(function* () {
      const storage = memoryStorage();
      const [here, there] = [
        yield* makeServerProofHistory(storage),
        yield* makeServerProofHistory(storage),
      ];
      const counts = () =>
        Object.entries(JSON.parse(storage.texts.get(ENVIRONMENT_ID)!).savedSignIn).map(
          ([reason, uses]) => `${reason} ${(uses as { count: number }).count}`,
        );
      yield* here.sentSavedSignIn(ENVIRONMENT_ID, "question");
      yield* there.sentSavedSignIn(ENVIRONMENT_ID, "question");
      yield* here.sentSavedSignIn(ENVIRONMENT_ID, "pause");
      expect(counts()).toEqual(["question 2", "pause 1"]);
      // Not written for each request, and nothing is lost by that.
      const { writes } = storage;
      for (let sent = 0; sent < 50; sent++) yield* here.sentSavedSignIn(ENVIRONMENT_ID, "pause");
      expect(storage.writes).toBe(writes);
      yield* TestClock.adjust(10_000);
      yield* here.sentSavedSignIn(ENVIRONMENT_ID, "pause");
      expect(counts()).toEqual(["question 2", "pause 52"]);

      // A reason only a later version knows costs the server neither its history nor its counts.
      const text = JSON.parse(storage.texts.get(ENVIRONMENT_ID)!);
      text.savedSignIn.later = text.savedSignIn.pause;
      storage.texts.set(ENVIRONMENT_ID, JSON.stringify(text));
      const restarted = yield* makeServerProofHistory(storage);
      const record = yield* restarted.begin(ENVIRONMENT_ID);
      yield* record({ address: ORIGIN, result: "proven", durationMs: 1 });
      expect(counts()).toEqual(["question 2", "pause 52", "later 52"]);
      expect(yield* stored(restarted)).toMatchObject({ proven: {} });
    }),
  );

  it.effect("loses no count while it saves others, or when saving them fails", () =>
    Effect.gen(function* () {
      const memory = memoryStorage();
      const writing = yield* Queue.unbounded<void>();
      const outcomes = yield* Queue.unbounded<"saved" | "failed">();
      const history = yield* makeServerProofHistory({
        read: memory.read,
        write: Effect.fnUntraced(function* (environmentId: EnvironmentId, raw: string | null) {
          yield* Queue.offer(writing, undefined);
          if ((yield* Queue.take(outcomes)) === "failed") return yield* Effect.fail("full");
          yield* memory.write(environmentId, raw);
        }),
      });
      const send = Effect.forkChild(history.sentSavedSignIn(ENVIRONMENT_ID, "pause"));
      const count = () =>
        JSON.parse(memory.texts.get(ENVIRONMENT_ID) ?? "{}").savedSignIn?.pause.count;

      const first = yield* send;
      yield* Queue.take(writing);
      const during = yield* send;
      yield* Effect.yieldNow;
      yield* Queue.offer(outcomes, "failed");
      yield* Fiber.join(first);
      expect(count()).toBeUndefined();

      // Now both are saved, with one more that comes in meanwhile and is saved the next time.
      yield* Queue.take(writing);
      const meanwhile = yield* send;
      yield* Effect.yieldNow;
      yield* Queue.offerAll(outcomes, ["saved", "saved"]);
      yield* Fiber.join(during);
      yield* Fiber.join(meanwhile);
      expect(count()).toBe(3);
    }),
  );

  it.effect("keeps each server apart, and what another window wrote", () =>
    Effect.gen(function* () {
      const storage = memoryStorage();
      const other = EnvironmentId.make("environment-2");
      storage.texts.set(other, "damaged");
      const [first, second] = [
        yield* makeServerProofHistory(storage),
        yield* makeServerProofHistory(storage),
      ];
      yield* (yield* first.begin(ENVIRONMENT_ID))(checked("a", "mismatch"));
      yield* (yield* second.begin(ENVIRONMENT_ID))(checked("b", "mismatch"));
      expect((yield* stored(second))?.events.map(({ address }) => address)).toEqual(["a", "b"]);
      expect(storage.texts.get(other)).toBe("damaged");
      yield* second.forget(ENVIRONMENT_ID);
      expect([...storage.texts.keys()]).toEqual([other]);
    }),
  );

  it.effect("shows a mismatch until the user pairs again at that address", () =>
    Effect.gen(function* () {
      const storage = memoryStorage();
      const history = yield* makeServerProofHistory(storage);
      const mismatchAt = Effect.fnUntraced(function* (address: string) {
        yield* (yield* history.begin(ENVIRONMENT_ID))(checked(address, "mismatch"));
        yield* TestClock.adjust("1 minute");
      });
      const shown = Effect.fnUntraced(function* () {
        // As after a restart, so it has to be what was saved.
        const restarted = yield* makeServerProofHistory(storage);
        return serverProofSentences(yield* stored(restarted), 10 * 60_000).length;
      });
      yield* TestClock.adjust("1 minute");
      yield* mismatchAt("a");
      yield* history.paired(ENVIRONMENT_ID, "b");
      expect(yield* shown()).toBe(1);
      yield* history.paired(ENVIRONMENT_ID, "a");
      expect(yield* shown()).toBe(0);
      yield* TestClock.adjust("1 minute");
      yield* mismatchAt("a");
      expect(yield* shown()).toBe(1);
    }),
  );

  it.effect("drops a check of the sign-in that a pairing replaced, also from another window", () =>
    Effect.gen(function* () {
      const storage = memoryStorage();
      const [here, there] = [
        yield* makeServerProofHistory(storage),
        yield* makeServerProofHistory(storage),
      ];
      const finish = [yield* here.begin(ENVIRONMENT_ID), yield* there.begin(ENVIRONMENT_ID)];
      yield* TestClock.adjust("1 second");
      yield* here.paired(ENVIRONMENT_ID, "a");
      yield* TestClock.adjust("1 second");
      for (const record of finish) yield* record(checked("a", "mismatch"));
      expect((yield* stored(here))?.events).toEqual([]);
    }),
  );

  it.effect("drops a check that ends after its server was removed", () =>
    Effect.gen(function* () {
      const history = yield* makeServerProofHistory(memoryStorage());
      const finish = yield* history.begin(ENVIRONMENT_ID);
      yield* history.forget(ENVIRONMENT_ID);
      yield* finish(checked("a", "mismatch"));
      expect(yield* stored(history)).toBeUndefined();
    }),
  );

  it.effect("stays bounded, and lets slow addresses go before a mismatch", () =>
    Effect.gen(function* () {
      const history = yield* makeServerProofHistory(memoryStorage());
      const record = yield* history.begin(ENVIRONMENT_ID);
      yield* record(checked("a", "mismatch"));
      for (let index = 0; index < 30; index++) yield* record(checked(`${index}`, "unanswered"));
      const events = (yield* stored(history))?.events ?? [];
      expect(events).toHaveLength(20);
      expect(events[0]).toMatchObject({ address: "a", kind: "mismatch" });
    }),
  );
});

describe("the connection details", () => {
  const now = Date.UTC(2026, 11, 29, 12);
  const event = (kind: StoredServerProofs["events"][number]["kind"], lastAt: number) => ({
    kind,
    address: ORIGIN,
    firstAt: lastAt,
    lastAt,
    count: 1,
    durationMs: 1,
  });
  const proven = { firstAt: 0, lastAt: now - 5 * 60_000 };
  const proof = /^Your paired server last answered a check 5 minutes ago\.$/;
  const cases: ReadonlyArray<readonly [string, StoredServerProofs, ReadonlyArray<RegExp>]> = [
    ["a recent proof", { proven, events: [] }, [proof]],
    [
      "a mismatch and a later proof",
      { proven, events: [event("mismatch", now - DAY_MS)] },
      [/^On .*28.*, something else may have answered at this address\.$/, proof],
    ],
    [
      "a mismatch from long ago",
      { proven, events: [event("mismatch", now - 31 * DAY_MS)] },
      [proof],
    ],
    [
      "results that say little",
      { events: [event("refused", now), event("unanswered", now), event("paired-unproven", now)] },
      [],
    ],
  ];

  it.each(cases)("say what fits %s", (_, history, expected) => {
    expect(serverProofSentences(history, now)).toEqual(
      expected.map((sentence) => expect.stringMatching(sentence)),
    );
  });
});
