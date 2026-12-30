// @effect-diagnostics nodeBuiltinImport:off -- A leftover has to outlive the service that would own it.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it, vi } from "@effect/vitest";
import {
  ChannelId,
  ScheduledTaskId,
  Script as ScriptContract,
  type Script,
  type ScriptOutputEvent,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { legacyOwnerStartTimeCommand } from "../legacyServerOwner.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ScriptAutomation from "./ScriptAutomation.ts";
import * as ScriptCatalog from "./ScriptCatalog.ts";
import * as ScriptRunner from "./ScriptRunner.ts";

const layerCatalog = ScriptCatalog.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ProcessRunner.layer),
  Layer.provideMerge(
    Layer.succeed(HostProcess.Environment, {
      ...process.env,
      WEAVE_HOME: "/private",
      GREETING: "hello",
    }),
  ),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const layerTest = ScriptRunner.layer.pipe(Layer.provideMerge(layerCatalog));

const setUp = Effect.fnUntraced(function* (
  files: Record<string, string>,
  prefix = "weave-scripts-",
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const catalog = yield* ScriptCatalog.ScriptCatalog;
  const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
  const write = (name: string, text: string) => fs.writeFileString(paths.join(folder, name), text);
  for (const [name, text] of Object.entries(files)) yield* write(name, text);
  yield* catalog.update({ _tag: "addFolder", path: folder });
  return { folder, write, path: (name: string) => paths.join(folder, name) };
});

/** Starts a run without waiting for its end. */
const begin = (path: string) =>
  Effect.flatMap(ScriptRunner.ScriptRunner, (runner) => Effect.asVoid(runner.start(path)));
