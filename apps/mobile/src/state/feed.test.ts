import { expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@weave/client-runtime/connection";
import type { RpcSession } from "@weave/client-runtime/rpc";
import { Channel, EnvironmentId, WS_METHODS } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

const computer = vi.hoisted(() => ({
  environments: undefined as EnvironmentRegistry.EnvironmentRegistry["Service"] | undefined,
  /** Answers what this phone may do there. */
  rights: async (): Promise<Response> => new Response(null, { status: 503 }),
}));

vi.mock("../connection/runtime", async () => {
  const { EnvironmentRegistry } = await import("@weave/client-runtime/connection");
  const { layerRemoteHttpClient } = await import("@weave/client-runtime/rpc");
  const Layer = await import("effect/Layer");
  const { Atom } = await import("effect/reactivity");
  return {
    connectionAtomRuntime: Atom.runtime(
      Layer.suspend(() =>
        Layer.merge(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, computer.environments!),
          layerRemoteHttpClient(() => computer.rights()),
        ),
      ),
    ),
  };
});

import { feedPosts } from "./feed";
import { environmentSession } from "./session";

const home = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("home"),
  label: "Home",
  httpBaseUrl: "https://home.example.test",
  wsBaseUrl: "wss://home.example.test",
});
const target = {
  environmentId: home.environmentId,
  input: { channelId: Channel.fields.id.make("ebfe481b-1075-488b-a572-4b88a8a15c22") },
};
const rights = environmentSession.sessionStateAtom(home.environmentId);
const mayRead = (scopes: readonly string[]) => async () =>
  Response.json({
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "test",
    },
    scopes,
  });
const page = { posts: [], nextCursor: null };

/** A channel open on the phone, on a computer that let it read. */
const openChannel = Effect.gen(function* () {
  const session = yield* SubscriptionRef.make(Option.none<RpcSession>());
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: home,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
    }),
    session,
    prepared: yield* SubscriptionRef.make(
      Option.some<PreparedConnection>({
        environmentId: home.environmentId,
        label: home.label,
        httpBaseUrl: home.httpBaseUrl,
        socketUrl: "wss://home.example.test/ws",
        httpAuthorization: { _tag: "Bearer", token: "token" },
        target: home,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  computer.environments = {
    run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_id: EnvironmentId, stream: Stream.Stream<unknown>) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
  /** Gives back what is asked for posts over the new connection. */
  const connect = Effect.fnUntraced(function* () {
    const asked = vi.fn(() => Effect.succeed(page));
    yield* SubscriptionRef.set(
      session,
      Option.some({
        client: { [WS_METHODS.channelsPosts]: asked },
        initialConfig: Effect.never,
        closed: Effect.never,
      } as unknown as RpcSession),
    );
    return asked;
  });
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (atoms) =>
    Effect.sync(() => atoms.dispose()),
  );
  const shows = (atom: Atom.Atom<unknown>, result: object) =>
    Effect.promise(() => vi.waitFor(() => expect(registry.get(atom)).toMatchObject(result)));
  computer.rights = mayRead(["orchestration:read"]);
  const asked = yield* connect();
  registry.mount(rights);
  registry.mount(feedPosts(target));
  yield* shows(feedPosts(target), { _tag: "Success", value: page, waiting: false });
  return { registry, connect, asked, shows };
});

it.effect("reads posts again once a computer that came back says what this phone may do", () =>
  Effect.gen(function* () {
    const { registry, connect, shows } = yield* openChannel;
    computer.rights = async () => new Response(null, { status: 503 });
    const asked = yield* connect();
    yield* shows(rights, { _tag: "Failure", waiting: false });
    expect(asked).not.toHaveBeenCalled();
    computer.rights = mayRead(["orchestration:read"]);
    registry.refresh(rights);
    yield* Effect.promise(() => vi.waitFor(() => expect(asked).toHaveBeenCalled()));
    yield* shows(feedPosts(target), { _tag: "Success", value: page, waiting: false });
  }),
);

it.effect("reads posts anew when asked to, and fails once the computer says no", () =>
  Effect.gen(function* () {
    const { registry, asked, shows } = yield* openChannel;
    const before = asked.mock.calls.length;
    registry.refresh(feedPosts(target));
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(before)),
    );
    computer.rights = mayRead([]);
    registry.refresh(rights);
    yield* shows(feedPosts(target), { _tag: "Failure" });
  }),
);
