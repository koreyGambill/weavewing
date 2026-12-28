// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off globalTimers:off - real processes, killed at chosen moments.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamConsumers from "node:stream/consumers";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { afterEach, describe, expect, it } from "vite-plus/test";

import * as VcsProcess from "../vcs/VcsProcess.ts";

import { gitArguments, onlyReads } from "./gitCommand.ts";
import * as GitStarterModule from "./GitStarter.ts";
import { GIT_STARTER_COMMAND, GitStarter, gitOutcomeUnknown, onInHour } from "./GitStarter.ts";
import * as NonBlockingSpawner from "./NonBlockingSpawner.ts";

const { once } = NodeEvents.default;
type EventEmitter = NodeEvents.EventEmitter;
// oxlint-disable-next-line weave/no-global-process-runtime -- picks the tests this system can run
const linux = process.platform === "linux";
const bin = NodePath.join(import.meta.dirname, "../bin.ts");
const pipes: Array<"pipe" | "ignore"> = ["pipe", "pipe", "pipe"];
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const folder = () => {
  const path = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-starter-"));
  cleanups.push(() => NodeFS.rmSync(path, { recursive: true, force: true }));
  return path;
};

/** A program named git, which the tests can hold at any point. */
const fakeGit = (script: string) => {
  const path = NodePath.join(folder(), "git");
  NodeFS.writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return path;
};

const start = async (options: ConstructorParameters<typeof GitStarter>[0] = {}) => {
  const starter = new GitStarter({
    command: [process.execPath, bin, GIT_STARTER_COMMAND],
    ...options,
  });
  cleanups.push(() => starter.close());
  let gaveUp = false;
  starter.configure("on", () => {
    gaveUp = true;
  });
  const helper = starter.helper!;
  await once(helper, "message");
  return { starter, helper, gaveUp: () => gaveUp };
};

/** Resolves once Git has another helper than `previous` for its parent. */
const replaced = (starter: GitStarter, previous: NodeChildProcess.ChildProcess) =>
  expect
    .poll(async () => {
      const { stdout } = await result(
        starter.spawn(fakeGit("echo $PPID"), ["status"], { stdio: pipes }),
      );
      return starter.helper !== previous && Number(stdout) === starter.helper!.pid;
    })
    .toBe(true);

const result = async (child: ReturnType<GitStarter["spawn"]>) => {
  const [stdout, stderr, [code, signal]] = await Promise.all([
    NodeStreamConsumers.text(child.stdout!),
    NodeStreamConsumers.text(child.stderr!),
    once(child as EventEmitter, "exit"),
  ]);
  return { stdout, stderr, code, signal };
};

const parentOf = (pid: number) =>
  Number(NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[1]);

/** Resolves once `path` exists. */
const appears = (path: string) =>
  new Promise<void>((resolve) => {
    const watcher = NodeFS.watch(NodePath.dirname(path), () => {
      if (NodeFS.existsSync(path)) done();
    });
    const done = () => {
      watcher.close();
      resolve();
    };
    if (NodeFS.existsSync(path)) done();
  });

describe("what the Git starter takes", () => {
  it.each([
    [["git", ["status"]], ["status"]],
    [["/usr/bin/git", ["log"]], ["log"]],
    [
      ["/usr/bin/env", ["-C", "/x", "--", "git", "add", "--", "git"]],
      ["add", "--", "git"],
    ],
    [["/usr/bin/env", ["--", "/opt/git", "gc"]], ["gc"]],
    [["/usr/bin/env", ["-C", "/x", "--", "gh", "--", "git"]], undefined],
    [["/usr/bin/env", ["git", "status"]], undefined],
    [["/bin/sh", ["-c", "git status"]], undefined],
    [["git-lfs", []], undefined],
  ] as const)("%j", ([command, args], expected) => {
    expect(gitArguments({ command, args, options: { stdio: pipes } })).toEqual(expected);
  });

  it("refuses a shell and streams it cannot carry", () => {
    for (const options of [
      { stdio: pipes, shell: true },
      { stdio: "inherit" as const },
      { stdio: [...pipes, "pipe" as const] },
      { stdio: ["pipe" as const, "inherit" as const, "pipe" as const] },
    ]) {
      expect(gitArguments({ command: "git", args: ["status"], options })).toBeUndefined();
    }
  });

  it("runs again only commands that change nothing", () => {
    expect(onlyReads(["-c", "a.b=c", "-C", "/x", "--no-pager", "rev-parse", "HEAD"])).toBe(true);
    for (const args of [["commit"], ["-c", "status"], ["update-ref", "status"], ["fetch"], []]) {
      expect(onlyReads(args), args.join(" ")).toBe(false);
    }
  });

  it("compares equal hours, each hour of the day on every other day", () => {
    const hour = 3_600_000;
    const on = Array.from({ length: 48 }, (_, index) => onInHour(index * hour + 1));
    expect(on.filter(Boolean)).toHaveLength(24);
    for (let index = 0; index < 24; index++) expect(on[index]).toBe(!on[index + 24]);
  });
});

