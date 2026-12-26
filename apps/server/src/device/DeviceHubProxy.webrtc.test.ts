import { expect, it } from "@effect/vitest";
import { AuthSessionId, DeviceHostId } from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as DeviceService from "./DeviceService.ts";
import * as DeviceHubProxy from "./DeviceHubProxy.ts";

const hostId = DeviceHostId.make("remote-host");
const session = (id: string): EnvironmentAuth.AuthenticatedSession => ({
  sessionId: AuthSessionId.make(id),
  subject: id,
  method: "bearer-access-token",
  scopes: [],
});
const view = {
  hostId,
  closePath: "/vendor/serve-emu/webrtc/close",
  search: "device=phone",
  viewer: "viewer",
};

/** A device host whose address changes, and sessions that end when the test says so. */
const setup = Effect.fn("webRtcTest.setup")(function* () {
  const ends = new Map<string, Deferred.Deferred<void>>();
  const endOf = (id: string) => {
    const end = ends.get(id) ?? Deferred.makeUnsafe<void>();
    ends.set(id, end);
    return end;
  };
  const state = { origin: "http://old:1" as string | null, listening: "http://old:1" };
  const reached: Array<string> = [];
  const logged: Array<unknown> = [];
  const views = yield* DeviceHubProxy.makeWebRtcViews.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          awaitSessionEnd: ({ sessionId }) => Deferred.await(endOf(sessionId)),
        }),
        Layer.succeed(DeviceService.DeviceService, {
          currentReadiness: () =>
            Effect.sync(() =>
              state.origin === null ? null : { hostId, hub: { origin: state.origin } },
            ),
        } as unknown as DeviceService.DeviceService["Service"]),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            request.url.startsWith(state.listening)
              ? Effect.sync(() => {
                  reached.push(request.url);
                  return HttpClientResponse.fromWeb(request, new Response("{}"));
                })
              : Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request }),
                  }),
                ),
          ),
        ),
      ),
    ),
  );
  const layerLogs = Logger.layer([Logger.make(({ message }) => void logged.push(message))]);
  return {
    views: {
      opened: (id: string) => views.opened(session(id), view).pipe(Effect.provide(layerLogs)),
      closed: (id: string) => views.closed(session(id), view),
    },
    end: (id: string) => Deferred.succeed(endOf(id), undefined),
    state,
    reached,
    logged,
  };
});

it.effect("closes a view at the host's new address, also when it is still reconnecting", () =>
  Effect.gen(function* () {
    const { views, end, state, reached } = yield* setup();
    yield* views.opened("lost");
    // The connection to the host drops: its old port is dead, and there is no new one yet.
    state.listening = "http://new:2";
    yield* end("lost");
    yield* TestClock.adjust("30 seconds");
    state.origin = null;
    yield* TestClock.adjust("2 minutes");
    expect(reached).toEqual([]);
    state.origin = "http://new:2";
    yield* TestClock.adjust("5 seconds");
    expect(reached).toEqual(["http://new:2/vendor/serve-emu/webrtc/close?device=phone"]);
    yield* TestClock.adjust("1 hour");
    expect(reached).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("gives up after ten minutes and says what that means", () =>
  Effect.gen(function* () {
    const { views, end, state, reached, logged } = yield* setup();
    yield* views.opened("lost");
    state.origin = null;
    yield* end("lost");
    yield* TestClock.adjust("9 minutes");
    expect(logged).toEqual([]);
    yield* TestClock.adjust("2 minutes");
    expect(JSON.stringify(logged)).toContain("may still see a phone's picture");
    state.origin = "http://old:1";
    yield* TestClock.adjust("1 hour");
    expect(reached).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("keeps each session's watch when another uses the same viewer id", () =>
  Effect.gen(function* () {
    const { views, end, reached } = yield* setup();
    yield* views.opened("lost");
    yield* views.opened("other");
    yield* views.closed("other");
    yield* end("lost");
    yield* TestClock.adjust("1 second");
    expect(reached).toHaveLength(1);
    // Its own close ends the watch, so nothing is sent later.
    yield* views.opened("tidy");
    yield* views.closed("tidy");
    yield* end("tidy");
    yield* TestClock.adjust("1 minute");
    expect(reached).toHaveLength(1);
  }).pipe(Effect.scoped),
);
