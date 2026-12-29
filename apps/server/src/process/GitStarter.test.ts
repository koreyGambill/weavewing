// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off globalTimers:off - real processes, killed at chosen moments.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamConsumers from "node:stream/consumers";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import * as VcsProcess from "../vcs/VcsProcess.ts";

import * as GitStarterModule from "./GitStarter.ts";
import { GIT_STARTER_COMMAND, GitStarter, gitOutcomeUnknown, onInHour } from "./GitStarter.ts";
import { serveGit, startsGit } from "./gitStarterProcess.ts";
import * as NonBlockingSpawner from "./NonBlockingSpawner.ts";
import type { FromWorker } from "./SpawnWorker.ts";

const { once } = NodeEvents.default;
type EventEmitter = NodeEvents.EventEmitter;
// oxlint-disable-next-line weave/no-global-process-runtime -- picks the tests this system can run
const linux = process.platform === "linux";
const bin = NodePath.join(import.meta.dirname, "../bin.ts");
const pipes: Array<"pipe" | "ignore"> = ["pipe", "pipe", "pipe"];
const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const folder = () => {
  const path = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-starter-"));
  cleanups.push(() => NodeFS.rmSync(path, { recursive: true, force: true }));
  return path;
};

/**
 * Shell: waits for a file, or for the end of the test, which removes its folder. A cancelled run
 * removes nothing, so it also waits for the end of the process that runs the tests.
 */