describe.runIf(linux)("GitStarter", () => {
  it("starts Git from the helper with its input, output, folder, environment and exit code", async () => {
    const { starter, helper } = await start();
    const git = fakeGit(
      'cat; echo "$PWD|$GIT_DIR|$#|$3"; echo oops >&2; echo $PPID >&2; exit "${CODE}"',
    );
    const cwd = NodeFS.realpathSync(folder());
    const child = starter.spawn(git, ["a", "b c", "$HOME;`x`"], {
      cwd,
      env: { CODE: "7", GIT_DIR: "/some where", PATH: process.env.PATH },
      stdio: pipes,
    });
    child.stdin!.end("typed\n");
    expect(await result(child)).toEqual({
      stdout: `typed\n${cwd}|/some where|3|$HOME;\`x\`\n`,
      stderr: `oops\n${helper.pid}\n`,
      code: 7,
      signal: null,
    });

    const missing = starter.spawn("/nowhere/git", ["status"], { stdio: pipes });
    const [error] = await once(missing as EventEmitter, "error");
    expect(error).toMatchObject({ code: "ENOENT", syscall: "spawn /nowhere/git" });
  });

  it("leaves everything but Git, and Git while it is off, to the server", async () => {
    const parent = "echo $PPID";
    const git = fakeGit(parent);
    let hour = 0;
    const { starter, helper } = await start({ now: () => hour * 3_600_000 });
    const other = starter.spawn("/bin/sh", ["-c", parent], { stdio: pipes });
    expect((await result(other)).stdout).toBe(`${process.pid}\n`);

    starter.configure("compare", () => {});
    cleanups.push(() => helper.kill("SIGKILL"));
    await replaced(starter, helper);
    const parents = [];
    for (hour of [0, 1, 24, 25]) {
      parents.push((await result(starter.spawn(git, [], { stdio: pipes }))).stdout.trim());
    }
    const second = String(starter.helper!.pid);
    expect(parents).toEqual([second, String(process.pid), String(process.pid), second]);
  });

  it("carries 10 MB unchanged", async () => {
    const { starter } = await start();
    const git = fakeGit('head -c 10000000 /dev/zero | tr "\\0" x');
    const { stdout } = await result(starter.spawn(git, [], { stdio: pipes }));
    expect(stdout.length).toBe(10_000_000);
    expect(/^x+$/.test(stdout)).toBe(true);
  });

  it("lets Git wait while the server stands still, instead of piling up its output", async () => {
    const { starter, helper } = await start();
    const child = starter.spawn(fakeGit("exec cat /dev/zero"), [], {
      stdio: pipes,
      detached: true,
    });
    // Read all the time, so that only the pause below can hold it up.
    await once(child.stdout!, "data");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    const status = NodeFS.readFileSync(`/proc/${helper.pid}/status`, "utf8");
    process.kill(-child.pid!, "SIGKILL");
    expect(Number(/VmHWM:\s+(\d+)/.exec(status)![1]) / 1_024).toBeLessThan(150);
  });

  it("refuses in the helper too what is not Git", async () => {
    const { helper } = await start();
    const options = { stdio: pipes };
    helper.send({ type: "spawn", id: 1, command: "/bin/sh", args: ["-c", "git"], options });
    expect((await once(helper, "message"))[0]).toEqual({
      type: "error",
      id: 1,
      error: { message: "The Git starter starts only Git." },
    });
  });

  it("stops Git by its process group, as the server does", async () => {
    const { starter } = await start();
    const git = fakeGit("sleep 600 & echo $!; wait");
    const child = starter.spawn(git, [], { stdio: pipes, detached: true });
    const [pid] = await once(child.stdout!, "data");
    process.kill(-child.pid!, "SIGTERM");
    const [code, signal] = await once(child as EventEmitter, "exit");
    expect([code, signal]).toEqual([null, "SIGTERM"]);
    expect(() => parentOf(Number(String(pid)))).toThrow();
  });

  it("lets a writing command finish when the helper dies, and says its outcome is unknown", async () => {
    const { starter, helper } = await start();
    const folderPath = folder();
    const [runs, go] = [NodePath.join(folderPath, "runs"), NodePath.join(folderPath, "go")];
    const git = fakeGit(
      `echo run >> ${runs}; until [ -e ${go} ]; do sleep 0.02; done; echo written >> ${runs}`,
    );
    const child = starter.spawn(git, ["commit"], { stdio: pipes, detached: true });
    await once(child as EventEmitter, "spawn");
    await appears(runs);
    let ended = false;
    const exit = once(child as EventEmitter, "exit").then((values) => {
      ended = true;
      return values;
    });
    helper.kill("SIGKILL");
    await replaced(starter, helper);
    // Git still runs, so nothing may be told to stop it or to look at its result.
    expect(ended).toBe(false);
    expect(child.exitCode ?? child.signalCode).toBeNull();
    NodeFS.writeFileSync(go, "");
    const [code, signal] = await exit;
    expect(code).toBeNull();
    expect(gitOutcomeUnknown(new Error("outer", { cause: new Error(signal) }))).toMatch(
      /unknown whether this command ran/,
    );
    expect(gitOutcomeUnknown(new Error("SIGKILL"))).toBeUndefined();
    expect(NodeFS.readFileSync(runs, "utf8")).toBe("run\nwritten\n");
  });

  it("runs a reading command again when the helper dies, but not once it gave output", async () => {
    const { starter, helper } = await start();
    const path = folder();
    const git = fakeGit(
      `if [ -e ${path}/second ]; then echo "again $PPID"; exit 3; fi; touch ${path}/first; exec sleep 600`,
    );
    const child = starter.spawn(git, ["-c", "a=b", "rev-parse", "HEAD"], { stdio: pipes });
    const orphan = once(child as EventEmitter, "spawn").then(() => child.pid!);
    cleanups.push(() => void orphan.then((pid) => process.kill(pid, "SIGKILL")));
    child.stdin!.end();
    await appears(`${path}/first`);
    await orphan;
    const partial = starter.spawn(fakeGit("echo part; exec sleep 0.2"), ["status"], {
      stdio: pipes,
    });
    await once(partial.stdout!, "readable");
    NodeFS.writeFileSync(`${path}/second`, "");
    helper.kill("SIGKILL");
    expect(await result(child)).toMatchObject({ stdout: `again ${process.pid}\n`, code: 3 });
    const lost = await result(partial);
    expect(lost).toMatchObject({ stdout: "part\n", code: null });
    expect(gitOutcomeUnknown(new Error(lost.signal))).toBeDefined();
  });

  it("gives up a helper that does not answer, and after three starts Git itself for good", async () => {
    const path = folder();
    const deaf = NodePath.join(path, "deaf.cjs");
    NodeFS.writeFileSync(deaf, 'process.send({ type: "ready" }); process.on("message", () => {});');
    const { starter, gaveUp } = await start({ command: [process.execPath, deaf], answerMs: 20 });
    const git = fakeGit(`echo run >> ${path}/runs; echo $PPID`);
    for (let failure = 1; failure <= 3; failure++) {
      expect(gaveUp()).toBe(false);
      const lost = await result(starter.spawn(git, ["commit"], { stdio: pipes }));
      expect(gitOutcomeUnknown(new Error(lost.signal))).toBeDefined();
      if (failure < 3) await once(starter.helper!, "message");
    }
    expect(gaveUp()).toBe(true);
    expect(starter.state).toBeUndefined();
    expect(NodeFS.existsSync(`${path}/runs`)).toBe(false);
    const own = await result(starter.spawn(git, ["commit"], { stdio: pipes }));
    expect(own.stdout).toBe(`${process.pid}\n`);
  });

  it("ends with a killed server, while Git finishes what it writes", async () => {
    const path = folder();
    const git = fakeGit(
      `echo $PPID > ${path}/helper; until [ -e ${path}/go ]; do sleep 0.02; done; echo $$ > ${path}/written`,
    );
    const server = NodeChildProcess.spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { GitStarter } from ${JSON.stringify(NodePath.join(import.meta.dirname, "GitStarter.ts"))};
         const starter = new GitStarter({ command: ${JSON.stringify([process.execPath, bin, GIT_STARTER_COMMAND])} });
         starter.configure("on", () => {});
         process.stdin.resume();
         starter.helper.once("message", () => {
           starter.helper.kill("SIGTERM");
           starter.helper.kill("SIGINT");
           starter.spawn(${JSON.stringify(git)}, ["commit"], { stdio: ["pipe", "pipe", "pipe"], detached: true });
         });`,
      ],
      { stdio: ["pipe", "ignore", "inherit"] },
    );
    cleanups.push(() => server.kill("SIGKILL"));
    await appears(`${path}/helper`);
    await expect.poll(() => NodeFS.readFileSync(`${path}/helper`, "utf8")).toMatch(/\d\n/);
    const helper = Number(NodeFS.readFileSync(`${path}/helper`, "utf8"));
    // Neither signal ended it: a service stop reaches the whole group.
    expect(parentOf(helper)).toBe(server.pid);
    server.kill("SIGKILL");
    await expect.poll(() => NodeFS.existsSync(`/proc/${helper}`)).toBe(false);
    expect(NodeFS.existsSync(`${path}/written`)).toBe(false);
    NodeFS.writeFileSync(`${path}/go`, "");
    await appears(`${path}/written`);
    await expect.poll(() => NodeFS.readFileSync(`${path}/written`, "utf8")).toMatch(/\d\n/);
    const pid = Number(NodeFS.readFileSync(`${path}/written`, "utf8"));
    await expect.poll(() => NodeFS.existsSync(`/proc/${pid}`)).toBe(false);
  });

  it("tells the caller of a lost write that its outcome is unknown, and never stops it", async () => {
    const { starter, helper } = await start();
    const path = folder();
    const git = fakeGit(
      `trap 'echo stopped >> ${path}/runs; exit 1' TERM; echo run >> ${path}/runs; until [ -e ${path}/go ]; do sleep 0.02; done; echo written >> ${path}/runs`,
    );
    const layer = VcsProcess.layer.pipe(
      Layer.provide(NonBlockingSpawner.layer),
      Layer.provide(NodeChildProcessSpawner.layerWithSpawn(starter.spawn)),
      Layer.provide(NodeServices.layer),
    );
    const failure = await Effect.gen(function* () {
      const vcs = yield* VcsProcess.VcsProcess;
      const fiber = yield* vcs
        .run({
          operation: "test",
          command: "git",
          args: ["commit"],
          cwd: path,
          env: { PATH: `${NodePath.dirname(git)}:${process.env.PATH}` },
        })
        .pipe(Effect.flip, Effect.forkChild);
      yield* Effect.promise(() => appears(`${path}/runs`));
      // The start is confirmed once a later command is through.
      yield* Effect.promise(() =>
        result(starter.spawn(fakeGit("echo"), ["status"], { stdio: pipes })),
      );
      helper.kill("SIGKILL");
      yield* Effect.promise(() => replaced(starter, helper));
      NodeFS.writeFileSync(`${path}/go`, "");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(layer), Effect.runPromise);
    expect(failure.message).toMatch(/It is unknown whether this command ran/);
    expect(NodeFS.readFileSync(`${path}/runs`, "utf8")).toBe("run\nwritten\n");
  });
});

it("does nothing and says so where it is not supported", async () => {
  const logged: Array<unknown> = [];
  for (const platform of ["win32", "darwin"] as const) {
    await GitStarterModule.configure("on").pipe(
      Effect.provide(GitStarterModule.layerServer.pipe(Layer.provide(NodeServices.layer))),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provide(Logger.layer([Logger.make(({ message }) => logged.push(message))])),
      Effect.runPromise,
    );
    expect(GitStarterModule.state()).toBeUndefined();
  }
  expect(logged.map(String)).toEqual(
    Array(2).fill("The gitStarter setting does nothing here. It needs Linux with GNU env."),
  );
});
