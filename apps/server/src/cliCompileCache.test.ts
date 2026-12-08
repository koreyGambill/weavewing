// @effect-diagnostics nodeBuiltinImport:off -- Resolves the real CLI entrypoint for subprocess tests.
import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

it.live.each(["linux", "win32"])("keeps SEA compile caches inside each %s runtime", (platform) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "weave-sea-cache-test-" });
    for (const runtimeId of ["old", "new"]) {
      const runtimeRoot = NodePath.join(root, runtimeId);
      yield* fs.makeDirectory(runtimeRoot);
      const script = `
        import { getCompileCacheDir, registerHooks } from 'node:module';
        registerHooks({ resolve(specifier, context, nextResolve) {
          if (specifier === 'node:sea') return { url: 'data:text/javascript,export const isSea = () => true', shortCircuit: true };
          return nextResolve(specifier, context);
        } });
        Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(NodePath.join(runtimeRoot, platform === "win32" ? "weave.exe" : "weave"))} });
        Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
        const { enableCliCompileCache } = await import(${JSON.stringify(new URL("./cliCompileCache.ts", import.meta.url).href)});
        enableCliCompileCache();
        console.log(getCompileCacheDir());
      `;
      const child = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          ["--experimental-strip-types", "--input-type=module", "-e", script],
          {
            env: {
              XDG_CACHE_HOME: NodePath.join(root, "shared"),
              NODE_COMPILE_CACHE: undefined,
              NODE_DISABLE_COMPILE_CACHE: undefined,
              APPIMAGE: "",
            },
          },
        ),
      );
      const result = yield* Effect.all(
        {
          stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          exitCode: child.exitCode.pipe(Effect.map(Number)),
        },
        { concurrency: "unbounded" },
      );
      expect(result.stderr).not.toContain("Error");
      expect(result.exitCode).toBe(0);
      expect(
        result.stdout
          .trim()
          .replaceAll("\\", "/")
          .startsWith(`${NodePath.join(runtimeRoot, "compile-cache").replaceAll("\\", "/")}/`),
      ).toBe(true);
    }
    expect(yield* fs.exists(NodePath.join(root, "shared"))).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("loads the CLI with its cache settings only when the command needs it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "weave-cli-cache-test-" });
    const report = `
      import { getCompileCacheDir, registerHooks } from 'node:module';
      registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === './binMain.ts') console.error('LOADED_CLI_MAIN CACHE=' + (getCompileCacheDir() ?? 'disabled'));
        if (specifier === './binCli.ts') console.error('CACHE=' + (getCompileCacheDir() ?? 'disabled'));
        return nextResolve(specifier, context);
      } });
    `;
    const run = Effect.fn("cliCompileCache.test.run")(function* (
      env: Record<string, string>,
      args: ReadonlyArray<string> = ["--help"],
    ) {
      const child = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            "--experimental-strip-types",
            "--import",
            `data:text/javascript,${encodeURIComponent(report)}`,
            NodeURL.fileURLToPath(new URL("./bin.ts", import.meta.url)),
            ...args,
          ],
          {
            env: {
              XDG_CACHE_HOME: `${root}/cache`,
              WEAVE_HOME: `${root}/home`,
              NODE_COMPILE_CACHE: undefined,
              NODE_DISABLE_COMPILE_CACHE: undefined,
              APPIMAGE: "",
              ...env,
            },
          },
        ),
      );
      return yield* Effect.all(
        {
          stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          exitCode: child.exitCode.pipe(Effect.map(Number)),
        },
        { concurrency: "unbounded" },
      );
    }, Effect.scoped);
    const normal = yield* run({});
    expect(normal.exitCode).toBe(0);
    expect(normal.stderr.replaceAll("\\", "/")).toContain(
      `LOADED_CLI_MAIN CACHE=${root}/cache/weave/compile-cache`.replaceAll("\\", "/"),
    );
    expect(normal.stderr.replaceAll("\\", "/")).toContain(
      `CACHE=${root}/cache/weave/compile-cache`.replaceAll("\\", "/"),
    );
    const launcher = yield* run({ WEAVE_HOME: "" }, ["__service-launcher"]);
    expect(launcher.exitCode).toBe(1);
    expect(launcher.stderr).toContain("[service-launcher] WEAVE_HOME is required");
    expect(launcher.stderr).not.toMatch(/LOADED_CLI_MAIN|CACHE=/);
    const launcherHelp = yield* run({ WEAVE_HOME: "" }, ["__service-launcher", "--help"]);
    expect(launcherHelp.exitCode).toBe(0);
    expect(launcherHelp.stderr).toContain("LOADED_CLI_MAIN");
    expect(launcherHelp.stdout).toContain("weavewing __service-launcher [flags]");
    const launcherFlags = yield* run({ WEAVE_HOME: "" }, [
      "__service-launcher",
      "--log-level",
      "debug",
    ]);
    expect(launcherFlags.exitCode).toBe(1);
    expect(launcherFlags.stderr).toContain("LOADED_CLI_MAIN");
    expect(launcherFlags.stderr).toContain("[service-launcher] WEAVE_HOME is required");
    const cacheDir = `${root}/cache/weave/compile-cache`;
    yield* fs.makeDirectory(`${cacheDir}/v24.0.0-x64-legacy-1000`, { recursive: true });
    yield* fs.writeFileString(`${cacheDir}/v24.0.0-x64-legacy-1000/0123abcd`, "stale");
    yield* fs.makeDirectory(`${cacheDir}/server`, { recursive: true });
    const appImage = yield* run({ APPIMAGE: `${root}/Weave.AppImage` });
    expect(appImage.exitCode).toBe(0);
    expect(appImage.stderr).toContain("CACHE=disabled");
    expect((yield* fs.readDirectory(cacheDir)).toSorted()).toEqual(["server"]);
    const existing = yield* run({ NODE_COMPILE_CACHE: `${root}/explicit` });
    expect(existing.exitCode).toBe(0);
    expect(existing.stderr.replaceAll("\\", "/")).toContain(
      `${root}/explicit`.replaceAll("\\", "/"),
    );
    const disabled = yield* run({ NODE_DISABLE_COMPILE_CACHE: "1" });
    expect(disabled.exitCode).toBe(0);
    expect(disabled.stderr).toContain("CACHE=disabled");
    yield* fs.writeFileString(`${root}/blocked`, "not a directory");
    const unavailable = yield* run({ XDG_CACHE_HOME: `${root}/blocked` });
    expect(unavailable.exitCode).toBe(0);
    expect(unavailable.stderr).toContain("CACHE=disabled");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
