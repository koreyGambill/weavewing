import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId } from "@weave/contracts";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { persistServerRuntimeState } from "../serverRuntimeState.ts";
import { revokeSession } from "./revokeSession.ts";

const target = AuthSessionId.make("target-session");
const own = AuthSessionId.make("own-session");

it.effect.each([
  { name: "a server that answers", state: true, lock: true, answer: 200, connections: "ended" },
  {
    name: "an older server, which may leave some open",
    state: true,
    lock: true,
    answer: 200,
    older: true,
    connections: "older-server",
  },
  {
    name: "a server that refuses",
    state: true,
    lock: true,
    answer: 500,
    connections: "unanswered",
  },
  { name: "a server without a state file", lock: true, connections: "unanswered" },
  // The process id was reused, and a foreign program answers on the old port.
  { name: "a foreign program on the old port", state: true, answer: 200, connections: "none" },
  { name: "a server from before the lock", state: true, noOwner: true, connections: "unanswered" },
  // Nothing proves that this home's server is running, so the program on the port gets no token.
  {
    name: "a lock that cannot be read",
    state: true,
    broken: true,
    answer: 200,
    connections: "unanswered",
  },
  { name: "no server", connections: "none" },
] satisfies ReadonlyArray<{
  readonly name: string;
  readonly state?: true;
  readonly lock?: true;
  readonly broken?: true;
  readonly noOwner?: true;
  readonly answer?: number;
  readonly older?: true;
  readonly connections: "ended" | "older-server" | "unanswered" | "none";
}>)("tells what became of open connections with $name", (given) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const statePath = `${yield* fs.makeTempDirectoryScoped()}/server-runtime.json`;
    if ("lock" in given) yield* holdServerOwnershipLock(statePath);
    if ("broken" in given) {
      yield* fs.writeFileString(
        `${statePath.replace(/[^/]+$/, "")}server-owner.sqlite`,
        "not a database, but long enough to be read as one".repeat(40),
      );
    }
    if ("state" in given) {
      yield* persistServerRuntimeState({
        path: statePath,
        state: {
          version: 1,
          pid: process.pid,
          ...("noOwner" in given ? {} : { ownerId: "owner" }),
          port: 4999,
          origin: "http://127.0.0.1:4999",
          startedAt: "2026-01-01T00:00:00.000Z",
        },
      });
    }
    const asked: Array<string> = [];
    const inDatabase: Array<string> = [];
    const lifetimes: Array<string> = [];
    const result = yield* revokeSession(statePath, target).pipe(
      Effect.provide(
        Layer.merge(
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({
            issueSession: (input) => {
              lifetimes.push(Duration.format(input?.ttl ?? Duration.infinity));
              return Effect.succeed({
                sessionId: own,
                token: "own-token",
              } as EnvironmentAuth.IssuedBearerSession);
            },
            revokeSession: (id) => Effect.sync(() => inDatabase.push(id) > 0),
          }),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                asked.push(`${request.method} ${request.url} ${request.headers.authorization}`);
                return HttpClientResponse.fromWeb(
                  request,
                  Response.json(
                    { revoked: true, ...("older" in given ? {} : { endsConnections: true }) },
                    { status: "answer" in given ? given.answer : 500 },
                  ),
                );
              }),
            ),
          ),
        ),
      ),
    );
    assert.deepEqual(result, { revoked: true, connections: given.connections });
    // Only the server that holds the lock ever sees a token.
    const sent = "state" in given && "lock" in given;
    assert.deepEqual(
      asked,
      sent ? ["POST http://127.0.0.1:4999/api/auth/clients/revoke Bearer own-token"] : [],
    );
    assert.deepEqual(lifetimes, sent ? ["1m"] : []);
    // The credential is dead either way, and the command leaves no session of its own behind.
    assert.deepEqual(inDatabase, [
      ...(sent ? [own] : []),
      ...(sent && given.answer === 200 ? [] : [target]),
    ]);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);
