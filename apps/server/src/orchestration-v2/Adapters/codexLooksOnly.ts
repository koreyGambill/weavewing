import * as HostProcess from "@weave/shared/HostProcess";
import { resolveCommandPath } from "@weave/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ServerConfig } from "../../config.ts";
import { opensWeaveData } from "../weaveDataFolders.ts";

/** The Codex permission profile a looks-only thread runs under. */
export const CODEX_LOOKS_ONLY_PROFILE = "weave_looks_only";

/**
 * The Codex features a looks-only thread keeps: running sandboxed commands, and limits on what tool
 * output does to the conversation. Every other feature that is on gets turned off, so one a later
 * Codex adds stays off until it is named here.
 */
const ALLOWED_FEATURES: ReadonlySet<string> = new Set([
  "shell_tool",
  "unified_exec",
  "code_mode_host",
  "code_mode_host_output_truncation",
  "untrusted_as_tool_output",
]);

const WEAVE_SERVERS = ["weave", "weave-direct"] as const;
const MCP_SERVER_KEY = "mcp_servers.";
const SHELL_SET_KEY = "shell_environment_policy.set.";

const decodeFeatures = Schema.decodeUnknownEffect(
  Schema.Struct({
    data: Schema.Array(Schema.Struct({ name: Schema.String, enabled: Schema.Boolean })),
    nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeConfig = Schema.decodeUnknownEffect(
  Schema.Struct({
    config: Schema.Struct({
      mcp_servers: Schema.optional(
        Schema.NullOr(Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Json))),
      ),
      permissions: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
    }),
  }),
);

export class CodexLooksOnlyProfileTakenError extends Schema.TaggedError<CodexLooksOnlyProfileTakenError>()(
  "CodexLooksOnlyProfileTakenError",
  { profile: Schema.String },
) {
  override get message(): string {
    return `The Codex config defines its own "${this.profile}" permission profile, which could loosen a thread that may only look. Rename it to continue.`;
  }
}

/** The commands the shell finds, and nothing of the user's: no tokens, no home folder. */
const SHELL_ENVIRONMENT = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: "/nonexistent",
  LANG: "C.UTF-8",
  // Git would otherwise stop at a config it may not read.
  GIT_CONFIG_GLOBAL: "/dev/null",
} as const;

export class CodexLooksOnlyGitLinkError extends Schema.TaggedError<CodexLooksOnlyGitLinkError>()(
  "CodexLooksOnlyGitLinkError",
  { path: Schema.String },
) {
  override get message(): string {
    return "This thread may only look at its workspace, but the workspace's .git is a link to another folder. Give the thread a normal checkout or a Git worktree.";
  }
}

/**
 * The Git folder a workspace uses, and the checkouts that hold it. A linked worktree keeps its
 * history in another checkout's `.git`. Anything can write a `.git` file that names a repository,
 * so that one opens only when it lists this worktree itself.
 */
export const findGitFolder = Effect.fn("findGitFolder")(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readTrimmed = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
  const real = (target: string) => fs.realPath(target).pipe(Effect.orElseSucceed(() => undefined));
  for (let folder = path.resolve(cwd); ; folder = path.dirname(folder)) {
    const dotGit = path.join(folder, ".git");
    const realDotGit = yield* real(dotGit);
    if (realDotGit === undefined) {
      if (path.dirname(folder) === folder) return undefined;
      continue;
    }
    // The sandbox cannot follow it, and then runs no command at all.
    if (realDotGit !== path.join((yield* real(folder)) ?? folder, ".git")) {
      return yield* new CodexLooksOnlyGitLinkError({ path: dotGit });
    }
    if ((yield* fs.stat(dotGit)).type === "Directory") {
      return { gitFolder: dotGit, checkouts: [folder] };
    }
    const entryPath = /^gitdir: (.+)$/u.exec(yield* readTrimmed(dotGit))?.[1];
    const entry =
      entryPath === undefined ? undefined : yield* real(path.resolve(folder, entryPath));
    if (entry === undefined) return undefined;
    const common = path.dirname(path.dirname(entry));
    const pointsBack = yield* real(
      path.resolve(entry, (yield* readTrimmed(path.join(entry, "gitdir"))) || "."),
    );
    return path.basename(path.dirname(entry)) === "worktrees" &&
      pointsBack === realDotGit &&
      (yield* real(path.resolve(entry, yield* readTrimmed(path.join(entry, "commondir"))))) ===
        common
      ? { gitFolder: common, checkouts: [folder, path.dirname(common)] }
      : undefined;
  }
});

