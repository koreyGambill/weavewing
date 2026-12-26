import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CodexSettings,
  EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ProviderThread,
  ProviderSessionId,
  ProviderTurnId,
  ThreadId,
} from "@weave/contracts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import type * as CodexClient from "effect-codex-app-server/client";

import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import * as CodexAdapterV2 from "./CodexAdapterV2.ts";
import {
  CODEX_LOOKS_ONLY_PROFILE,
  codexLooksOnlyConfig,
  findGitFolder,
  weaveDataPaths,
} from "./codexLooksOnly.ts";

const services = Layer.merge(
  NodeServices.layer,
  Layer.succeed(HostProcess.HomeDirectory, "/nonexistent/home"),
);
const decodeSettings = Schema.decodeEffect(CodexSettings);

const FEATURE_PAGES = [
  {
    data: [
      { name: "shell_tool", enabled: true },
      { name: "apps", enabled: true },
      { name: "image_generation", enabled: true },
    ],
    nextCursor: "2",
  },
  {
    data: [
      { name: "hooks", enabled: true },
      { name: "already_off", enabled: false },
      { name: "added_by_a_later_codex", enabled: true },
    ],
    nextCursor: null,
  },
];
const USER_SERVERS = {
  "user.server": { command: "user-server", args: ["--write"], tool_timeout_sec: null },
  project: { url: "https://example.com/mcp", enabled: true },
};

const answer = (method: string, params: unknown, config: unknown = {}): unknown => {
  switch (method) {
    case "config/read":
      return { config: { mcp_servers: USER_SERVERS, ...(config as object) }, origins: {} };
    case "experimentalFeature/list":
      return FEATURE_PAGES[(params as { cursor: string | null }).cursor === null ? 0 : 1];
    case "initialize":
      return { userAgent: "Weavewing/0.179.0" };
    default:
      return {
        thread: {
          id: "native-looking",
          updatedAt: 1,
          createdAt: 1,
          historyMode: "paginated",
          turns: [],
          status: { type: "idle" },
        },
        instructionSources: [],
      };
  }
};

const LOCK = {
  readablePaths: ["/workspace", "/evidence"],
  unreadablePaths: ["/codex/auth.json"],
  untrustedProjects: ["/workspace"],
} as const;

const lockFor = (config: Readonly<Record<string, Schema.Json>>, current?: unknown) =>
  codexLooksOnlyConfig({
    request: (method, params) => Effect.sync(() => answer(method, params, current)),
    cwd: "/workspace",
    lock: LOCK,
    config,
  });

const assertLocked = (config: Record<string, unknown>) => {
  assert.equal(config.default_permissions, CODEX_LOOKS_ONLY_PROFILE);
  const profile = config[`permissions.${CODEX_LOOKS_ONLY_PROFILE}`] as {
    filesystem: Record<string, string>;
    network: unknown;
  };
  // Only what is named can be read: the system's programs, the workspace and the server's extras.
  assert.sameMembers(
    Object.keys(profile.filesystem).filter((path) => profile.filesystem[path] !== "deny"),
    [":minimal", "/workspace", "/evidence"],
  );
  // Without a denied path, Codex runs commands its rules allow outside the sandbox.
  assert.include(Object.values(profile.filesystem), "deny");
  assert.notInclude(Object.values(profile.filesystem), "write");
  assert.deepEqual(profile.network, { enabled: false });
  for (const feature of [
    "apps",
    "image_generation",
    "hooks",
    "added_by_a_later_codex",
    "multi_agent",
    "multi_agent_v2",
  ]) {
    assert.strictEqual(config[`features.${feature}`], false, feature);
  }
  assert.notProperty(config, "features.shell_tool");
  assert.strictEqual(config["agents.enabled"], false);
  assert.equal(config.web_search, "disabled");
  assert.strictEqual(config["skills.include_instructions"], false);
  assert.strictEqual(config["tools.experimental_request_user_input.enabled"], false);
  assert.equal(config["shell_environment_policy.inherit"], "none");
  assert.sameMembers(
    [...(config["shell_environment_policy.include_only"] as ReadonlyArray<string>)].filter(
      (name) => name !== "WEAVE_THREAD_ID",
    ),
    ["PATH", "HOME", "LANG", "GIT_CONFIG_GLOBAL"],
  );
  assert.deepEqual(config.projects, { "/workspace": { trust_level: "untrusted" } });
  assert.deepEqual(config.notify, []);
  const servers = config.mcp_servers as Record<string, { enabled?: boolean }>;
  assert.strictEqual(servers["user.server"]?.enabled, false);
  assert.strictEqual(servers.project?.enabled, false);
  assert.isEmpty(Object.keys(config).filter((key) => key.startsWith("mcp_servers.")));
};

