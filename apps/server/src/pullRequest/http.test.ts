import { expect, it } from "@effect/vitest";
import {
  type AuthEnvironmentScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@weave/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as PullRequestHttp from "./http.ts";
import * as PullRequestService from "./PullRequestService.ts";

class DiffTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.pullRequests) {}

it.effect("serves a pull request's diff only to a connection that may read threads", () =>
  Effect.gen(function* () {
    let scopes: ReadonlyArray<AuthEnvironmentScope> = [];
    let reads = 0;
    const routes = HttpApiBuilder.layer(DiffTestApi).pipe(
      Layer.provide(PullRequestHttp.layer),
      Layer.provide(
        Layer.mock(PullRequestService.PullRequestService)({
          diff: () =>
            Effect.sync(() => {
              reads++;
              return { patch: "secret change", truncated: false, nextCursor: null };
            }),
        }),
      ),
      Layer.provide(
        Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
          Effect.suspend(() =>
            effect.pipe(
              Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                sessionId: AuthSessionId.make("test-session"),
                subject: "test",
                method: "bearer-access-token",
                scopes: new Set(scopes),
              }),
            ),
          ),
        ),
      ),
      Layer.provide(HttpPlatform.layer),
      Layer.provide(Etag.layerWeak),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const read = Effect.promise(async () => {
      const response = await handler(
        new Request("http://localhost/api/pull-requests/diff", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: "project", repository: "acme/app", number: 1 }),
        }),
      );
      return { status: response.status, body: await response.text() };
    });

    const refused = yield* read;
    expect(refused.status).toBe(403);
    expect(refused.body).toContain(AuthOrchestrationReadScope);
    expect(refused.body).not.toContain("secret change");
    expect(reads).toBe(0);

    scopes = [AuthOrchestrationReadScope];
    const allowed = yield* read;
    expect(allowed.status).toBe(200);
    expect(allowed.body).toContain("secret change");
  }),
);
