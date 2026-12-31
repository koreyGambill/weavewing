import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ProjectHttp from "./http.ts";
import * as ProjectCloneTracker from "./ProjectCloneTracker.ts";
import * as ProjectService from "./ProjectService.ts";

class ProjectTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.projects) {}

it.effect("deletes no project together with its threads for an older command line", () =>
  Effect.gen(function* () {
    const deleted: Array<string> = [];
    const routes = HttpApiBuilder.layer(ProjectTestApi).pipe(
      Layer.provide(ProjectHttp.layer),
      Layer.provide(
        Layer.mock(ProjectService.ProjectService)({
          delete: ({ projectId }) =>
            Effect.sync(() => {
              deleted.push(projectId);
              const at = "2026-01-01T00:00:00.000Z";
              return {
                id: projectId,
                title: "App",
                workspaceRoot: "/app",
                defaultModelSelection: null,
                scripts: [],
                createdAt: at,
                updatedAt: at,
                deletedAt: at,
              };
            }),
        }),
      ),
      Layer.provide(
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ discard: () => Effect.void }),
      ),
      Layer.provide(
        Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({ enqueueCommand: (work) => work }),
      ),
      Layer.provide(
        Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
          effect.pipe(
            Effect.provideService(EnvironmentAuthenticatedPrincipal, {
              sessionId: AuthSessionId.make("test-session"),
              subject: "test",
              method: "bearer-access-token",
              scopes: new Set([AuthOrchestrationOperateScope]),
            }),
          ),
        ),
      ),
      Layer.provide(HttpPlatform.layer),
      Layer.provide(Etag.layerWeak),
      Layer.provide(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const remove = (projectId: string, extra: object) =>
      Effect.promise(async () => {
        const body = { type: "project.delete", commandId: `remove-${projectId}`, projectId };
        const response = await handler(
          new Request("http://localhost/api/projects/mutate", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...body, ...extra }),
          }),
        );
        return { status: response.status, body: await response.json() };
      });

    // The older command sends `force` every time, and true only with --force.
    expect((yield* remove("empty", { force: false })).status).toBe(200);
    expect(yield* remove("full", { force: true })).toMatchObject({
      status: 400,
      body: { code: "invalid_request", reason: "invalid_command" },
    });
    expect(deleted).toEqual(["empty"]);
  }),
);