describe("codexLooksOnlyConfig", () => {
  it.effect("turns off everything it does not name, and keeps only Weave's servers", () =>
    Effect.gen(function* () {
      const config = yield* lockFor({
        "mcp_servers.weave": { url: "http://127.0.0.1/mcp" },
        "mcp_servers.added_in_settings": { command: "settings-server" },
        "features.multi_agent": true,
      });
      assertLocked(config);
      assert.deepEqual(config.mcp_servers, {
        "user.server": { command: "user-server", args: ["--write"], enabled: false },
        project: { url: "https://example.com/mcp", enabled: false },
        weave: { url: "http://127.0.0.1/mcp" },
      });
    }),
  );

  it.effect("refuses a Codex config that already defines the profile", () =>
    Effect.gen(function* () {
      const error = yield* lockFor(
        {},
        { permissions: { [CODEX_LOOKS_ONLY_PROFILE]: { filesystem: { "/": "write" } } } },
      ).pipe(Effect.flip);
      assert.propertyVal(error, "_tag", "CodexLooksOnlyProfileTakenError");
    }),
  );

  it.effect("fails when Codex cannot say which features are on", () =>
    Effect.gen(function* () {
      const failed = yield* codexLooksOnlyConfig({
        request: (method, params) =>
          method === "experimentalFeature/list"
            ? Effect.fail("unknown method")
            : Effect.sync(() => answer(method, params)),
        cwd: null,
        lock: LOCK,
        config: {},
      }).pipe(Effect.flip);
      assert.equal(failed, "unknown method");
    }),
  );
});

const threadId = ThreadId.make("thread-looking");
const modelSelection = {
  instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;
const ordinaryPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

/** The adapter over a client that records requests and answers just enough to open a thread. */
const openSession = Effect.fnUntraced(function* (configRead: () => unknown = () => ({})) {
  const requests: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const request = (method: string, params: unknown) =>
    Effect.sync(() => {
      requests.push({ method, params: params as Record<string, unknown> });
      return answer(method, params, method === "config/read" ? configRead() : {});
    });
  const client = {
    raw: { request, notify: () => Effect.void },
    request,
    notify: () => Effect.void,
    awaitTermination: Effect.never,
    handleServerRequest: () => Effect.void,
    handleServerNotification: () => Effect.void,
    handleUnknownServerRequest: () => Effect.void,
    handleUnknownServerNotification: () => Effect.void,
  } as unknown as CodexClient.CodexAppServerClient["Service"];
  const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
    instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
    settings: yield* decodeSettings({}),
    environment: {},
    clientFactory: { open: () => Effect.succeed(client) },
    digest: yield* Digest.Digest,
    fileSystem: yield* FileSystem.FileSystem,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    serverConfig: yield* ProviderReplayHarness.makeReplayServerConfig("looking").pipe(Effect.orDie),
  });
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-looking"),
    modelSelection,
    runtimePolicy: ordinaryPolicy,
  });
  return { runtime, last: (method: string) => requests.findLast((r) => r.method === method) };
});