const waitsFor = (file: string, tests = process.pid) =>
  `until [ -e ${file} ] || [ ! -d ${NodePath.dirname(file)} ] || ! kill -0 ${tests} 2>/dev/null; do sleep 0.02; done`;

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
    ["git", ["status"], true],
    ["/usr/bin/git", ["log"], true],
    ["/usr/bin/env", ["-C", "/x", "--", "git", "add", "--", "git"], true],
    ["/usr/bin/env", ["--", "/opt/git", "gc"], true],
    ["/usr/bin/env", ["-C", "/x", "--", "gh", "--", "git"], false],
    ["/usr/bin/env", ["git", "status"], false],
    ["/bin/sh", ["-c", "git status"], false],
    ["git-lfs", [], false],
  ] as const)("%s %j: %s", (command, args, expected) => {
    expect(startsGit({ command, args, options: { stdio: pipes } })).toBe(expected);
  });

  it("refuses a shell and streams it cannot carry", () => {
    for (const options of [
      { stdio: pipes, shell: true },
      { stdio: "inherit" as const },
      { stdio: [...pipes, "pipe" as const] },
      { stdio: ["pipe" as const, "inherit" as const, "pipe" as const] },
    ]) {
      expect(startsGit({ command: "git", args: ["status"], options })).toBe(false);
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

  it("keeps the server's environment out of the helper", async () => {
    vi.stubEnv("GIT_STARTER_TEST", "secret");
    vi.stubEnv("ELECTRON_RUN_AS_NODE", undefined);
    const { helper } = await start();
    const environment = NodeFS.readFileSync(`/proc/${helper.pid}/environ`, "utf8").split("\0");
    // Node adds the last two for the channel.
    expect(environment.filter((entry) => entry !== "")).toEqual([
      "NODE_OPTIONS=--max-semi-space-size=1",
      expect.stringMatching(/^NODE_CHANNEL_FD=/),
      expect.stringMatching(/^NODE_CHANNEL_SERIALIZATION_MODE=/),
    ]);
  });

  it("gives Git what the server gives it when a command leaves its options open", async () => {
    const { starter, helper } = await start();
    const native = new GitStarter();
    const git = fakeGit(
      [
        "env | sort; pwd; umask; nice; ulimit -a; id",
        "cat /proc/self/oom_score_adj /proc/self/cgroup; grep -E '^(Sig(Ign|Blk)|Cap)' /proc/self/status",
        "cut -d' ' -f5,6 /proc/$$/stat; ls /proc/$$/fd; echo parent $PPID",
      ].join("\n"),
    );
    const seen = async (from: GitStarter, detached?: boolean) => {
      const options = { stdio: pipes, ...(detached === undefined ? {} : { detached }) };
      const child = from.spawn(git, [], options);
      const { stdout } = await result(child);
      return stdout.replaceAll(String(child.pid), "itself");
    };
    for (const [value, detached] of [
      ["first", undefined],
      ["second", undefined],
      ["second", false],
      ["second", true],
    ] as const) {
      // The server's environment can change between two commands.
      vi.stubEnv("GIT_STARTER_TEST", value);
      const [direct, through] = await Promise.all([
        seen(native, detached),
        seen(starter, detached),
      ]);
      expect(direct).toContain(`GIT_STARTER_TEST=${value}\n`);
      expect(direct).toContain(`\nPATH=${process.env.PATH}\n`);
      expect(direct).toContain(`\nparent ${process.pid}\n`);
      expect(through).toBe(direct.replace(/parent \d+/, `parent ${helper.pid}`));
    }
  });

  it("leaves everything but Git, and Git while it is off, to the server", async () => {
    const parent = "echo $PPID";
    const git = fakeGit(parent);
    let hour = 0;
    const { starter, helper } = await start({ now: () => hour * 3_600_000 });
    const other = starter.spawn("/bin/sh", ["-c", parent], { stdio: pipes });
    expect((await result(other)).stdout).toBe(`${process.pid}\n`);

    starter.configure("compare", () => {});
    const parents = [];
    for (hour of [0, 1, 24, 25]) {
      parents.push((await result(starter.spawn(git, [], { stdio: pipes }))).stdout.trim());
    }
    const own = String(process.pid);
    expect(parents).toEqual([String(helper.pid), own, own, String(helper.pid)]);
  });

  /** Git that runs until `finish`, and then tells who started it. */
  const heldGit = () => {
    const go = NodePath.join(folder(), "go");
    return {
      git: fakeGit(`${waitsFor(go)}; echo $PPID; exit 4`),
      finish: () => NodeFS.writeFileSync(go, ""),
    };
  };
  const ignore = () => {};

  it("leaves no held Git behind when a test ends without letting it go", async () => {
    const path = folder();
    const held = NodeChildProcess.spawn(fakeGit(waitsFor(`${path}/go`)), []);
    await once(held, "spawn");
    NodeFS.rmSync(path, { recursive: true });
    expect((await once(held, "exit"))[0]).toBe(0);
  });

  it("leaves no held Git behind when the run is cancelled", async () => {
    const run = NodeChildProcess.spawn(process.execPath, ["-e", "process.stdin.resume()"]);
    await once(run, "spawn");
    const held = NodeChildProcess.spawn(fakeGit(waitsFor(`${folder()}/go`, run.pid)), []);
    await once(held, "spawn");
    run.kill("SIGKILL");
    expect((await once(held, "exit"))[0]).toBe(0);
  });

  it("knows since when Git has gone the same way", async () => {
    const hour = 3_600_000;
    let now = 48 * hour + 5;
    const { starter, helper } = await start({ now: () => now });
    now += 10;
    starter.configure("compare", ignore);
    expect(starter.state).toEqual({ side: "on", since: now });
    now = 49 * hour + 7;
    expect(starter.state).toEqual({ side: "off", since: 49 * hour });
    now = 50 * hour + 7;
    helper.kill("SIGKILL");
    await expect.poll(() => starter.state).toEqual({ side: "off", since: now });
    now += 3;
    await expect.poll(() => starter.state).toEqual({ side: "on", since: now });
    now += 4;
    starter.configure("off", ignore);
    expect(starter.state).toEqual({ side: undefined, since: now });
  });

  it("goes the old way at once when switched off, and ends the helper after its last command", async () => {
    const { starter, helper } = await start({ readyMs: 1_500 });
    const ended = once(helper, "exit");
    // Runs past the time a new helper has to get ready, which must not count for this one.
    const git = fakeGit("sleep 1.9; echo $PPID; exit 4");
    const running = starter.spawn(git, [], { stdio: pipes });
    await once(running as EventEmitter, "spawn");
    starter.configure("off", ignore);
    const next = await result(starter.spawn(fakeGit("echo $PPID"), [], { stdio: pipes }));
    expect(next.stdout).toBe(`${process.pid}\n`);
    expect(starter.state.side).toBeUndefined();
    expect(helper.exitCode ?? helper.signalCode).toBeNull();
    expect(await result(running)).toMatchObject({ stdout: `${helper.pid}\n`, code: 4 });
    await ended;
  });

  it("takes a new helper when switched off and on again quickly, and lets the old one finish", async () => {
    const { starter, helper } = await start();
    const { git, finish } = heldGit();
    const running = starter.spawn(git, [], { stdio: pipes });
    await once(running as EventEmitter, "spawn");
    starter.configure("off", ignore);
    starter.configure("on", ignore);
    // Neither ready nor needed any more, so it ends without having had a command.
    const unused = starter.helper!;
    starter.configure("off", ignore);
    await once(unused, "exit");
    starter.configure("on", ignore);
    await replaced(starter, helper);
    const ended = once(helper, "exit");
    finish();
    expect(await result(running)).toMatchObject({ stdout: `${helper.pid}\n`, code: 4 });
    await ended;
    const last = await result(starter.spawn(fakeGit("echo $PPID"), [], { stdio: pipes }));
    expect(last.stdout).toBe(`${starter.helper!.pid}\n`);
    // The same helper goes on when only the way of using it changes.
    const kept = starter.helper;
    starter.configure("compare", ignore);
    expect(starter.helper).toBe(kept);
  });

  it("gets a new chance when somebody switches it on again after three deaths", async () => {
    const { starter, gaveUp } = await start();
    for (let death = 1; death <= 3; death++) {
      const helper = starter.helper!;
      helper.kill("SIGKILL");
      await once(helper, "exit");
      if (death < 3) await replaced(starter, helper);
    }
    await expect.poll(gaveUp).toBe(true);
    const dead = starter.helper!;
    starter.configure("off", ignore);
    starter.configure("on", ignore);
    await replaced(starter, dead);
    expect(starter.state.side).toBe("on");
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
    const child = starter.spawn(fakeGit("sleep 60 & echo started; wait"), [], {
      stdio: pipes,
      detached: true,
    });
    await once(child.stdout!, "data");
    // `sleep` holds the output too, so the child only closes once that has ended as well.
    const closed = once(child as EventEmitter, "close");
    process.kill(-child.pid!, "SIGTERM");
    expect(await closed).toEqual([null, "SIGTERM"]);
  });

  it("ends every running command at once when the helper dies, and repeats none", async () => {
    const { starter, helper } = await start();
    const path = folder();
    const git = fakeGit(`echo run >> ${path}/runs; ${waitsFor(`${path}/go`)}`);
    const lost = ["commit", "status"].map((name) =>
      starter.spawn(git, [name], { stdio: pipes, detached: true }),
    );
    await Promise.all(lost.map((child) => once(child as EventEmitter, "spawn")));
    const exits = lost.map((child) => once(child as EventEmitter, "exit"));
    // As Effect passes an output on. Nobody reads this one, and its error must not end the server.
    const unread = new NodeStream.PassThrough();
    lost[0]!.stdout!.on("error", (error) => unread.destroy(error));
    lost[0]!.stdout!.pipe(unread);
    const read = NodeStreamConsumers.text(lost[1]!.stdout!);
    helper.kill("SIGKILL");
    for (const [code, signal] of await Promise.all(exits)) {
      expect(code).toBeNull();
      expect(gitOutcomeUnknown(new Error("outer", { cause: new Error(signal) }))).toBeDefined();
    }
    await expect(read).rejects.toThrow(/unknown whether this command ran/);
    // Its number may belong to another process by the time somebody wants to stop it.
    expect(lost.map((child) => child.pid)).toEqual([undefined, undefined]);
    await replaced(starter, helper);
    expect(NodeFS.readFileSync(`${path}/runs`, "utf8")).toBe("run\nrun\n");
    expect(gitOutcomeUnknown(new Error("SIGKILL"))).toBeUndefined();
    NodeFS.writeFileSync(`${path}/go`, "");
  });

  it("forgets outputs that ended, also when a pause comes late", async () => {
    let closed = () => {};
    const done = new Promise<void>((resolve) => {
      closed = resolve;
    });
    let most = 0;
    const { handle, outputs } = serveGit((message: FromWorker) => {
      most = Math.max(most, outputs.size);
      // The server drops an output, so its end never comes.
      if (message.type === "data") handle({ type: "destroy", id: 1, fd: message.fd });
      if (message.type === "close") closed();
      return true;
    });
    const git = fakeGit("echo out; echo err >&2");
    handle({ type: "spawn", id: 1, command: git, args: [], options: { stdio: pipes } });
    await done;
    for (const fd of [1, 2]) handle({ type: "flow", id: 1, fd, paused: true });
    expect(most).toBeGreaterThan(0);
    expect(outputs.size).toBe(0);
  });

  it("counts a helper that never gets ready as failed, and says which way Git went", async () => {
    const mute = NodePath.join(folder(), "mute.cjs");
    NodeFS.writeFileSync(mute, 'process.on("message", () => {});');
    const starter = new GitStarter({ command: [process.execPath, mute], readyMs: 20 });
    cleanups.push(() => starter.close());
    const gaveUp = new Promise<void>((resolve) => starter.configure("on", resolve));
    const own = await result(starter.spawn(fakeGit("echo $PPID"), [], { stdio: pipes }));
    expect(own.stdout).toBe(`${process.pid}\n`);
    expect(starter.state.side).toBe("off");
    await gaveUp;
    expect(starter.state.side).toBeUndefined();

    const { starter: working } = await start();
    await result(working.spawn(fakeGit("echo"), [], { stdio: pipes }));
    expect(working.state.side).toBe("on");
  });

  it("gives up a helper that does not answer, and after three starts Git itself for good", async () => {
    const path = folder();
    const deaf = NodePath.join(path, "deaf.cjs");
    NodeFS.writeFileSync(deaf, 'process.send({ type: "ready" }); process.on("message", () => {});');
    const { starter, gaveUp } = await start({ command: [process.execPath, deaf], answerMs: 20 });
    const git = fakeGit(`echo run >> ${path}/runs; echo $PPID`);
    for (let failure = 1; failure <= 3; failure++) {
      expect(gaveUp()).toBe(false);
      const lost = starter.spawn(git, ["commit"], { stdio: pipes });
      const [, signal] = await once(lost as EventEmitter, "exit");
      expect(gitOutcomeUnknown(new Error(signal))).toBeDefined();
      if (failure < 3) await once(starter.helper!, "message");
    }
    expect(gaveUp()).toBe(true);
    expect(starter.state.side).toBeUndefined();
    expect(NodeFS.existsSync(`${path}/runs`)).toBe(false);
    const own = await result(starter.spawn(git, ["commit"], { stdio: pipes }));
    expect(own.stdout).toBe(`${process.pid}\n`);
  });

  it("ends with a killed server, while Git finishes what it writes", async () => {
    const path = folder();
    const git = fakeGit(
      `echo $PPID > ${path}/helper; ${waitsFor(`${path}/go`)}; echo $$ > ${path}/written`,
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

  /** Runs `script` as Git through the server's own layers, and gives its error. */
  const failureOf = (starter: GitStarter, script: string) =>
    VcsProcess.VcsProcess.pipe(
      Effect.flatMap((vcs) =>
        vcs.run({
          operation: "test",
          command: "git",
          args: ["commit"],
          cwd: folder(),
          env: { PATH: `${NodePath.dirname(fakeGit(script))}:${process.env.PATH}` },
        }),
      ),
      Effect.flip,
      Effect.provide(
        VcsProcess.layer.pipe(
          Layer.provide(NonBlockingSpawner.layer),
          Layer.provide(NodeChildProcessSpawner.layerWithSpawn(starter.spawn)),
          Layer.provide(NodeServices.layer),
        ),
      ),
      Effect.runPromise,
    );
  const unknown = /It is unknown whether this command ran/;

  it("tells the caller that the outcome is unknown, and never stops Git", async () => {
    const { starter, helper } = await start();
    const path = folder();
    const failure = failureOf(
      starter,
      `trap 'echo stopped >> ${path}/runs; exit 1' TERM; echo run >> ${path}/runs; ${waitsFor(`${path}/go`)}; echo written >> ${path}/runs; touch ${path}/end`,
    );
    await appears(`${path}/runs`);
    // The start is confirmed once a later command is through.
    await result(starter.spawn(fakeGit("echo"), [], { stdio: pipes }));
    helper.kill("SIGKILL");
    expect((await failure).message).toMatch(unknown);
    NodeFS.writeFileSync(`${path}/go`, "");
    await appears(`${path}/end`);
    expect(NodeFS.readFileSync(`${path}/runs`, "utf8")).toBe("run\nwritten\n");
  });

  it("is an error when the helper dies between a good exit and the end of the output", async () => {
    const { starter, helper } = await start();
    const path = folder();
    const git = `echo part; (${waitsFor(`${path}/go`)}) & touch ${path}/ended`;
    let code: number | null = null;
    const spawn: typeof starter.spawn = (...input) => {
      const child = starter.spawn(...input);
      child.on("exit", (value) => {
        code = value;
        helper.kill("SIGKILL");
      });
      return child;
    };
    const failure = await failureOf(Object.assign(Object.create(starter), { spawn }), git);
    NodeFS.writeFileSync(`${path}/go`, "");
    expect(code).toBe(0);
    expect(failure.message).toMatch(unknown);
  });

  it("is an error too when the helper never confirmed the start", async () => {
    const deaf = NodePath.join(folder(), "deaf.cjs");
    NodeFS.writeFileSync(deaf, 'process.send({ type: "ready" }); process.on("message", () => {});');
    const { starter } = await start({ command: [process.execPath, deaf], answerMs: 20 });
    expect((await failureOf(starter, "echo")).message).toMatch(unknown);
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
    expect(GitStarterModule.state().side).toBeUndefined();
  }
  expect(logged.map(String)).toEqual(
    Array(2).fill("The gitStarter setting does nothing here. It needs Linux with GNU env."),
  );
});
