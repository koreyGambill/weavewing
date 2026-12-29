// @effect-diagnostics nodeBuiltinImport:off -- Exercises the CLI over a real local HTTP socket.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AuthSessionId, ProjectId, RunId, ThreadId } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as NetService from "@weave/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { vi } from "vite-plus/test";

import { frameChannelReports } from "../mcp/toolkits/thread/channelReportFrame.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import { channelCommand } from "./channel.ts";
import * as McpBridge from "../mcp/AcpMcpStdioBridge.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import {
  readLatestMessages,
  resolveProject,
  runResultText,
  threadCommand,
  type ThreadTools,
  titleFromMessage,
  waitForRun,
} from "./thread.ts";

/** The identities the command line signed in with, newest last. */
const identities = vi.hoisted((): Array<string | undefined> => []);
vi.mock("../auth/EnvironmentAuth.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/EnvironmentAuth.ts")>();
  return {
    ...actual,
    layerRuntime: Layer.mock(actual.EnvironmentAuth)({
      issueMcpClientSession: ({ postingIdentity }) =>
        Effect.map(DateTime.now, (expiresAt) => {
          identities.push(postingIdentity);
          return {
            sessionId: AuthSessionId.make("test-session"),
            token: "synthetic-token",
            expiresAt,
          };
        }),
      revokeSession: () => Effect.succeed(true),
    }),
  };
});

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

it.effect(
  "start resolves home-relative project paths while preserving ids and relative paths",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "weave-thread-project-path-" })
        .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
      const home = path.join(root, "home");
      const cwd = path.join(root, "current");
      const workspaceRoot = path.join(home, "My Project");
      const nestedRoot = path.join(workspaceRoot, "nested");
      const baseDir = path.join(root, "state");
      yield* fs.makeDirectory(nestedRoot, { recursive: true });
      yield* fs.makeDirectory(cwd);
      const projects = [
        { id: ProjectId.make("current-project"), title: "Current", workspaceRoot: cwd },
        { id: ProjectId.make("home-project"), title: "Home", workspaceRoot: home },
        { id: ProjectId.make("intended-project"), title: "Intended", workspaceRoot },
        { id: ProjectId.make("nested-project"), title: "Nested", workspaceRoot: nestedRoot },
        { id: ProjectId.make("~/literal-id"), title: "Exact id", workspaceRoot: cwd },
      ];
      const statePath = path.join(baseDir, "userdata", "server-runtime.json");
      yield* holdServerOwnershipLock(statePath);
      yield* persistServerRuntimeState({
        path: statePath,
        state: yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 3_773,
        }),
      });
      using _session = vi.spyOn(McpBridge, "mcpToolSession").mockReturnValue(
        Effect.succeed({
          call: (tool, args) => {
            switch (tool) {
              case "weave_project_list":
                return Effect.succeed({ structuredContent: { projects, nextCursor: null } });
              case "weave_thread_launch":
                return Effect.succeed({
                  structuredContent: { threadId, projectId: args.projectId, runId: null },
                });
              default:
                return Effect.die(`unexpected ${tool} call`);
            }
          },
        }),
      );

      for (const [identifier, expectedProjectId] of [
        ["intended-project", "intended-project"],
        ["~/literal-id", "~/literal-id"],
        [workspaceRoot, "intended-project"],
        [path.relative(cwd, workspaceRoot), "intended-project"],
        [".", "current-project"],
        ["~/My Project", "intended-project"],
        ["~", "home-project"],
        ["~/My Project/nested", "nested-project"],
        ["~/My Project/missing", "intended-project"],
      ] as const) {
        yield* Command.runWith(threadCommand, { version: "0.0.0" })([
          "start",
          identifier,
          "Inspect this project",
          "--json",
          "--base-dir",
          baseDir,
        ]).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.WorkingDirectory, cwd),
        );
        assert.strictEqual(
          (yield* TestConsole.logLines).at(-1),
          JSON.stringify({ threadId, projectId: expectedProjectId, runId: null }),
          identifier,
        );
      }

      // An agent's shell names its thread, which the server then knows the command by.
      for (const [environment, identity] of [
        [{ WEAVE_THREAD_ID: "thread:agent" }, "local-cli:thread:thread:agent"],
        [{ WEAVE_THREAD_ID: "" }, "local-cli"],
        [{}, "local-cli"],
      ] as const) {
        yield* Command.runWith(threadCommand, { version: "0.0.0" })([
          "start",
          "intended-project",
          "Inspect this project",
          "--json",
          "--base-dir",
          baseDir,
        ]).pipe(Effect.provideService(HostProcess.Environment, environment));
        assert.strictEqual(identities.at(-1), identity);
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          NetService.layer,
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { WEAVE_PORT: "3773" } })),
        ),
      ),
    ),
);

