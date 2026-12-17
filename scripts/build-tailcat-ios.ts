#!/usr/bin/env node
// Builds the CTailcat.xcframework and TailcatKit sources that the iOS app's weave-tailcat module
// links into its ignored Vendor directory. Each tailcat pin builds once per user: the result is
// cached under ~/Library/Caches (or WEAVE_TAILCAT_IOS_CACHE_DIR) and copied from there. Expo's iOS
// prebuild runs this through apps/mobile/plugins/withIosTailcat.cjs.
import * as NodeOS from "node:os";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as HostProcess from "@weave/shared/HostProcess";

import {
  buildTailcatXcframework,
  publishTailcatIosBuild,
  TAILCAT_IOS_BUILD_STAMP,
  TAILCAT_VERSION,
  TailcatBuildError,
} from "./lib/tailcat.ts";

const VENDOR_URL = new URL("../apps/mobile/modules/weave-tailcat/Vendor/tailcat", import.meta.url);

const buildTailcatIos = Effect.fn("buildTailcatIos")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if ((yield* HostProcess.Platform) !== "darwin") {
    return yield* new TailcatBuildError({
      step: "build",
      detail: "the iOS framework builds only on macOS with Xcode's iOS SDK",
    });
  }
  const stampOf = (dir: string) =>
    fs.readFileString(path.join(dir, "VERSION")).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
  // Each result is filled in a sibling and renamed into place, so an interrupted run never leaves
  // a directory that looks complete.
  const stagingFor = Effect.fn("buildTailcatIos.stagingFor")(function* (target: string) {
    const staging = `${target}.partial-${String(process.pid)}`;
    yield* fs.remove(staging, { recursive: true, force: true });
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    return staging;
  });
  const moveIntoPlace = Effect.fn("buildTailcatIos.moveIntoPlace")(function* (
    staging: string,
    target: string,
  ) {
    yield* fs.remove(target, { recursive: true, force: true });
    yield* fs.rename(staging, target);
  });

  const vendor = yield* path.fromFileUrl(VENDOR_URL);
  if ((yield* stampOf(vendor)) === TAILCAT_IOS_BUILD_STAMP) {
    yield* Effect.log(`[tailcat-ios] tailcat ${TAILCAT_VERSION} is already built.`);
    return;
  }
  const cacheRoot = Option.getOrElse(
    yield* Config.String("WEAVE_TAILCAT_IOS_CACHE_DIR").pipe(Config.option),
    () => path.join(NodeOS.homedir(), "Library", "Caches", "weave", "tailcat-ios"),
  );
  const cached = path.join(cacheRoot, TAILCAT_IOS_BUILD_STAMP.replace(/[^A-Za-z0-9.-]+/g, "_"));
  if ((yield* stampOf(cached)) !== TAILCAT_IOS_BUILD_STAMP) {
    yield* Effect.log(
      `[tailcat-ios] Building CTailcat.xcframework from tailcat ${TAILCAT_VERSION}.`,
    );
    const staging = yield* stagingFor(cached);
    const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-tailcat-ios-" });
    yield* buildTailcatXcframework({ outputDir: staging, workDir });
    yield* publishTailcatIosBuild(staging, cached, TAILCAT_IOS_BUILD_STAMP);
  }
  const staging = yield* stagingFor(vendor);
  yield* fs.copy(cached, staging);
  yield* moveIntoPlace(staging, vendor);
  yield* Effect.log(
    `[tailcat-ios] Copied tailcat ${TAILCAT_VERSION} into the weave-tailcat module.`,
  );
}, Effect.scoped);

buildTailcatIos().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
