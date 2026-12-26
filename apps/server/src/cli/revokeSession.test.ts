import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId } from "@weave/contracts";
import { assert, it } from "@effect/vitest";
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
  { name: "a server that answers", state: true, lock: true, status: 200, connections: "ended" },
  { name: "a server that refuses", state: true, lock: true, status: 500, connections: "unknown" },
  { name: "a server without a state file", state: false, lock: true, connections: "unknown" },
  { name: "a state file left by another process", state: true, status: 500, connections: "none" },
  { name: "no server", state: false, connections: "none" },
])("tells what became of open connections with $name", (given) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const statePath = `${yield* fs.makeTempDirectoryScoped()}/server-runtime.json`;
    if (given.lock) yield* holdServerOwnershipLock(statePath);
    if (given.state) {
      yield* persistServerRuntimeState({
        path: statePath,
        state: {
          version: 1,
          pid: process.pid,
          port: 4999,
          origin: "http://127.0.0.1:4999",
          startedAt: "2026-01-01T00:00:00.000Z",
        },
      });
    }
    const asked: Array<string> = [];
    const inDatabase: Array<string> = [];
    const result = yield* revokeSession(statePath, target).pipe(
      Effect.provide(
        Layer.merge(
          Layer.mock(EnvironmentAuth.EnvironmentAuth)({
            issueSession: () =>
              Effect.succeed({
                sessionId: own,
                token: "own-token",
              } as EnvironmentAuth.IssuedBearerSession),
            revokeSession: (id) => Effect.sync(() => inDatabase.push(id) > 0),
          }),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                asked.push(`${request.method} ${request.url} ${request.headers.authorization}`);
                return HttpClientResponse.fromWeb(
                  request,
                  Response.json({ revoked: true }, { status: given.status ?? 500 }),
                );
              }),
            ),
          ),
        ),
      ),
    );
    assert.deepEqual(result, { revoked: true, connections: given.connections });
    assert.deepEqual(
      asked,
      given.state ? ["POST http://127.0.0.1:4999/api/auth/clients/revoke Bearer own-token"] : [],
    );
    // The credential is dead either way, and the command leaves no session of its own behind.
    assert.deepEqual(inDatabase, [
      ...(given.state ? [own] : []),
      ...(given.connections === "ended" ? [] : [target]),
    ]);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);