it.effect.each([
  // Above Linux's PID ceiling, as in pair.test.ts: no process can hold it.
  { name: "a dead server's port", pid: 4_194_305 },
  { name: "the port of a server whose process id was reused", pid: process.pid },
])("does not sign in to whatever took over $name", ({ pid }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-thread-dead-server-" });
    const state = yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: 3_773,
    });
    yield* persistServerRuntimeState({
      path: path.join(baseDir, "userdata", "server-runtime.json"),
      state: { ...state, pid, ownerId: "owner" },
    });
    using session = vi
      .spyOn(McpBridge, "mcpToolSession")
      .mockReturnValue(Effect.die("no session should open"));

    const error = yield* Command.runWith(threadCommand, { version: "0.0.0" })([
      "list",
      "--base-dir",
      baseDir,
    ]).pipe(Effect.flip);

    assert.strictEqual(error._tag, "ThreadServerNotRunningError");
    assert.strictEqual(session.mock.calls.length, 0);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { WEAVE_PORT: "3773" } })),
      ),
    ),
  ),
);

/** Answers each tool call with the next scripted response for that tool. */
const scriptedTools = (script: Record<string, Array<unknown>>) => {
  const calls: Array<{ readonly tool: string; readonly args: unknown }> = [];
  const call = ((tool: string, args: unknown) => {
    calls.push({ tool, args });
    const next = script[tool]?.shift();
    return next === undefined ? Effect.die(`unscripted ${tool} call`) : Effect.succeed(next);
  }) as ThreadTools["call"];
  return { tools: { call } satisfies ThreadTools, calls };
};

it.effect("--wait follows the sent run to its continuation's terminal status", () =>
  Effect.gen(function* () {
    const continuation = RunId.make("run-2");
    const { tools, calls } = scriptedTools({
      weave_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId: continuation, status: "failed", timedOut: false },
      ],
      weave_thread_read: [{ thread: { pendingRequestCount: 0 } }],
    });

    const outcome = yield* waitForRun(tools, threadId, runId);

    assert.deepStrictEqual(outcome, { type: "ended", runId: continuation, status: "failed" });
    assert.deepStrictEqual(
      calls.filter((entry) => entry.tool === "weave_thread_wait").map((entry) => entry.args),
      [
        { threadId, runId, timeoutMs: 15_000 },
        { threadId, runId, timeoutMs: 15_000 },
      ],
    );
  }),
);

/** The reads that ask whether a run after `runId` holds a message someone sent. */
const laterRunReads = (
  laterRun: RunId,
  items: ReadonlyArray<{ readonly runId: RunId; readonly type: string }>,
) => [
  {
    recentRuns: [
      { runId, ordinal: 1 },
      { runId: laterRun, ordinal: 2 },
    ],
  },
  { thread: {}, items, nextPosition: null, hasMore: false, earlierPosition: null },
];

