import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";

import {
  buildTailcat,
  classifyLicenseText,
  publishTailcatIosBuild,
  TailcatBuildError,
  tailcatCustomNotices,
  verifyTailcatCustomNotices,
} from "./tailcat.ts";

it.effect("runs go against the official checksum database whatever the caller's environment", () =>
  Effect.gen(function* () {
    const seen: Array<Record<string, unknown>> = [];
    yield* buildTailcat({
      target: { goos: "linux", goarch: "amd64" },
      outputPath: "/unused/tailcat",
      workDir: "/unused",
    }).pipe(
      Effect.flip,
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          if (command._tag === "StandardCommand") seen.push({ ...command.options.env });
          return Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
            }),
          );
        }),
      ),
    );
    expect(seen[0]).toMatchObject({
      GOSUMDB: "sum.golang.org",
      GOPROXY: "https://proxy.golang.org,direct",
      GONOSUMDB: "",
      GOINSECURE: "",
      GOPRIVATE: "",
      GOENV: "off",
      GOTOOLCHAIN: "go1.27.4",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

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

describe("tailcat notices", () => {
  it.each([
    ["Apache License\n Version 2.0, January 2004", "Apache-2.0"],
    ["Permission is hereby granted, free of charge, to any person", "MIT"],
    [
      "Redistribution and use in source and binary forms ... Neither the name of Google Inc.",
      "BSD-3-Clause",
    ],
    ["Redistribution and use in source and binary forms, with or without", "BSD-2-Clause"],
    ["Permission to use, copy, modify, and/or distribute this software", "ISC"],
    ["Mozilla Public License Version 2.0", undefined],
  ])("classifies %j as %s", (text, expected) => {
    expect(classifyLicenseText(text)).toBe(expected);
  });

  const linked = [
    {
      name: "golang.org/x/net",
      version: "v0.62.0",
      license: "BSD-3-Clause",
      copyrights: ["Copyright 2009 The Go Authors."],
      text: "",
    },
  ];

  it.effect("accepts committed notices that match what tailcat links", () =>
    verifyTailcatCustomNotices(tailcatCustomNotices(linked), linked),
  );

  it.effect("fails the build when a linked component has no notice, or a notice is stale", () =>
    Effect.gen(function* () {
      const stale = { ...tailcatCustomNotices(linked)[0]!, version: "v0.61.0" };
      const error = yield* verifyTailcatCustomNotices(
        [stale, { name: "Weavewing", bundles: ["desktop"] }],
        linked,
      ).pipe(Effect.flip);
      assert.equal(error.step, "notices");
      assert.include(error.detail, "missing golang.org/x/net@v0.62.0 BSD-3-Clause");
      assert.include(error.detail, "stale golang.org/x/net@v0.61.0 BSD-3-Clause");
      assert.include(error.message, "vp run licenses:sync-tailcat");
    }),
  );
});

describe("publishTailcatIosBuild", () => {
  const writeBuild = Effect.fn("writeBuild")(function* (
    dir: string,
    marker: string,
    stamp = "stamp",
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "marker"), marker);
    yield* fs.writeFileString(path.join(dir, "VERSION"), `${stamp}\n`);
  });

  it.effect("moves a build into a free cache entry", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const staging = path.join(root, "entry.partial-1");
      const entry = path.join(root, "cache", "entry");
      yield* writeBuild(staging, "mine");
      yield* publishTailcatIosBuild(staging, entry, "stamp");
      expect(yield* fs.readFileString(path.join(entry, "marker"))).toBe("mine");
      expect(yield* fs.exists(staging)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("fails without touching an entry stamped for another build", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const entry = path.join(root, "entry");
      const staging = path.join(root, "entry.partial-3");
      yield* writeBuild(entry, "stale", "other-stamp");
      yield* writeBuild(staging, "fresh");
      const error = yield* publishTailcatIosBuild(staging, entry, "stamp").pipe(Effect.flip);
      assert.include(error.message, `Delete ${entry}`);
      expect(yield* fs.readFileString(path.join(entry, "marker"))).toBe("stale");
      expect(yield* fs.exists(staging)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the entry a concurrent build published first", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const entry = path.join(root, "entry");
      const staging = path.join(root, "entry.partial-2");
      yield* writeBuild(entry, "first");
      yield* writeBuild(staging, "second");
      yield* publishTailcatIosBuild(staging, entry, "stamp");
      expect(yield* fs.readFileString(path.join(entry, "marker"))).toBe("first");
      expect(yield* fs.exists(staging)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