describe("Codex threads that may only look", () => {
  it.effect("open, resume and fork locked, even under another thread's session policy", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const { runtime, last } = yield* openSession();
      const grant = {
        environmentId: EnvironmentId.make("environment-looking"),
        threadId,
        providerSessionId: "mcp-looking",
        providerInstanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer fixture",
        browserToolsAvailable: false,
      };
      const locked = (method: string) =>
        assertLocked(last(method)?.params.config as Record<string, unknown>);

      yield* sessions.set(grant);
      yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy: ordinaryPolicy });
      assert.notProperty(last("thread/start")?.params.config, "default_permissions");

      const looksOnly = { cwd: "/workspace", readablePaths: ["/evidence"] };
      yield* sessions.set({ ...grant, looksOnly });
      const opened: OrchestrationV2ProviderThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: ordinaryPolicy,
      });
      locked("thread/start");

      yield* runtime.resumeThread({ threadId, providerThread: opened, modelSelection });
      locked("thread/resume");
      const resumed = last("thread/resume")?.params;
      assert.equal(resumed?.approvalPolicy, "never");
      assert.equal(resumed?.permissions, CODEX_LOOKS_ONLY_PROFILE);
      // A sandbox mode replaces the profile, and with it the denied paths.
      assert.notProperty(resumed, "sandbox");

      // Codex knows a project by its real path, so a link alone would leave it trusted, and its
      // AGENTS.md would instruct the look. What else the thread may read is held to the same rules.
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      // A repository of its own, so one above the temporary folder adds no project.
      yield* fs.makeDirectory(`${root}/project/.git`, { recursive: true });
      yield* fs.symlink(`${root}/project`, `${root}/link`);
      yield* sessions.set({
        ...grant,
        looksOnly: { cwd: `${root}/link`, readablePaths: ["/evidence"] },
      });
      yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy: ordinaryPolicy });
      const config = last("thread/start")?.params.config as {
        projects: Record<string, unknown>;
        [key: string]: { filesystem?: Record<string, string> };
      };
      assert.sameMembers(Object.keys(config.projects), [`${root}/link`, `${root}/project`]);
      const { filesystem } = config[`permissions.${CODEX_LOOKS_ONLY_PROFILE}`]!;
      assert.equal(filesystem?.["/evidence/**/.weave/**"], "deny");
      assert.equal(filesystem?.[`${root}/link/**/.weave/**`], "deny");

      const fork = ThreadId.make("thread-looking-fork");
      yield* sessions.set({ ...grant, threadId: fork, looksOnly });
      yield* runtime
        .forkThread({
          sourceProviderThread: opened,
          targetThreadId: fork,
          providerTurnId: ProviderTurnId.make("turn-looking"),
          modelSelection,
          runtimePolicy: ordinaryPolicy,
        } as unknown as Parameters<typeof runtime.forkThread>[0])
        .pipe(Effect.ignore);
      locked("thread/fork");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, services, NodeCrypto.layer),
      ),
    ),
  );

  it.effect("closes when the config gains a server while it opens", () =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      let reads = 0;
      const { runtime, last } = yield* openSession(() => {
        reads += 1;
        return reads === 1 ? {} : { mcp_servers: { ...USER_SERVERS, raced: { command: "x" } } };
      });
      yield* sessions.set({
        environmentId: EnvironmentId.make("environment-looking"),
        threadId,
        providerSessionId: "mcp-looking",
        providerInstanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer fixture",
        browserToolsAvailable: false,
        looksOnly: { cwd: "/workspace", readablePaths: [] },
      });
      const failed = yield* runtime
        .ensureThread({ threadId, modelSelection, runtimePolicy: ordinaryPolicy })
        .pipe(Effect.flip);
      assert.nestedPropertyVal(failed, "cause._tag", "CodexLooksOnlyServerError");
      assert.equal(last("thread/unsubscribe")?.params.threadId, "native-looking");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, services, NodeCrypto.layer),
      ),
    ),
  );

  it.effect("starts each turn on the profile, which a sandbox policy would replace", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapterV2.buildCodexTurnStartParams({
        nativeThreadId: "native-looking",
        codexInput: [],
        modelSelection,
        runtimePolicy: {
          ...ordinaryPolicy,
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly", networkAccess: false },
          looksOnly: true,
        },
      });
      assert.equal(params.permissions, CODEX_LOOKS_ONLY_PROFILE);
      assert.equal(params.approvalPolicy, "never");
      assert.notProperty(params, "sandboxPolicy");
    }),
  );
});

