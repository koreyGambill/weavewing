import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";

import { buildTailcat, TailcatBuildError } from "./tailcat.ts";

it.effect("fails the build with an install hint when Go is missing", () =>
  Effect.gen(function* () {
    const error = yield* buildTailcat({
      target: { goos: "linux", goarch: "amd64" },
      outputPath: "/unused/tailcat",
      workDir: "/unused",
    }).pipe(Effect.flip);
    assert.instanceOf(error, TailcatBuildError);
    assert.equal(error.step, "go-missing");
    assert.include(error.message, "https://go.dev/dl/");
    assert.include(error.message, "never ships without tailcat");
  }).pipe(
    // The stub spawner, merged last, replaces the real one.
    Effect.provide(
      Layer.merge(
        NodeServices.layer,
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "ChildProcess",
                method: "spawn",
              }),
            ),
          ),
        ),
      ),
    ),
  ),
);