it.effect("--wait lasts until background work the agent waits on wakes it and that run ends", () =>
  Effect.gen(function* () {
    const wakeRun = RunId.make("run-2");
    const { tools, calls } = scriptedTools({
      weave_thread_wait: [
        { threadId, runId, status: "completed", timedOut: false },
        {
          threadId,
          runId,
          status: "completed",
          timedOut: false,
          resultRun: { runId: wakeRun, status: "completed" },
        },
      ],
      // The wake run starts from a notification, which the messages view leaves out.
      weave_thread_read: laterRunReads(wakeRun, []),
    });

    const outcome = yield* waitForRun(tools, threadId, runId, true);

    assert.deepStrictEqual(
      calls.filter((entry) => entry.tool === "weave_thread_wait").map((entry) => entry.args),
      [
        { threadId, runId, timeoutMs: 15_000 },
        { threadId, runId, timeoutMs: 15_000, untilDelegatedWorkSettled: true },
      ],
    );
    assert.deepStrictEqual(outcome, { type: "ended", runId: wakeRun, status: "completed" });
  }),
);

it.effect(
  "--wait waits out the moment between background work ending and its wake run starting",
  () =>
    Effect.gen(function* () {
      const wakeRun = RunId.make("run-2");
      const ownOnly = { recentRuns: [{ runId, ordinal: 1, status: "completed" }] };
      const withWake = (status: string) => [
        {
          recentRuns: [
            { runId, ordinal: 1, status: "completed" },
            { runId: wakeRun, ordinal: 2, status },
          ],
        },
        { thread: {}, items: [], nextPosition: null, hasMore: false },
      ];
      const { tools } = scriptedTools({
        weave_thread_wait: [
          { threadId, runId, status: "completed", timedOut: false },
          { threadId, runId, status: "completed", timedOut: true },
          // The work ended, and the run it wakes is not recorded yet.
          {
            threadId,
            runId,
            status: "completed",
            timedOut: false,
            resultRun: { runId, status: "completed" },
          },
          {
            threadId,
            runId,
            status: "completed",
            timedOut: false,
            resultRun: { runId: wakeRun, status: "completed" },
          },
        ],
        weave_thread_read: [
          ownOnly,
          { thread: { pendingRequestCount: 0 } },
          ownOnly,
          ...withWake("running"),
          ...withWake("completed"),
        ],
      });

      const fiber = yield* Effect.forkChild(waitForRun(tools, threadId, runId, true));
      yield* TestClock.adjust("500 millis");

      assert.deepStrictEqual(yield* Fiber.join(fiber), {
        type: "ended",
        runId: wakeRun,
        status: "completed",
      });
    }),
);

it.effect(
  "--wait keeps its own run's result when another client's later run settles the thread",
  () =>
    Effect.gen(function* () {
      const sentRun = RunId.make("run-2");
      const { tools } = scriptedTools({
        weave_thread_wait: [
          { threadId, runId, status: "completed", timedOut: false },
          {
            threadId,
            runId,
            status: "completed",
            timedOut: false,
            resultRun: { runId: sentRun, status: "failed" },
          },
        ],
        weave_thread_read: laterRunReads(sentRun, [{ runId: sentRun, type: "user_message" }]),
      });

      assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId, true), {
        type: "ended",
        runId,
        status: "completed",
      });
    }),
);

/** A thread of `turns` turns, read the way the server pages back; a turn in `silent` has no reply. */
const turnTools = (turns: number, silent: ReadonlySet<number> = new Set()) => {
  const runs = Array.from({ length: turns }, (_, index) => ({
    runId: RunId.make(`run-${index + 1}`),
    ordinal: index + 1,
  }));
  const items = runs
    .flatMap(({ runId, ordinal }) => [
      { runId, type: "user_message", text: `question ${ordinal}` },
      ...(silent.has(ordinal)
        ? []
        : [{ runId, type: "assistant_message", text: `reply ${ordinal}` }]),
    ])
    .map((item, position) => ({ ...item, position }));
  const reads: Array<unknown> = [];
  const call = ((_tool: string, input: unknown) => {
    const args = input as {
      readonly afterPosition?: number;
      readonly beforePosition?: number;
      readonly limit: number;
      readonly runLimit: number;
    };
    reads.push(args);
    const matching = items.filter(
      ({ position }) =>
        position > (args.afterPosition ?? -1) &&
        position < (args.beforePosition ?? Number.POSITIVE_INFINITY),
    );
    const page =
      args.beforePosition === undefined
        ? matching.slice(0, args.limit)
        : matching.slice(-args.limit);
    const first = page[0]?.position ?? 0;
    return Effect.succeed({
      thread: { itemCount: items.length },
      recentRuns: runs.slice(-args.runLimit).toReversed(),
      items: page,
      nextPosition: page.at(-1)?.position ?? null,
      hasMore: (page.at(-1)?.position ?? items.length) < items.length - 1,
      earlierPosition: first > 0 ? first : null,
    });
  }) as ThreadTools["call"];
  return { tools: { call } satisfies ThreadTools, reads };
};

