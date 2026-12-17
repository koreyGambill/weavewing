#!/usr/bin/env node
// Rewrites the "tailcat" custom notices in third-party-licenses.config.json from the components the
// pinned tailcat links. Release builds fail until the committed list matches, so run this after
// changing TAILCAT_VERSION and commit the result.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { LICENSE_CONFIG_URL, readTailcatNotices, tailcatCustomNotices } from "./lib/tailcat.ts";

// Two-space indentation, as the formatter keeps the committed file.
const LicenseConfigJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown), {
  space: 2,
});
const decodeLicenseConfig = Schema.decodeEffect(LicenseConfigJson);
const encodeLicenseConfig = Schema.encodeEffect(LicenseConfigJson);

const syncTailcatNotices = Effect.fn("syncTailcatNotices")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = yield* path.fromFileUrl(LICENSE_CONFIG_URL);
  const config = yield* decodeLicenseConfig(yield* fs.readFileString(configPath));
  const workDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-tailcat-notices-" });
  const notices = yield* readTailcatNotices(workDir);
  const kept = (Array.isArray(config.customNotices) ? config.customNotices : []).filter(
    (entry) =>
      JSON.stringify((entry as { readonly bundles?: unknown }).bundles) !==
      JSON.stringify(["tailcat"]),
  );
  const next = { ...config, customNotices: [...kept, ...tailcatCustomNotices(notices)] };
  yield* fs.writeFileString(configPath, `${yield* encodeLicenseConfig(next)}\n`);
  yield* Effect.log(`[tailcat-notices] Wrote ${String(notices.length)} tailcat notices.`);
}, Effect.scoped);

syncTailcatNotices().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
