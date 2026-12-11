import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Contracts from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

// The shipped minimum is 0, so nothing is refused; raise it above this build for the routes.
vi.mock("@weave/contracts", async (importOriginal) => {
  const actual = await importOriginal<typeof Contracts>();
  return { ...actual, MINIMUM_CLIENT_WIRE_REVISION: actual.CLIENT_WIRE_REVISION + 1 };
});

class AuthTestApi extends HttpApi.make("environment").add(
  Contracts.EnvironmentHttpApi.groups.auth,
) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-auth-revision-test-" })),
);

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

// Served in this test's scope so the test and the routes share one session store.
it.live("refuses an outdated client its connection ticket but still issues media tickets", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
      ),
    );
    const session = yield* Context.get(context, EnvironmentAuth.EnvironmentAuth).issueSession({});
    const client = yield* HttpClient.HttpClient;
    const ticketFor = (use: string, query = "") =>
      client
        .post(`/api/auth/websocket-ticket/${use}${query}`, {
          headers: { authorization: `Bearer ${session.token}` },
        })
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(
              Effect.map((body) => [response.status, (body as { code?: string }).code]),
            ),
          ),
          Effect.orDie,
        );

    expect(
      yield* ticketFor(
        "rpc",
        `?${Contracts.CLIENT_WIRE_REVISION_QUERY_PARAM}=${Contracts.CLIENT_WIRE_REVISION}`,
      ),
    ).toEqual([426, "client_out_of_date"]);
    expect(yield* ticketFor("media")).toEqual([200, undefined]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeHttpServer.layerTest,
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: () => Effect.succeedNone,
            set: () => Effect.void,
            create: () => Effect.void,
            getOrCreateRandom: () => Effect.die("Not used by these routes."),
            remove: () => Effect.void,
          }),
        ),
      ),
    ),
  ),
);
