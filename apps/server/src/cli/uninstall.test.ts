import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import * as HostProcess from "@weave/shared/HostProcess";
import * as NetService from "@weave/shared/Net";
import { afterEach, vi } from "vite-plus/test";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import { posixLauncherScript } from "../cloud/pinnedRuntime.ts";
import {
  findOwnedLaunchers,
  findOwnedRuntimes,
  findRecordedLaunchers,
  spawnWindowsRemoval,
  uninstallCommand,
} from "./uninstall.ts";

afterEach(() => vi.restoreAllMocks());

it.layer(Layer.mergeAll(NodeServices.layer, NetService.layer))("weave uninstall command", (it) => {
  it.effect("names another home's service it leaves installed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-uninstall-cli-test-" });
      const uninstalls: Array<true> = [];
      vi.spyOn(BootService, "layer").mockReturnValue(
        Layer.succeed(
          BootService.BootService,
          BootService.BootService.of({
            status: Effect.succeed({
              supported: true,
              installed: true,
              current: true,
              installedBaseDir: "/home/me/.weave",
              unitPath: "/home/me/.config/systemd/user/weave.service",
              logPath: "/home/me/.weave/userdata/logs/boot-service.log",
            }),
            withStopped: (operation) => operation,
            restart: Effect.die("unexpected restart"),
            install: () => Effect.die("unexpected install"),
            uninstall: Effect.sync(() => {
              uninstalls.push(true);
              return true;
            }),
          }),
        ),
      );

      const output = yield* Command.runWith(uninstallCommand, { version: packageJson.version })([
        "--base-dir",
        baseDir,
        "--yes",
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      assert.deepStrictEqual(uninstalls, []);
      assert.include(output, "--base-dir '/home/me/.weave'");
    }),
  );
});