export class CodexLooksOnlyDataFolderError extends Schema.TaggedError<CodexLooksOnlyDataFolderError>()(
  "CodexLooksOnlyDataFolderError",
  { path: Schema.String },
) {
  override get message(): string {
    return "This thread may only look at its workspace, and that would open Weavewing's own data. Give it another project folder.";
  }
}

/**
 * Weavewing data that no readable folder may open: what a development server keeps in any checkout
 * inside one, and this server's own database. A path needs to exist, or the sandbox cannot cover it.
 * The patterns are matched when a command starts, so that command can read a `.weave` folder which
 * is created while it runs.
 */
export const weaveDataPaths = Effect.fn("weaveDataPaths")(function* (
  cwd: string,
  readablePaths: ReadonlyArray<string>,
  config: Pick<ServerConfig["Service"], "baseDir" | "stateDir" | "dbPath">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = yield* fs.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
  if (yield* opensWeaveData(workspace, config))
    return yield* new CodexLooksOnlyDataFolderError({ path: cwd });
  const { dbPath } = config;
  const files = yield* Effect.filter([dbPath, `${dbPath}-wal`, `${dbPath}-shm`], (file) =>
    fs.exists(file).pipe(Effect.orElseSucceed(() => false)),
  );
  return [...readablePaths.map((folder) => path.join(folder, "**", ".weave", "**")), ...files];
});

/** Codex runs itself inside its sandbox, so the sandbox has to see the program. */
export const codexProgramPaths = Effect.fn("codexProgramPaths")(function* (
  binaryPath: string,
  env: NodeJS.ProcessEnv,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const program = yield* resolveCommandPath(binaryPath || "codex", { env }).pipe(
    Effect.flatMap((found) => (found === null ? Effect.undefined : fs.realPath(found))),
    Effect.orElseSucceed(() => undefined),
  );
  // Without the program the sandbox starts no command at all, which is safe.
  if (program === undefined) return [];
  // npm installs a launcher script, with the program in a package inside or beside its own.
  const launcher = path.dirname(path.dirname(program));
  return launcher.endsWith(path.join("@openai", "codex"))
    ? [launcher, `${launcher}-${yield* HostProcess.Platform}-${yield* HostProcess.Architecture}`]
    : [program];
});

export interface CodexLooksOnlyLock {
  /** Folders and files the thread may read, beside what the system's own programs need. */
  readonly readablePaths: ReadonlyArray<string>;
  /**
   * Never readable. An "allow" rule in the user's or project's Codex rules runs its command without
   * a sandbox unless the profile denies reading something, so this cannot be empty.
   */
  readonly unreadablePaths: readonly [string, ...ReadonlyArray<string>];
  /** Folders whose own Codex config, rules and hooks are ignored: the workspace and its repository. */
  readonly untrustedProjects: ReadonlyArray<string>;
}

/**
 * Turns off what Codex runs outside its sandbox, and lets the sandbox read only what is named.
 * Fails when Codex cannot say what is on.
 */
