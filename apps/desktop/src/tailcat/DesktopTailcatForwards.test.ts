import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
      const forwards = yield* DesktopTailcatForwards.make(binary).pipe(
        Scope.provide(appScope),
        Effect.provide(
          Layer.mock(ElectronWindow.ElectronWindow, { currentMainOrFirst: Effect.succeedNone }),
        ),
      );

      const first = yield* forwards.open("tcFirst");
      const second = yield* forwards.open("tcSecond");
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
      const forwards = yield* DesktopTailcatForwards.make("/nonexistent/tailcat").pipe(
        Effect.provide(
          Layer.mock(ElectronWindow.ElectronWindow, { currentMainOrFirst: Effect.succeedNone }),
        ),
      );
      expect(yield* forwards.open("tcAddress")).toEqual({
        type: "failed",
        reason: "not-installed",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