it.layer(NodeServices.layer)("weave uninstall launcher", (it) => {
  it.effect("claims only a launcher that points into this home's runtime tree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // macOS spells the temp folder /var but resolves it to /private/var.
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "weave-uninstall-" })
        .pipe(Effect.flatMap(fs.realPath));
      const versionsDir = path.join(root, "runtime/weavewing-versions");
      const owned = yield* findOwnedRuntimes(root);
      const exe = path.join(versionsDir, "1.0.0/weave");
      const otherExe = path.join(root, "other/runtime/weavewing-versions/1.0.0/weave");
      const copy = path.join(root, "copy/t3");
      for (const file of [exe, otherExe, copy]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "");
      }
      const ours = path.join(root, "bin/t3");
      const theirs = path.join(root, "other/bin/t3");
      yield* fs.makeDirectory(path.dirname(ours), { recursive: true });
      yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
      yield* fs.symlink(exe, ours);
      yield* fs.symlink(otherExe, theirs);

      assert.deepStrictEqual(yield* findOwnedLaunchers({ launchedAs: ours, owned }), [ours]);
      assert.deepStrictEqual(yield* findOwnedLaunchers({ launchedAs: theirs, owned }), []);
      assert.deepStrictEqual(yield* findOwnedLaunchers({ launchedAs: copy, owned }), []);
      assert.deepStrictEqual(yield* findOwnedLaunchers({ launchedAs: undefined, owned }), []);
      // A script launcher execs by absolute path, so argv0 names the executable.
      const scriptDir = path.join(root, "script-bin");
      const script = path.join(scriptDir, "t3");
      yield* fs.makeDirectory(scriptDir);
      yield* fs.writeFileString(script, posixLauncherScript(exe), { mode: 0o755 });
      assert.deepStrictEqual(
        yield* findOwnedLaunchers({ launchedAs: exe, owned }).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: scriptDir }),
        ),
        [script],
      );
      const editedScript = path.join(scriptDir, "weave-edited");
      yield* fs.writeFileString(editedScript, `${posixLauncherScript(exe)}# mine\n`);

      // On Windows, only the shim exactly as written is ours; a user's wrapper stays.
      const shimDir = path.join(root, "win-bin");
      const shim = path.join(shimDir, "t3.cmd");
      yield* fs.makeDirectory(shimDir);
      const windowsOwner = (contents: string) =>
        fs
          .writeFileString(shim, contents)
          .pipe(
            Effect.andThen(findOwnedLaunchers({ launchedAs: exe, owned })),
            Effect.provideService(HostProcess.Platform, "win32"),
            Effect.provideService(HostProcess.Environment, { PATH: shimDir }),
          );
      assert.deepStrictEqual(yield* windowsOwner(`@echo off\r\n"${exe}" %*`), [shim]);
      assert.deepStrictEqual(yield* windowsOwner(`@echo off\r\nset FOO=1\r\n"${exe}" %*`), []);

      // npx can run another version than the installed one, so uninstall also reads the
      // recorded launchers: through a symlinked home, and dangling after a prune.
      const throughAlias = path.join(root, "bin/weave-alias");
      const pruned = path.join(root, "bin/weave-pruned");
      yield* fs.symlink(root, path.join(root, "alias"));
      yield* fs.symlink(
        path.join(root, "alias/runtime/weavewing-versions/1.0.0/weave"),
        throughAlias,
      );
      yield* fs.symlink(path.join(versionsDir, "0.9.0/weave"), pruned);
      // Another program inside a version is not a launcher.
      const sibling = path.join(root, "bin/weave-sibling");
      yield* fs.symlink(path.join(versionsDir, "1.0.0/node"), sibling);
      yield* fs.writeFileString(
        path.join(root, "runtime/launchers"),
        [
          ours,
          theirs,
          copy,
          throughAlias,
          pruned,
          sibling,
          script,
          editedScript,
          path.join(root, "missing"),
        ].join("\n") + "\n",
      );
      for (const home of [root, path.join(root, "alias")]) {
        assert.deepStrictEqual(yield* findRecordedLaunchers(yield* findOwnedRuntimes(home)), [
          ours,
          throughAlias,
          pruned,
          script,
        ]);
      }

      // On Windows only an unedited t3.cmd is ours; a hand-edited wrapper belongs to the user.
      const cmd = path.join(root, "bin/t3.cmd");
      const edited = path.join(root, "bin/edited.cmd");
      yield* fs.writeFileString(cmd, `@echo off\r\n"${exe}" %*`);
      yield* fs.writeFileString(edited, `@echo off\r\nset "WEAVE_HOME=D:\\other"\r\n"${exe}" %*`);
      yield* fs.writeFileString(path.join(root, "runtime/launchers"), `${cmd}\r\n${edited}\r\n`);
      assert.deepStrictEqual(
        yield* findRecordedLaunchers(owned).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
        ),
        [cmd],
      );
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NetService.layer))(
  "weave uninstall in a home shared with upstream",
  (it) => {
    it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
      "removes the private store and its own legacy runtimes, never upstream's or a t3 into them",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs
            .makeTempDirectoryScoped({ prefix: "weave-uninstall-" })
            .pipe(Effect.flatMap(fs.realPath));
          const runtime = (store: string, version: string, record?: string) =>
            Effect.gen(function* () {
              const dir = path.join(root, "runtime", store, version);
              // The legacy store's runtimes were unpacked before the Weave rename, so they run `t3`.
              const entry = path.join(dir, store === "versions" ? "t3" : "weave");
              yield* fs.makeDirectory(dir, { recursive: true });
              yield* fs.writeFileString(entry, "", { mode: 0o755 });
              yield* fs.writeFileString(path.join(dir, ".install-complete"), `${version}\n`);
              if (record !== undefined) {
                yield* fs.writeFileString(path.join(dir, ".install-source"), `${record}\n`);
              }
              return entry;
            });
          const current = yield* runtime("weavewing-versions", "2.0.0");
          const ownLegacy = yield* runtime(
            "versions",
            "1.5.0",
            "koreyGambill/weavewing weavewing-v1.5.0",
          );
          const upstream = yield* runtime("versions", "1.2.3", "pingdotgg/t3code v1.2.3");
          const bin = path.join(root, "bin");
          yield* fs.makeDirectory(bin);
          yield* fs.writeFileString(path.join(bin, "weavewing"), posixLauncherScript(current), {
            mode: 0o755,
          });
          yield* fs.symlink(ownLegacy, path.join(bin, "t3-old"));
          // Upstream's own `t3`, recorded in the shared launchers file.
          yield* fs.symlink(upstream, path.join(bin, "t3"));
          yield* fs.writeFileString(
            path.join(root, "runtime/launchers"),
            ["weavewing", "t3-old", "t3"].map((name) => path.join(bin, name)).join("\n") + "\n",
          );
          vi.spyOn(BootService, "layer").mockReturnValue(
            Layer.succeed(
              BootService.BootService,
              BootService.BootService.of({
                status: Effect.succeed({
                  supported: true,
                  installed: false,
                  current: true,
                  unitPath: path.join(root, "unit"),
                  logPath: path.join(root, "log"),
                }),
                withStopped: (operation) => operation,
                restart: Effect.die("unexpected restart"),
                install: () => Effect.die("unexpected install"),
                uninstall: Effect.die("unexpected uninstall"),
              }),
            ),
          );

          const output = yield* Command.runWith(uninstallCommand, { version: packageJson.version })(
            ["--base-dir", root, "--yes"],
          ).pipe(
            Effect.andThen(TestConsole.logLines),
            Effect.map((lines) => lines.join("\n")),
            Effect.provideService(HostProcess.Environment, { PATH: "" }),
            Effect.provideService(HostProcess.IsExecutable, false),
            Effect.provide(
              Layer.mergeAll(
                ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
                Layer.fresh(TestConsole.layer),
              ),
            ),
          );

          assert.isFalse(yield* fs.exists(path.join(root, "runtime/weavewing-versions")));
          assert.isFalse(yield* fs.exists(path.dirname(ownLegacy)));
          assert.isFalse(yield* fs.exists(path.join(bin, "weavewing")));
          assert.isFalse(yield* fs.exists(path.join(bin, "t3-old")));
          assert.equal(yield* fs.readLink(path.join(bin, "t3")), upstream);
          assert.isTrue(yield* fs.exists(upstream));
          assert.include(output, `but not ${path.dirname(upstream)}`);
        }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
    );
  },
);

it.live.runIf(HostProcess.Platform.defaultValue() === "win32")(
  "weave uninstall has cmd.exe remove the runtime directory, preserving spaces and literal environment-variable syntax",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "weave-uninstall-" });
      const runtimeDir = path.join(root, "weave home %COMSPEC% !COMSPEC! & data", "runtime");
      yield* fs.makeDirectory(path.join(runtimeDir, "versions", "1.0.0"), { recursive: true });
      yield* fs.writeFileString(path.join(runtimeDir, "versions", "1.0.0", "weave.exe"), "");

      const child = spawnWindowsRemoval(
        yield* Config.String("ComSpec").pipe(Config.withDefault("cmd.exe")),
        runtimeDir,
      );
      yield* Effect.callback<void, Error>((resume) => {
        child.once("error", (error) => resume(Effect.fail(error)));
        child.once("exit", (code) =>
          resume(code === 0 ? Effect.void : Effect.die(`cmd.exe exited with ${code}`)),
        );
      });

      assert.isFalse(yield* fs.exists(runtimeDir));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