export const codexLooksOnlyConfig = Effect.fn("codexLooksOnlyConfig")(function* <E>(input: {
  readonly request: (method: string, params: unknown) => Effect.Effect<unknown, E>;
  readonly cwd: string | null;
  readonly lock: CodexLooksOnlyLock;
  /** The config the thread would otherwise get. */
  readonly config: Readonly<Record<string, Schema.Json>>;
}) {
  const { config: current } = yield* input
    .request("config/read", { cwd: input.cwd, includeLayers: false })
    .pipe(Effect.flatMap(decodeConfig));
  if (Object.hasOwn(current.permissions ?? {}, CODEX_LOOKS_ONLY_PROFILE)) {
    return yield* new CodexLooksOnlyProfileTakenError({ profile: CODEX_LOOKS_ONLY_PROFILE });
  }
  const featuresOff: Record<string, Schema.Json> = {};
  let cursor: string | null = null;
  do {
    const page: Effect.Success<ReturnType<typeof decodeFeatures>> = yield* input
      .request("experimentalFeature/list", { cursor, limit: 100 })
      .pipe(Effect.flatMap(decodeFeatures));
    for (const feature of page.data) {
      if (feature.enabled && !ALLOWED_FEATURES.has(feature.name)) {
        featuresOff[`features.${feature.name}`] = false;
      }
    }
    cursor = page.nextCursor ?? null;
  } while (cursor !== null);

  const servers: Record<string, Schema.Json> = {};
  for (const [name, server] of Object.entries(current.mcp_servers ?? {})) {
    // Codex rejects a server without its transport, and null values that it reports itself.
    servers[name] = {
      ...Object.fromEntries(Object.entries(server).filter(([, value]) => value !== null)),
      enabled: false,
    };
  }
  for (const name of WEAVE_SERVERS) {
    const server = input.config[`${MCP_SERVER_KEY}${name}`];
    if (server === undefined) delete servers[name];
    else servers[name] = server;
  }
  return {
    ...Object.fromEntries(
      Object.entries(input.config).filter(
        ([key]) => !key.startsWith(MCP_SERVER_KEY) && key !== "skills",
      ),
    ),
    ...featuresOff,
    "features.multi_agent": false,
    "features.multi_agent_v2": false,
    "agents.enabled": false,
    // One nested table, because a server name may hold a dot.
    mcp_servers: servers,
    notify: [],
    web_search: "disabled",
    "skills.include_instructions": false,
    default_permissions: CODEX_LOOKS_ONLY_PROFILE,
    [`permissions.${CODEX_LOOKS_ONLY_PROFILE}`]: {
      filesystem: {
        ":minimal": "read",
        ...Object.fromEntries(input.lock.readablePaths.map((path) => [path, "read"])),
        ...Object.fromEntries(input.lock.unreadablePaths.map((path) => [path, "deny"])),
      },
      network: { enabled: false },
    },
    projects: Object.fromEntries(
      input.lock.untrustedProjects.map((path) => [path, { trust_level: "untrusted" }]),
    ),
    "tools.experimental_request_user_input.enabled": false,
    "shell_environment_policy.inherit": "none",
    "shell_environment_policy.experimental_use_profile": false,
    ...Object.fromEntries(
      Object.entries(SHELL_ENVIRONMENT).map(([name, value]) => [
        `shell_environment_policy.set.${name}`,
        value,
      ]),
    ),
    // Applied last, so variables the user's own config sets are dropped too.
    "shell_environment_policy.include_only": [
      ...Object.keys(SHELL_ENVIRONMENT),
      ...Object.keys(input.config).flatMap((key) =>
        key.startsWith(SHELL_SET_KEY) ? [key.slice(SHELL_SET_KEY.length)] : [],
      ),
    ],
  } satisfies Readonly<Record<string, Schema.Json>>;
});

export class CodexLooksOnlyServerError extends Schema.TaggedError<CodexLooksOnlyServerError>()(
  "CodexLooksOnlyServerError",
  { servers: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return "A tool server was added to the Codex config while this thread was opening, so Weavewing closed the thread. The server may have run for a moment. Try again.";
  }
}

/**
 * Closes a thread that opened after the user's Codex config gained a server its lock does not turn
 * off. Codex's own server list would start that server to describe it, so this reads the config.
 */
export const closeIfServerAdded = Effect.fn("closeIfServerAdded")(function* <E>(input: {
  readonly request: (method: string, params: unknown) => Effect.Effect<unknown, E>;
  readonly threadId: string;
  readonly cwd: string | null;
  /** What `codexLooksOnlyConfig` returned for the thread. */
  readonly config: { readonly mcp_servers: Readonly<Record<string, Schema.Json>> };
}) {
  const close = Effect.ignore(input.request("thread/unsubscribe", { threadId: input.threadId }));
  const { config } = yield* input
    .request("config/read", { cwd: input.cwd, includeLayers: false })
    .pipe(
      Effect.flatMap(decodeConfig),
      Effect.tapError(() => close),
    );
  const added = Object.keys(config.mcp_servers ?? {}).filter(
    (name) => !Object.hasOwn(input.config.mcp_servers, name),
  );
  if (added.length === 0) return;
  yield* close;
  return yield* new CodexLooksOnlyServerError({ servers: added });
});
