import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope } from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import { OtlpSerialization } from "effect/observability";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as ServerHttp from "./http.ts";
import * as BrowserTraceCollector from "./observability/BrowserTraceCollector.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettings from "./serverSettings.ts";

const recorded: Array<string> = [];
const forwarded: Array<string> = [];

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.map(
    ServerConfig.ServerConfig,
    (config) =>
      ({
        ...config,
        otlpTracesUrl: "https://collector.example.test/v1/traces",
      }) satisfies ServerConfig.ServerConfig["Service"],
  ),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-local-traces-" })));
const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(layerNode),
);
const layerServices = Layer.mergeAll(
  layerAuth,
  layerConfig.pipe(Layer.provide(layerNode)),
  OtlpSerialization.layerJson,
  ServerSettings.layerTest(),
  Layer.succeed(BrowserTraceCollector.BrowserTraceCollector, {
    record: (records) => Effect.sync(() => void recorded.push(...records.map((r) => r.name))),
  }),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        forwarded.push(request.url);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
      }),
    ),
  ),
);
const layerRoutes = Layer.mergeAll(
  ServerHttp.layerOtlpTracesProxyRoute,
  ServerHttp.layerLocalTracesRoute,
);

const body = (name: string) => ({
  resourceSpans: [
    {
      scopeSpans: [
        {
          spans: [
            {
              traceId: "a",
              spanId: "b",
              name,
              kind: 1,
              startTimeUnixNano: "1",
              endTimeUnixNano: "2",
            },
          ],
        },
      ],
    },
  ],
});

it.live("writes local traces to this server only, and only while the user allows it", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(layerServices),
      ),
    );
    const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
    const post = Effect.fnUntraced(function* (path: string, token: string | null) {
      const request = HttpClientRequest.post(`/api/observability/v1/${path}`).pipe(
        HttpClientRequest.bodyJsonUnsafe(body(path)),
        token === null ? (same) => same : HttpClientRequest.bearerToken(token),
      );
      return (yield* HttpClient.execute(request)).status;
    });
    const { token } = yield* auth.issueSession({});
    const reader = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });

    // Off by default.
    expect(yield* post("local-traces", token)).toBe(404);
    expect(recorded).toEqual([]);
    yield* Context.get(context, ServerSettings.ServerSettingsService).updateSettings({
      recordPhoneTimings: true,
    });
    expect(yield* post("local-traces", token)).toBe(204);
    expect(yield* post("local-traces", null)).toBe(401);
    expect(yield* post("local-traces", reader.token)).toBe(403);
    expect([recorded, forwarded]).toEqual([["local-traces"], []]);

    expect(yield* post("traces", token)).toBe(204);
    expect(recorded).toEqual(["local-traces", "traces"]);
    expect(forwarded).toEqual(["https://collector.example.test/v1/traces"]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
