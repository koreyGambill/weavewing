// @effect-diagnostics nodeBuiltinImport:off - drives real processes, a FIFO and a renderer stand-in.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopTailcatForwards from "./DesktopTailcatForwards.ts";

describe("parseForwardListener", () => {
  it.each([
    ["# forwarding 127.0.0.1:54535 -> remote localhost:80", Option.some("http://127.0.0.1:54535/")],
    ["# forwarding 0.0.0.0:54535 -> remote localhost:80", Option.none()],
    ["# Selected bootstrap relay region 302", Option.none()],
  ])("reads %j", (line, expected) => {
    expect(DesktopTailcatForwards.parseForwardListener(line)).toStrictEqual(expected);
  });
});

const FAKE_TAILCAT = `#!/bin/sh
echo "$$ $*" >> "$(dirname "$0")/forwards.log"
echo "# forwarding 127.0.0.1:5555 -> remote localhost:80" >&2
exec sleep 1000
`;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const makeRenderer = (id: number) =>
  Object.assign(new NodeEvents.EventEmitter(), { id, isDestroyed: () => false });

const windowShowing = (webContents: ReturnType<typeof makeRenderer>) =>
  Layer.mock(ElectronWindow.ElectronWindow, {
    currentMainOrFirst: Effect.succeedSome({ webContents } as never),
  });

const currentDocumentOf = (renderer: { readonly id: number }) => ({
  id: renderer.id,
  isCurrentDocument: () => true,
});

describe("DesktopTailcatForwards", () => {
  it.live("runs a forward until it is closed, and closes the rest with the app", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "tailcat-forward-test-" });
      const binary = path.join(dir, "tailcat");
      yield* fs.writeFileString(binary, FAKE_TAILCAT);
      yield* fs.chmod(binary, 0o755);
      const appScope = yield* Scope.make();
      const renderer = makeRenderer(1);
      const forwards = yield* DesktopTailcatForwards.make(binary).pipe(
        Scope.provide(appScope),
        Effect.provide(windowShowing(renderer)),
      );

      const first = yield* forwards.open("tcFirst", currentDocumentOf(renderer));
      const second = yield* forwards.open("tcSecond", currentDocumentOf(renderer));
      expect(first).toMatchObject({ type: "opened", httpBaseUrl: "http://127.0.0.1:5555/" });
      const pids = (yield* fs.readFileString(path.join(dir, "forwards.log")))
        .trim()
        .split("\n")
        .map((line) => {
          const [pid, ...args] = line.split(" ");
          // The address follows `--`, so tailcat can never read it as a flag.
          expect([args[0], args[1], args[3]]).toEqual(["forward", "--", "0:80"]);
          return Number(pid);
        });
      expect(pids.map(isAlive)).toEqual([true, true]);

      if (first.type === "opened") yield* forwards.close(first.id);
      expect(pids.map(isAlive)).toEqual([false, true]);

      yield* Scope.close(appScope, Exit.void);
      expect(pids.map(isAlive)).toEqual([false, false]);
      expect(second.type).toBe("opened");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reports a missing tailcat as not installed", () =>
    Effect.gen(function* () {
      const renderer = makeRenderer(1);
      const forwards = yield* DesktopTailcatForwards.make("/nonexistent/tailcat").pipe(
        Effect.provide(windowShowing(renderer)),
      );
      expect(yield* forwards.open("tcAddress", currentDocumentOf(renderer))).toEqual({
        type: "failed",
        reason: "not-installed",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("closes a forward whose window reloads while tailcat is still starting", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "tailcat-forward-reload-" });
      const started = path.join(dir, "started");
      const stopped = path.join(dir, "stopped");
      NodeChildProcess.execFileSync("mkfifo", [started]);
      // Reports that it runs, never announces its listener, and records the signal that stops it.
      const binary = path.join(dir, "tailcat");
      yield* fs.writeFileString(
        binary,
        [
          "#!/bin/sh",
          `trap 'kill $!; echo stopped > "${stopped}"; exit 0' TERM`,
          `echo $$ > "${started}"`,
          "sleep 1000 &",
          "wait",
          "",
        ].join("\n"),
      );
      yield* fs.chmod(binary, 0o755);
      const webContents = makeRenderer(7);
      const forwards = yield* DesktopTailcatForwards.make(binary).pipe(
        Effect.provide(windowShowing(webContents)),
      );

      const opening = yield* forwards
        .open("tcAddress", currentDocumentOf(webContents))
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => NodeFSP.readFile(started, "utf8"));
      webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });

      expect(yield* Fiber.join(opening)).toEqual({ type: "failed", reason: "failed" });
      // Closing a forward waits for tailcat to exit, so its trap has run by now.
      expect((yield* fs.readFileString(stopped)).trim()).toBe("stopped");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "closes a forward the old document opens after navigation starts, once the new one commits",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "tailcat-forward-commit-" });
        const stopped = path.join(dir, "stopped");
        NodeChildProcess.execFileSync("mkfifo", [stopped]);
        // Reports the signal that stops it before it reaps its child, whose exit could interrupt the write.
        const binary = path.join(dir, "tailcat");
        yield* fs.writeFileString(
          binary,
          [
            "#!/bin/sh",
            `trap 'echo stopped > "${stopped}"; kill $!; exit 0' TERM`,
            'echo "# forwarding 127.0.0.1:5555 -> remote localhost:80" >&2',
            "sleep 1000 &",
            "wait",
            "",
          ].join("\n"),
        );
        yield* fs.chmod(binary, 0o755);
        const webContents = makeRenderer(7);
        const forwards = yield* DesktopTailcatForwards.make(binary).pipe(
          Effect.provide(windowShowing(webContents)),
        );

          webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
        const late = yield* forwards.open("tcAddress", currentDocumentOf(webContents));
        expect(late.type).toBe("opened");
        const stopSignal = yield* Effect.promise(() => NodeFSP.readFile(stopped, "utf8")).pipe(
          Effect.forkScoped,
        );
        webContents.emit("did-navigate");

        expect((yield* Fiber.join(stopSignal)).trim()).toBe("stopped");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("refuses a forward for a document that has already gone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "tailcat-forward-gone-" });
      const binary = path.join(dir, "tailcat");
      yield* fs.writeFileString(binary, FAKE_TAILCAT);
      yield* fs.chmod(binary, 0o755);
      const webContents = makeRenderer(7);
      const forwards = yield* DesktopTailcatForwards.make(binary).pipe(
        Effect.provide(windowShowing(webContents)),
      );

      const result = yield* forwards.open("tcAddress", {
        id: webContents.id,
        isCurrentDocument: () => false,
      });

      expect(result).toEqual({ type: "failed", reason: "failed" });
      expect(yield* fs.exists(path.join(dir, "forwards.log"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