it.effect("--wait finds its reply from the end of a long thread", () =>
  Effect.gen(function* () {
    const { tools, reads } = turnTools(4_506);
    // Another client's turn ran after this one.
    const text = yield* runResultText(tools, threadId, RunId.make("run-4505"), "assistant_message");

    assert.strictEqual(text, "reply 4505");
    assert.isAtMost(reads.length, 2);
  }),
);

it.effect("--wait stops looking at the turn before its own when that run left no reply", () =>
  Effect.gen(function* () {
    const { tools, reads } = turnTools(4_506, new Set([4_506]));

    const text = yield* runResultText(tools, threadId, RunId.make("run-4506"), "assistant_message");

    assert.strictEqual(text, null);
    assert.isAtMost(reads.length, 2);
  }),
);

it.effect("--wait still finds a reply older than the runs one read lists", () =>
  Effect.gen(function* () {
    const { tools } = turnTools(300);

    assert.strictEqual(
      yield* runResultText(tools, threadId, RunId.make("run-10"), "assistant_message"),
      "reply 10",
    );
  }),
);

it.effect("--wait stops when the thread waits for an answer instead of polling forever", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      weave_thread_wait: [
        { threadId, runId, status: "queued", timedOut: true },
        { threadId, runId, status: "queued", timedOut: true },
      ],
      weave_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), { type: "needs_input" });
  }),
);

it.effect("--wait reports its run's result when a later run is the one waiting", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      weave_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId, status: "completed", timedOut: false },
      ],
      weave_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), {
      type: "ended",
      runId,
      status: "completed",
    });
  }),
);

/** Serves weave_thread_read pages the way the server does: positions count every item. */
const timelineTools = (types: ReadonlyArray<string>) => {
  const items = types.map((type, position) => ({ position, itemId: `item-${position}`, type }));
  const served: Array<number> = [];
  const call = ((_tool: string, input: unknown) => {
    const args = input as { readonly afterPosition?: number; readonly limit: number };
    // Scanning one match past the page keeps reads of huge fixtures linear.
    const matching: typeof items = [];
    for (let position = (args.afterPosition ?? -1) + 1; position < items.length; position++) {
      const item = items[position]!;
      if (["user_message", "assistant_message", "proposed_plan"].includes(item.type)) {
        matching.push(item);
        if (matching.length > args.limit) break;
      }
    }
    const page = matching.slice(0, args.limit);
    served.push(page.length);
    return Effect.succeed({
      thread: { itemCount: items.length },
      items: page,
      nextPosition: page.at(-1)?.position ?? null,
      hasMore: matching.length > page.length,
    });
  }) as ThreadTools["call"];
  const latest = (count: number) =>
    items
      .filter((item) => item.type === "user_message" || item.type === "assistant_message")
      .slice(-count)
      .map((item) => item.itemId);
  return { tools: { call } satisfies ThreadTools, served, latest };
};

const tail = (tools: number) => [...Array<string>(tools).fill("tool_call"), "assistant_message"];