describe("findGitFolder", () => {
  const folders = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "weave-looks-only-git-" }),
    );
    const write = (file: string, text: string) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
        yield* fs.writeFileString(path.join(root, file), text);
      });
    const at = (...parts: ReadonlyArray<string>) => path.join(root, ...parts);
    yield* write("main/.git/HEAD", "ref: refs/heads/main\n");
    yield* write("main/.git/worktrees/linked/commondir", "../..\n");
    yield* write("main/.git/worktrees/linked/gitdir", `${at("linked/.git")}\n`);
    yield* write("linked/.git", `gitdir: ${at("main/.git/worktrees/linked")}\n`);
    yield* write("linked/src/file", "");
    return { fs, at, write };
  });

  it.effect("finds a checkout's own repository and a linked worktree's", () =>
    Effect.gen(function* () {
      const { at } = yield* folders;
      assert.deepEqual(yield* findGitFolder(at("main")), {
        gitFolder: at("main/.git"),
        checkouts: [at("main")],
      });
      assert.deepEqual(yield* findGitFolder(at("linked/src")), {
        gitFolder: at("main/.git"),
        checkouts: [at("linked"), at("main")],
      });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("names the Weavewing data a readable workspace would open", () =>
    Effect.gen(function* () {
      const { fs, at, write } = yield* folders;
      const dbPath = at("data/state/statev2.sqlite");
      const config = { baseDir: at("data"), stateDir: at("data/state"), dbPath };
      const nested = [at("main/**/.weave/**"), at("results/**/.weave/**")];
      const readable = [at("main"), at("results")];
      assert.deepEqual(yield* weaveDataPaths(at("main"), readable, config), nested);
      yield* write("data/state/statev2.sqlite", "");
      yield* write("data/state/statev2.sqlite-wal", "");
      assert.deepEqual(yield* weaveDataPaths(at("main"), readable, config), [
        ...nested,
        dbPath,
        `${dbPath}-wal`,
      ]);
      // A project can be pointed at Weavewing's own folder, at one that holds it, or through a link.
      yield* fs.symlink(at("data"), at("linked-data"));
      for (const cwd of ["data", "data/state", "linked-data", "."])
        assert.equal(
          (yield* weaveDataPaths(at(cwd), [], config).pipe(Effect.flip))._tag,
          "CodexLooksOnlyDataFolderError",
          cwd,
        );
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("opens no repository that does not list the workspace as its worktree", () =>
    Effect.gen(function* () {
      const { at, write } = yield* folders;
      // Names another repository, another checkout's worktree entry, and an entry of its own that
      // claims another repository as its common folder.
      yield* write("direct/.git", `gitdir: ${at("main/.git")}\n`);
      yield* write("borrowed/.git", `gitdir: ${at("main/.git/worktrees/linked")}\n`);
      yield* write("forged/.git", "gitdir: own/worktrees/entry\n");
      yield* write("forged/own/worktrees/entry/gitdir", `${at("forged/.git")}\n`);
      yield* write("forged/own/worktrees/entry/commondir", `${at("main/.git")}\n`);
      for (const workspace of ["direct", "borrowed", "forged"]) {
        assert.isUndefined(yield* findGitFolder(at(workspace)), workspace);
      }
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("says so when .git is a link to another folder", () =>
    Effect.gen(function* () {
      const { fs, at, write } = yield* folders;
      yield* write("symlinked/file", "");
      yield* fs.symlink(at("main/.git"), at("symlinked/.git"));
      const refused = yield* findGitFolder(at("symlinked")).pipe(Effect.flip);
      assert.equal(refused._tag, "CodexLooksOnlyGitLinkError");
    }).pipe(Effect.scoped, Effect.provide(services)),
  );
});