/** The script as listed, once it is as asked. */
const listed = (path: string, wanted: (script: Script) => boolean) =>
  Effect.flatMap(ScriptCatalog.ScriptCatalog, (catalog) =>
    catalog.subscribe().pipe(
      Stream.flatMap(({ folders }) => Stream.fromIterable(folders.flatMap((f) => f.scripts))),
      Stream.filter((script) => script.path === path && wanted(script)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  );
const ended = (path: string) =>
  listed(path, ({ lastRun }) => lastRun !== null && lastRun.state !== "running");
/** What a page shows once the text holds what is waited for. */
const shown = (path: string, wanted: string) =>
  Effect.flatMap(ScriptRunner.ScriptRunner, (runner) =>
    runner.output(path).pipe(
      Stream.scan(
        () => "",
        (text: string, event: ScriptOutputEvent) => (event.append ? text + event.text : event.text),
      ),
      Stream.filter((text) => text.includes(wanted)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  );
const isScript = Schema.is(ScriptContract);
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("ScriptCatalog", () => {
  it.live("lists files with a header, offers the others, and takes nothing else", () =>
    Effect.gen(function* () {
      const catalog = yield* ScriptCatalog.ScriptCatalog;
      const { folder, path, write } = yield* setUp({
        "prs.sh": "#!/bin/sh\n# Weavewing: Open pull requests\n",
        "helper.sh": "#!/bin/sh\n",
        "notes.md": "# Weavewing: not a script\n",
      });
      const first = Option.getOrThrow(yield* Stream.runHead(catalog.subscribe())).folders[0]!;
      assert.deepEqual(
        first.scripts.map(({ name, added }) => [name, added]),
        [["Open pull requests", false]],
      );
      assert.deepEqual(first.otherFiles, ["helper.sh"]);
      const refused = yield* Effect.flip(catalog.find(path("helper.sh")));
      assert.equal(refused.reason, "script-not-found");

      yield* catalog.update({ _tag: "addFile", path: path("helper.sh"), name: "Helper" });
      assert.equal((yield* listed(path("helper.sh"), () => true)).name, "Helper");
      yield* write("helper.sh", "#!/bin/sh\n# Weavewing: Its own name\n");
      assert.equal((yield* listed(path("helper.sh"), () => true)).name, "Its own name");

      yield* catalog.update({ _tag: "removeFolder", path: folder });
      assert.equal((yield* Effect.flip(catalog.find(path("prs.sh")))).reason, "script-not-found");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

const platform = HostProcess.Platform.defaultValue();

it.live("lists a script whose header no client could read as it is", () =>
  Effect.gen(function* () {
    const { path } = yield* setUp({
      "a.sh": `#!/bin/sh\n# Weavewing: ${"a".repeat(119)} b\n# Output: ${"o".repeat(5_000)}\n`,
    });
    const script = yield* listed(path("a.sh"), () => true);
    assert.isTrue(isScript(script));
    assert.isUndefined(script.outputFile);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

describe.skipIf(platform === "win32")("ScriptRunner", () => {
  it.live(
    "runs a script in its folder without Weavewing's variables and keeps what it printed",
    () =>
      Effect.gen(function* () {
        const { folder, path, write } = yield* setUp({
          "a.sh":
            '#!/bin/sh\n# Weavewing: A\npwd\necho "$GREETING [$WEAVE_HOME]"\nprintf "\\033[31mred\\033[0m\\n" >&2\nexit 3\n',
        });
        yield* begin(path("a.sh"));
        const { lastRun, changed } = yield* ended(path("a.sh"));
        assert.deepInclude(lastRun, { state: "failed", exitCode: 3 });
        assert.isFalse(changed);
        const text = yield* shown(path("a.sh"), "red");
        assert.deepEqual(
          text.trim().split("\n").toSorted(),
          [folder, "hello []", "red"].toSorted(),
        );

        yield* write("a.sh", "#!/bin/sh\n# Weavewing: A\necho again\n");
        yield* listed(path("a.sh"), (script) => script.changed);
        yield* begin(path("a.sh"));
        assert.equal((yield* ended(path("a.sh"))).lastRun?.state, "succeeded");
        const sql = yield* SqlClient.SqlClient;
        const kept = yield* sql<{ output: string | null }>`
        SELECT output FROM script_runs ORDER BY rowid`;
        assert.deepEqual(
          kept.map(({ output }) => output),
          [null, "again\n"],
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("stops a script with what it started, and runs it only once at a time", () =>
    Effect.gen(function* () {
      const runner = yield* ScriptRunner.ScriptRunner;
      const { path } = yield* setUp({
        "slow.sh": '#!/bin/sh\n# Weavewing: Slow\nsleep 600 &\necho "child $!."\nwait\n',
      });
      yield* begin(path("slow.sh"));
      const child = Number(/child (\d+)\./.exec(yield* shown(path("slow.sh"), "."))?.[1]);
      assert.isTrue(isAlive(child));
      assert.equal((yield* Effect.flip(begin(path("slow.sh")))).reason, "already-running");
      yield* runner.stop(path("slow.sh"));
      assert.equal((yield* ended(path("slow.sh"))).lastRun?.state, "stopped");
      assert.isFalse(isAlive(child));
      assert.equal((yield* Effect.flip(runner.stop(path("slow.sh")))).reason, "not-running");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("does not wait for what a finished script left in the background", () =>
    Effect.gen(function* () {
      const { path } = yield* setUp({
        "bg.sh": '#!/bin/sh\n# Weavewing: Background\nsleep 600 &\necho "child $!."\n',
      });
      yield* begin(path("bg.sh"));
      assert.equal((yield* ended(path("bg.sh"))).lastRun?.state, "succeeded");
      const child = Number(/child (\d+)\./.exec(yield* shown(path("bg.sh"), "."))?.[1]);
      assert.isFalse(isAlive(child));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("knows whether it read what a script printed to its end", () =>
    Effect.gen(function* () {
      const runner = yield* ScriptRunner.ScriptRunner;
      const { path } = yield* setUp({
        // A child in the script's group holds the output and still writes when it is ended.
        "late.sh":
          "#!/bin/sh\n# Weavewing: Late\n(trap 'echo end; exit' TERM; while :; do sleep 0.1; done) & echo start\n",
        // One in a group of its own keeps it open, out of reach.
        "away.sh":
          "#!/bin/sh\n# Weavewing: Away\nsetsid sh -c 'echo $$ > away.pid; sleep 600' & echo start\nsleep 0.3\n",
      });
      const fs = yield* FileSystem.FileSystem;
      yield* Effect.addFinalizer(() =>
        fs.readFileString(path("away.pid")).pipe(
          Effect.map((pid) => process.kill(-Number(pid), "SIGKILL")),
          Effect.ignore,
        ),
      );
      const printed = Effect.fnUntraced(function* (name: string) {
        const result = yield* Deferred.make<ScriptRunner.EndedScript["printed"]>();
        yield* yield* runner.start(path(name), {
          id: ScheduledTaskId.make("reads"),
          publish: (ended) => Effect.asVoid(Deferred.succeed(result, ended.printed)),
        });
        return yield* Deferred.await(result);
      });
      assert.deepInclude(yield* printed("late.sh"), { text: "start\nend\n", whole: true });
      assert.deepInclude(yield* printed("away.sh"), { whole: false });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("fails a script that did not write the file its result belongs in", () =>
    Effect.gen(function* () {
      const { path } = yield* setUp({
        "page.sh": "#!/bin/sh\n# Weavewing: Page\n# Output: page.html\ntrue\n",
      });
      yield* begin(path("page.sh"));
      const { lastRun } = yield* ended(path("page.sh"));
      assert.equal(lastRun?.state, "failed");
      assert.include(lastRun?.error, "page.html");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("after a crash ends the script it started, but not another process with its number", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const processes = yield* ProcessRunner.ProcessRunner;
      const { path } = yield* setUp({
        "a.sh": "#!/bin/sh\n# Weavewing: A\n",
        "b.sh": "#!/bin/sh\n# Weavewing: B\n",
      });
      const leave = (name: string, startedAt?: string) =>
        Effect.gen(function* () {
          const child = yield* Effect.acquireRelease(
            Effect.sync(() =>
              NodeChildProcess.spawn("sleep", ["600"], { detached: true, stdio: "ignore" }),
            ),
            (left) => Effect.sync(() => left.kill("SIGKILL")),
          );
          const { stdout } = yield* processes.run(
            legacyOwnerStartTimeCommand(child.pid!, platform),
          );
          yield* sql`INSERT INTO script_runs ${sql.insert({
            id: `script-run:${name}`,
            path: path(name),
            started_at: "2026-01-01T00:00:00.000Z",
            state: "running",
            fingerprint: "",
            process_id: child.pid!,
            process_started: startedAt ?? stdout.trim(),
          })}`;
          return child;
        });
      const ours = yield* leave("a.sh");
      const foreign = yield* leave("b.sh", "Thu Jan  1 00:00:00 1970");
      const gone = Effect.promise(() => new Promise((resolve) => ours.once("exit", resolve)));
      yield* Effect.gen(function* () {
        yield* gone;
        assert.equal((yield* ended(path("a.sh"))).lastRun?.state, "interrupted");
        const other = (yield* ended(path("b.sh"))).lastRun;
        assert.include(other?.error, "may still be running");
        assert.isTrue(isAlive(foreign.pid!));
      }).pipe(Effect.provide(ScriptRunner.layer));
    }).pipe(Effect.scoped, Effect.provide(layerCatalog)),
  );

  it.live("takes a file for a new result only when the run wrote it", () =>
    Effect.gen(function* () {
      const runner = yield* ScriptRunner.ScriptRunner;
      const { path } = yield* setUp({
        "once.sh":
          "#!/bin/sh\n# Weavewing: Once\n# Output: r.txt\n[ -e r.txt ] || echo a > r.txt\n",
      });
      const run = Effect.flatten(runner.start(path("once.sh"))).pipe(
        Effect.andThen(ended(path("once.sh"))),
        Effect.map(({ lastRun }) => lastRun?.state),
      );
      assert.equal(yield* run, "succeeded");
      assert.equal(yield* run, "failed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("forgets what a script printed when its folder is removed", () =>
    Effect.gen(function* () {
      const runner = yield* ScriptRunner.ScriptRunner;
      const catalog = yield* ScriptCatalog.ScriptCatalog;
      const sql = yield* SqlClient.SqlClient;
      const { folder, path, write } = yield* setUp(
        { "a.sh": "#!/bin/sh\n# Weavewing: A\necho secret\n" },
        "weave-😀-",
      );
      yield* yield* runner.start(path("a.sh"));
      const kept = sql<{ output: string | null }>`SELECT output FROM script_runs`;
      assert.deepEqual(yield* kept, [{ output: "secret\n" }]);
      yield* catalog.update({ _tag: "removeFolder", path: folder });
      assert.deepEqual(yield* kept, [{ output: null }]);
      // One listed by hand and taken off the list while it runs.
      yield* catalog.update({ _tag: "addFolder", path: folder });
      yield* write("b.sh", "#!/bin/sh\nwhile [ ! -e go ]; do sleep 0.05; done; echo secret\n");
      yield* catalog.update({ _tag: "addFile", path: path("b.sh"), name: "B" });
      const over = yield* runner.start(path("b.sh"));
      yield* catalog.update({ _tag: "removeFile", path: path("b.sh") });
      yield* write("go", "");
      yield* over;
      assert.deepEqual(yield* kept, [{ output: null }, { output: null }]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each([
    // Its parent never collects it, so after its end its group stays listed.
    ["cannot be cleared away", "set -m; sleep 600 & echo $!; exec sleep 600", false],
    ["may not be ended", "echo $$; exec sleep 600", true],
  ] as const)("frees the script and says so when what is left %s", ([, command, refused]) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const processes = yield* ProcessRunner.ProcessRunner;
      const { path } = yield* setUp({ "a.sh": "#!/bin/sh\n# Weavewing: A\ntrue\n" });
      const parent = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeChildProcess.spawn("bash", ["-c", command], {
            detached: true,
            stdio: ["ignore", "pipe", "ignore"],
          }),
        ),
        (child) => Effect.sync(() => child.kill("SIGKILL")),
      );
      const pid = Number(
        yield* Effect.promise(() => new Promise((resolve) => parent.stdout!.once("data", resolve))),
      );
      const { stdout } = yield* processes.run(legacyOwnerStartTimeCommand(pid, platform));
      yield* sql`INSERT INTO script_runs ${sql.insert({
        id: "script-run:left",
        path: path("a.sh"),
        started_at: "2026-01-01T00:00:00.000Z",
        state: "running",
        fingerprint: "",
        process_id: pid,
        process_started: stdout.trim(),
      })}`;
      if (refused) {
        const kill = process.kill.bind(process);
        const spy = vi.spyOn(process, "kill").mockImplementation((target, kind) => {
          if (target !== -pid) return kill(target, kind);
          throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()));
      }
      yield* Effect.gen(function* () {
        const runner = yield* ScriptRunner.ScriptRunner;
        assert.include((yield* ended(path("a.sh"))).lastRun?.error, "may still be running");
        yield* yield* runner.start(path("a.sh"));
      }).pipe(Effect.provide(ScriptRunner.layer));
    }).pipe(Effect.scoped, Effect.provide(layerCatalog)),
  );

  it.live("starts a script again only once its run from before a crash is over", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const processes = yield* ProcessRunner.ProcessRunner;
      const { path } = yield* setUp({ "a.sh": "#!/bin/sh\n# Weavewing: A\ntrue\n" });
      const left = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeChildProcess.spawn(
            "sh",
            // The first process ends when asked, and leaves a child that does not.
            ["-c", "(trap '' TERM; echo ready; while :; do sleep 0.2; done) & wait"],
            { detached: true, stdio: ["ignore", "pipe", "ignore"] },
          ),
        ),
        (child) => Effect.sync(() => child.kill("SIGKILL")),
      );
      yield* Effect.promise(() => new Promise((resolve) => left.stdout!.once("data", resolve)));
      const { stdout } = yield* processes.run(legacyOwnerStartTimeCommand(left.pid!, platform));
      yield* sql`INSERT INTO script_runs ${sql.insert({
        id: "script-run:left",
        path: path("a.sh"),
        started_at: "2026-01-01T00:00:00.000Z",
        state: "running",
        fingerprint: "",
        process_id: left.pid!,
        process_started: stdout.trim(),
      })}`;
      yield* Effect.gen(function* () {
        const runner = yield* ScriptRunner.ScriptRunner;
        const early = yield* Effect.flip(begin(path("a.sh")));
        assert.equal(early.reason, "still-ending");
        assert.equal((yield* Effect.flip(runner.stop(path("a.sh")))).reason, "still-ending");
        assert.equal((yield* ended(path("a.sh"))).lastRun?.state, "interrupted");
        assert.isFalse(isAlive(-left.pid!));
        yield* yield* runner.start(path("a.sh"));
        assert.equal((yield* ended(path("a.sh"))).lastRun?.state, "succeeded");
      }).pipe(Effect.provide(ScriptRunner.layer));
    }).pipe(Effect.scoped, Effect.provide(layerCatalog)),
  );
});

describe.skipIf(platform === "win32")("ScriptAutomation with the real runner", () => {
  const channelId = ChannelId.make("00000000-0000-4000-8000-000000000002");
  const task = { id: ScheduledTaskId.make("list"), title: "List" };
  const keepsPost = (path: string) => ({
    type: "script" as const,
    path,
    afterwards: [{ do: "post" as const, channelId, when: { type: "always" as const } }],
  });
  const layerWith = <E, R>(feed: Layer.Layer<NotificationService.NotificationService, E, R>) =>
    ScriptAutomation.layer.pipe(
      Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
      Layer.provideMerge(feed),
      Layer.provideMerge(layerTest),
    );

  it.live("holds the script until its result is posted", () =>
    Effect.gen(function* () {
      const posting = yield* Deferred.make<string>();
      const posted = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const runner = yield* ScriptRunner.ScriptRunner;
        const automation = yield* ScriptAutomation.ScriptAutomation;
        const { path } = yield* setUp({
          "list.sh": "#!/bin/sh\n# Weavewing: List\n# Output: list.txt\necho first > list.txt\n",
        });
        const { finished } = yield* automation.start(task, keepsPost(path("list.sh")));
        assert.equal(yield* Deferred.await(posting), "first");
        const refused = yield* Effect.flip(begin(path("list.sh")));
        assert.equal(refused.reason, "already-running");
        yield* Deferred.succeed(posted, undefined);
        assert.isNull(yield* finished);
        yield* yield* runner.start(path("list.sh"));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          layerWith(
            Layer.mock(NotificationService.NotificationService)({
              keepPost: ({ body }) =>
                Deferred.succeed(posting, body).pipe(
                  Effect.andThen(Deferred.await(posted)),
                  Effect.as(true),
                ),
            }),
          ),
        ),
      );
    }),
  );

  it.live("posts nothing for an automation that was deleted while its script ran", () =>
    Effect.gen(function* () {
      const automation = yield* ScriptAutomation.ScriptAutomation;
      const feed = yield* NotificationService.NotificationService;
      const { path } = yield* setUp({
        "list.sh":
          "#!/bin/sh\n# Weavewing: List\nwhile [ ! -e go ]; do sleep 0.05; done; echo late\n",
      });
      const first = yield* feed.postChannel(
        { name: "Lists", title: "First" },
        { kind: "user", id: "local-user" },
      );
      const script = {
        ...keepsPost(path("list.sh")),
        afterwards: [
          { do: "post" as const, channelId: first.channelId, when: { type: "always" as const } },
        ],
      };
      const { finished } = yield* automation.start(task, script);
      // Deleted since: the automation has no row any more.
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(path("go"), "");
      yield* finished;
      const { posts } = yield* feed.pageChannel({ channelId: first.channelId });
      assert.deepEqual(
        posts.map(({ title }) => title),
        ["First"],
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(layerWith(NotificationService.layer.pipe(Layer.provide(layerCatalog)))),
    ),
  );
});
