import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { resolveAutoBootstrapWelcomeTargets } from "../serverRuntimeStartup.ts";
import { backgroundCaller } from "./callerHome.ts";
import { makeLayer, seed } from "./twoProfiles.testkit.ts";

it.live("a server opens the folder it was started in, also with a second profile", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-start-folder-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const config = yield* ServerConfig.ServerConfig;
      // Nobody has asked for anything yet when a server starts.
      const start = resolveAutoBootstrapWelcomeTargets.pipe(
        backgroundCaller,
        Effect.provideService(ServerConfig.ServerConfig, {
          ...config,
          cwd: `${root}/started-here`,
          autoBootstrapProjectFromCwd: true,
        }),
      );
      const first = yield* start;
      assert.include(first, { bootstrapProjectCreated: true, bootstrapThreadCreated: true });
      // The next start finds both.
      assert.deepEqual(yield* start, {
        ...first,
        bootstrapProjectCreated: false,
        bootstrapThreadCreated: false,
      });
      const [thread] = yield* (yield* SqlClient.SqlClient)<{ readonly home: string | null }>`
        SELECT json_extract(payload_json, '$.homeProfileId') AS home
        FROM orchestration_v2_projection_threads WHERE thread_id = ${first.bootstrapThreadId!}`;
      assert.isNull(thread!.home);
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
