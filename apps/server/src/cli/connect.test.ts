// @effect-diagnostics nodeBuiltinImport:off - CLI integration uses a temporary Weave home.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@weave/shared/Net";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import { cli } from "../binCli.ts";
import { readSavedTailcatSetting } from "../tailcat/Tailcat.ts";

const runCli = (args: ReadonlyArray<string>) =>
  Command.runWith(cli, { version: "0.0.0" })(args).pipe(
    Effect.andThen(TestConsole.logLines),
    Effect.map((lines) => lines.filter((line) => typeof line === "string").join("\n")),
    Effect.provide(TestConsole.layer),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "weavewing connect",
  (it) => {
    it.effect("saves tailcat on and off for a home whose server is not running", () =>
      Effect.gen(function* () {
        const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-connect-test-"));
        const settingsPath = NodePath.join(baseDir, "userdata", "settings.json");

        const on = yield* runCli(["connect", "--base-dir", baseDir]);
        assert.include(on, "Tailcat is on. It starts with this machine's server");
        assert.isTrue(yield* readSavedTailcatSetting(settingsPath));

        const off = yield* runCli(["connect", "--off", "--base-dir", baseDir]);
        assert.include(off, "Tailcat is off.");
        assert.isFalse(yield* readSavedTailcatSetting(settingsPath));
      }),
    );

    it.effect("asks for a new key, and claims no new address, while the server is stopped", () =>
      Effect.gen(function* () {
        const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-connect-test-"));
        const settingsPath = NodePath.join(baseDir, "userdata", "settings.json");

        const rotated = yield* runCli(["connect", "--rotate", "--base-dir", baseDir]);
        assert.include(rotated, "Its next start makes a new address");
        assert.notInclude(rotated, "Made a new tailcat address");
        const saved = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8"));
        assert.deepInclude(saved, { tailcatEnabled: true, tailcatKeyGeneration: 1 });

        const refused = yield* runCli(["connect", "--off", "--rotate", "--base-dir", baseDir]).pipe(
          Effect.flip,
        );
        assert.include(String(refused), "--off or --rotate");
      }),
    );
  },
);