it.effect("show reads the end of a long thread, not its whole history", () =>
  Effect.gen(function* () {
    const { tools, served, latest } = timelineTools([
      ...Array.from({ length: 1000 }, (_, index) =>
        index % 2 === 0 ? "user_message" : "assistant_message",
      ),
      ...Array.from({ length: 10 }, () => tail(30)).flat(),
      "proposed_plan",
    ]);

    const { messages } = yield* readLatestMessages(tools, threadId, 10);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(10),
    );
    assert.isBelow(
      served.reduce((sum, count) => sum + count, 0),
      100,
    );
  }),
);

it.effect("show widens back to the first item when the thread has fewer messages", () =>
  Effect.gen(function* () {
    const { tools, latest } = timelineTools([
      "user_message",
      ...Array.from({ length: 4 }, () => tail(150)).flat(),
    ]);

    const { messages } = yield* readLatestMessages(tools, threadId, 10);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(10),
    );
    assert.lengthOf(messages, 5);
  }),
);

it.effect("show returns a --messages count larger than one call can spread", () =>
  Effect.gen(function* () {
    const { tools, latest } = timelineTools(Array<string>(200_000).fill("assistant_message"));

    const { messages } = yield* readLatestMessages(tools, threadId, 200_000);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(200_000),
    );
  }),
);

it("titles from a long first line without splitting an emoji", () => {
  const title = titleFromMessage(`${"a".repeat(78)}😀 and the rest of a long first line`);
  assert.strictEqual(title, `${"a".repeat(78)}…`);
});

const git = Effect.fn("test.git")(function* (cwd: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(ChildProcess.make("git", args, { cwd }));
  assert.strictEqual(Number(exitCode), 0, `git ${args.join(" ")}`);
});

const commitAll = (cwd: string) =>
  Effect.andThen(
    git(cwd, ["add", "."]),
    git(cwd, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--quiet",
      "-m",
      "initial",
    ]),
  );

it.live("resolves a path inside a git worktree of the project's repository to that project", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-thread-worktree-" });
    const repo = path.join(root, "sample");
    const worktree = path.join(root, "worktrees", "sample", "weave-8ff64c24");
    const feature = path.join(root, "wt", "feature");
    const featureWorktree = path.join(root, "worktrees", "feature", "weave-1a2b3c4d");
    yield* fileSystem.makeDirectory(path.join(repo, "pkg"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(repo, "pkg", "index.ts"), "export {};\n");
    yield* git(repo, ["init", "--quiet", "-b", "main"]);
    yield* commitAll(repo);
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "weave/8ff64c24", worktree]);
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "feature", feature]);
    yield* git(feature, ["worktree", "add", "--quiet", "-b", "weave/1a2b3c4d", featureWorktree]);

    const project = (id: string, workspaceRoot: string) => ({
      id: ProjectId.make(id),
      title: path.basename(workspaceRoot),
      workspaceRoot,
    });
    const sample = project("project-sample", repo);
    const featureProject = project("project-feature", feature);
    const resolveFrom = (
      projects: ReadonlyArray<ReturnType<typeof project>>,
      workingDirectory: string,
      identifier = ".",
    ) =>
      resolveProject(
        scriptedTools({ weave_project_list: [{ projects, nextCursor: null }] }).tools,
        identifier,
      ).pipe(Effect.provideService(HostProcess.WorkingDirectory, workingDirectory));

    assert.deepStrictEqual(yield* resolveFrom([sample], worktree), sample);
    assert.deepStrictEqual(yield* resolveFrom([sample], path.join(worktree, "pkg")), sample);
    assert.deepStrictEqual(yield* resolveFrom([sample], worktree, "pkg/index.ts"), sample);
    assert.deepStrictEqual(yield* resolveFrom([featureProject], featureWorktree), featureProject);
    const ambiguous = yield* Effect.flip(resolveFrom([sample, featureProject], featureWorktree));
    assert.strictEqual(ambiguous._tag, "ThreadUsageError");
    assert.include(ambiguous.message, "sample (project-sample)");
    assert.include(ambiguous.message, "feature (project-feature)");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const channelToolDecoders = new Map(
  (["weave_channel_post", "weave_channel_alert", "weave_channel_read"] as const).map(
    (name) =>
      [
        name,
        Schema.decodeUnknownOption(
          Schema.toCodecJson(
            ThreadToolkit.tools[name].parametersSchema as Schema.Codec<unknown, unknown>,
          ),
          { onExcessProperty: "error" },
        ),
      ] as const,
  ),
);

it.live("channel post, list and read use the authenticated local MCP connection", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-channel-cli-" });
    const id = "00000000-0000-4000-8000-000000000002";
    const channel = {
      id,
      slug: "reports",
      name: "Reports",
      kind: "feed",
      unreadCount: 1,
      unacknowledgedCount: 1,
      unreadHasIssues: false,
      latestPostAt: null,
      settings: {
        unreadDot: "bell-and-list",
        notify: "never",
        historyDays: 90,
        raiseBell: false,
        mustAcknowledge: false,
      },
    };
    const post = {
      id: 1,
      channelId: id,
      title: "Inventory",
      body: "26 units",
      outcome: "ok",
      author: { kind: "user", id: "test" },
      createdAt: "2026-01-01T00:00:00.000Z",
      flagged: false,
      acknowledgedAt: null,
      acknowledgedBy: null,
    };
    const calls: Array<{ name: string; arguments: unknown }> = [];
    const server = yield* Effect.acquireRelease(
      Effect.callback<NodeHttp.Server>((resume) => {
        const fixture = NodeHttp.createServer(async (request, response) => {
          if (
            request.url !== "/mcp" ||
            request.headers.authorization !== "Bearer synthetic-token"
          ) {
            response.writeHead(401).end();
            return;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(chunk);
          const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (rpc.method === "notifications/initialized") {
            response.writeHead(202).end();
            return;
          }
          let result: unknown;
          if (rpc.method === "initialize") {
            result = {
              protocolVersion: "2025-06-18",
              capabilities: {},
              serverInfo: { name: "test", version: "1" },
            };
          } else {
            const decode = channelToolDecoders.get(rpc.params.name);
            if (!decode || !Option.isSome(decode(rpc.params.arguments))) {
              response.writeHead(200, { "content-type": "application/json" });
              response.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: rpc.id,
                  error: { code: -32602, message: "Invalid channel tool arguments" },
                }),
              );
              return;
            }
            calls.push(rpc.params);
            const structuredContent =
              rpc.params.name === "weave_channel_post" || rpc.params.name === "weave_channel_alert"
                ? post
                : rpc.params.arguments.name === undefined
                  ? { channels: frameChannelReports(JSON.stringify([channel]), "fixture") }
                  : {
                      reports: frameChannelReports(
                        JSON.stringify({
                          posts: [post],
                          nextCursor: rpc.params.arguments.before === undefined ? null : 8,
                        }),
                        "fixture",
                      ),
                    };
            result = { structuredContent };
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
        });
        fixture.listen(0, "127.0.0.1", () => resume(Effect.succeed(fixture)));
      }),
      (fixture) => Effect.sync(() => fixture.close()),
    );
    const address = server.address();
    if (address === null || typeof address === "string") return yield* Effect.die("No test port");
    const statePath = path.join(baseDir, "userdata", "server-runtime.json");
    yield* holdServerOwnershipLock(statePath);
    yield* persistServerRuntimeState({
      path: statePath,
      state: yield* makePersistedServerRuntimeState({
        config: { host: "127.0.0.1", devUrl: undefined },
        port: address.port,
      }),
    });
    const bodyFile = path.join(baseDir, "report.md");
    yield* fs.writeFileString(bodyFile, post.body);
    const run = Command.runWith(channelCommand, { version: "0.0.0" });
    yield* run([
      "post",
      "Reports",
      "--title",
      "Inventory",
      "--body-file",
      bodyFile,
      "--outcome",
      "ok",
      "--output=json",
      "--base-dir",
      baseDir,
    ]).pipe(Effect.provideService(HostProcess.Environment, { WEAVE_THREAD_ID: "thread:agent" }));
    assert.strictEqual(identities.at(-1), "local-cli:thread:thread:agent");
    yield* run(["list", "-o", "plain", "--base-dir", baseDir]);
    yield* run([
      "read",
      "Reports",
      "--limit",
      "1",
      "--flagged",
      "--output",
      "pretty",
      "--base-dir",
      baseDir,
    ]);
    const [created, slug, report] = yield* TestConsole.logLines;
    assert.include(created, '"title":"Inventory"');
    assert.strictEqual(slug, "reports");
    assert.strictEqual(report, "1  Inventory\n26 units");
    yield* run([
      "post",
      "Reports",
      "--title",
      "Pipe",
      "--body-file",
      "-",
      "--base-dir",
      baseDir,
    ]).pipe(
      Effect.provide(
        Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode("From stdin")) }),
      ),
    );
    yield* run([
      "post",
      "Alerts",
      "--title",
      "Build broken",
      "--priority",
      "P0",
      "--dedupe-key",
      "build",
      "--base-dir",
      baseDir,
    ]);
    yield* run([
      "read",
      "Reports",
      "--before",
      "10",
      "--post-id",
      "1",
      "-o",
      "json",
      "--base-dir",
      baseDir,
    ]);
    assert.strictEqual((yield* TestConsole.logLines).at(-1), '{"kind":"next","before":8}');
    yield* run(["list", "-o", "json", "--base-dir", baseDir]);
    assert.notInclude(String((yield* TestConsole.logLines).at(-1)), "unacknowledgedCount");
    const errorsBefore = (yield* TestConsole.errorLines).length;
    const largeBody = yield* run([
      "post",
      "Reports",
      "--title",
      "Bad",
      "--body",
      "x".repeat(16385),
      "--base-dir",
      baseDir,
    ]).pipe(Effect.flip);
    assert.strictEqual(largeBody._tag, "ThreadUsageError");
    assert.deepStrictEqual((yield* TestConsole.errorLines).slice(errorsBefore), [
      "Invalid channel post. Check the title, link, and 16 KiB body limit.",
    ]);
    for (const args of [
      ["post", "Reports", "--title", "Bad", "--body", "inline", "--body-file", bodyFile],
      ["post", "Reports", "--title", "Bad", "--guidance", "Injected"],
      ["list", "-o", "invalid"],
    ]) {
      yield* run([...args, "--base-dir", baseDir]).pipe(Effect.flip);
    }
    assert.deepStrictEqual(calls, [
      {
        name: "weave_channel_post",
        arguments: { name: "Reports", title: "Inventory", outcome: "ok", body: "26 units" },
      },
      { name: "weave_channel_read", arguments: {} },
      {
        name: "weave_channel_read",
        arguments: { name: "Reports", limit: 1, unacknowledged: false, flagged: true },
      },
      {
        name: "weave_channel_post",
        arguments: { name: "Reports", title: "Pipe", body: "From stdin" },
      },
      {
        name: "weave_channel_alert",
        arguments: {
          title: "Build broken",
          importance: "urgent",
          dedupeKey: "build",
          body: "",
        },
      },
      {
        name: "weave_channel_read",
        arguments: {
          name: "Reports",
          before: 10,
          postId: 1,
          unacknowledged: false,
          flagged: false,
        },
      },
      { name: "weave_channel_read", arguments: {} },
    ]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        TestConsole.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
      ),
    ),
  ),
);

it.effect("channel commands report a stopped server on stderr", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-channel-stopped-" });
    const run = Command.runWith(channelCommand, { version: "0.0.0" });
    for (const args of [["list"], ["read", "Reports"], ["post", "Reports", "--title", "Report"]]) {
      const failure = yield* run([...args, "--base-dir", baseDir]).pipe(Effect.flip);
      assert.strictEqual(failure._tag, "ThreadServerNotRunningError");
      assert.include(String((yield* TestConsole.errorLines).at(-1)), "No running Weavewing server");
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer, NodeCrypto.layer)),
  ),
);
