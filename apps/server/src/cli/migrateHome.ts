// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's copy has no filter, and a home holds sockets that cannot be copied.
import * as NodeFSP from "node:fs/promises";

import * as HostProcess from "@weave/shared/HostProcess";
import { LEGACY_HOME_DIR_NAME, WEAVE_HOME_DIR_NAME } from "@weave/shared/weaveHome";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";

/** Thread worktrees stay where they are: the database and each repository's git metadata hold their absolute paths. */
const LEFT_IN_PLACE = new Set(["worktrees"]);
const DEV_STATE_PLACEHOLDER_URL = new URL("http://localhost");

export class MigrateHomeSourceMissingError extends Schema.TaggedError<MigrateHomeSourceMissingError>()(
  "MigrateHomeSourceMissingError",
  { from: Schema.String },
) {
  override get message(): string {
    return `Nothing to migrate: ${this.from} does not exist.`;
  }
}

export class MigrateHomeTargetExistsError extends Schema.TaggedError<MigrateHomeTargetExistsError>()(
  "MigrateHomeTargetExistsError",
  { to: Schema.String },
) {
  override get message(): string {
    return `${this.to} already exists and is not empty, so nothing was copied. Move it aside first if you want to migrate again.`;
  }
}

export class MigrateHomeServerRunningError extends Schema.TaggedError<MigrateHomeServerRunningError>()(
  "MigrateHomeServerRunningError",
  { from: Schema.String, pid: Schema.Number },
) {
  override get message(): string {
    return `A Weavewing server (pid ${this.pid}) is using ${this.from}. Quit the desktop app and run \`weavewing service stop\` if a service runs, then migrate again.`;
  }
}

export class MigrateHomeCopyError extends Schema.TaggedError<MigrateHomeCopyError>()(
  "MigrateHomeCopyError",
  { from: Schema.String, to: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not copy ${this.from} to ${this.to}. ${this.from} is unchanged.`;
  }
}

const liveServerPid = Effect.fn("migrateHome.liveServerPid")(function* (home: string) {
  for (const devUrl of [undefined, DEV_STATE_PLACEHOLDER_URL]) {
    const paths = yield* ServerConfig.deriveServerPaths(home, devUrl);
    const state = yield* readPersistedServerRuntimeState(paths.serverRuntimeStatePath).pipe(
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isSome(state) && isProcessAlive(state.value.pid))
      return Option.some(state.value.pid);
  }
  return Option.none<number>();
});

/**
 * Copies a home from before the rename into the new one. The source is only read, so an
 * upstream install sharing it keeps working, and the new home appears in one rename.
 */
export const migrateHome = Effect.fn("migrateHome")(function* (input: {
  readonly from: string;
  readonly to: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { from, to } = input;

  if (!(yield* fs.exists(from).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* new MigrateHomeSourceMissingError({ from });
  }
  if (yield* fs.exists(to).pipe(Effect.orElseSucceed(() => false))) {
    const entries = yield* fs.readDirectory(to).pipe(Effect.orElseSucceed(() => ["?"]));
    if (entries.length > 0) return yield* new MigrateHomeTargetExistsError({ to });
  }
  const pid = yield* liveServerPid(from);
  if (Option.isSome(pid)) return yield* new MigrateHomeServerRunningError({ from, pid: pid.value });

  const staging = `${to}.migrating-${process.pid}`;
  const topLevel = yield* fs
    .readDirectory(from)
    .pipe(Effect.mapError((cause) => new MigrateHomeCopyError({ from, to, cause })));
  const copied = topLevel.filter((entry) => !LEFT_IN_PLACE.has(entry));
  yield* Effect.tryPromise({
    try: async () => {
      await NodeFSP.mkdir(staging, { recursive: true });
      for (const entry of copied) {
        await NodeFSP.cp(path.join(from, entry), path.join(staging, entry), {
          recursive: true,
          errorOnExist: true,
          force: false,
          preserveTimestamps: true,
          verbatimSymlinks: true,
          // Sockets and pipes belong to running processes and cannot be copied.
          filter: async (source) => {
            const stat = await NodeFSP.lstat(source);
            return !stat.isSocket() && !stat.isFIFO();
          },
        });
      }
      await NodeFSP.rm(to, { recursive: true, force: true });
      await NodeFSP.rename(staging, to);
    },
    catch: (cause) => new MigrateHomeCopyError({ from, to, cause }),
  }).pipe(
    Effect.onError(() =>
      Effect.promise(() => NodeFSP.rm(staging, { recursive: true, force: true })).pipe(
        Effect.ignore,
      ),
    ),
  );
  return { copied, leftInPlace: topLevel.filter((entry) => LEFT_IN_PLACE.has(entry)) };
});

const fromFlag = Flag.String("from").pipe(
  Flag.withDescription(`The home to copy from (default: ~/${LEGACY_HOME_DIR_NAME}).`),
  Flag.optional,
);
const toFlag = Flag.String("to").pipe(
  Flag.withDescription(`The home to create (default: ~/${WEAVE_HOME_DIR_NAME}).`),
  Flag.optional,
);

export const migrateHomeCommand = Command.make("migrate-home", { from: fromFlag, to: toFlag }).pipe(
  Command.withDescription(
    `Copy a home from before the Weave rename (~/${LEGACY_HOME_DIR_NAME}) to ~/${WEAVE_HOME_DIR_NAME}. Stop Weavewing first. The old home is left as it was.`,
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const home = yield* HostProcess.HomeDirectory;
      const resolve = (raw: Option.Option<string>, fallback: string) =>
        Option.match(raw, {
          onNone: () => Effect.succeed(path.join(home, fallback)),
          onSome: (value) => Effect.map(expandHomePath(value.trim()), (p) => path.resolve(p)),
        });
      const from = yield* resolve(flags.from, LEGACY_HOME_DIR_NAME);
      const to = yield* resolve(flags.to, WEAVE_HOME_DIR_NAME);
      const result = yield* migrateHome({ from, to });
      const env = yield* HostProcess.Environment;
      const lines = [
        `Copied ${from} to ${to} (${result.copied.length} entries).`,
        ...(result.leftInPlace.length > 0
          ? [
              `Left ${result.leftInPlace.join(", ")} in ${from}: existing threads keep using those paths. New worktrees go to ${to}.`,
            ]
          : []),
        result.leftInPlace.length > 0
          ? `${from} is unchanged. Keep it while any thread still works in its worktrees, and while another app such as upstream T3 Code uses it.`
          : `${from} is unchanged. Delete it yourself once Weavewing works from ${to}, unless another app such as upstream T3 Code still uses it.`,
        ...(env.WEAVE_HOME !== undefined || env.T3CODE_HOME !== undefined
          ? [
              "WEAVE_HOME or T3CODE_HOME is set and overrides the default home. Point it at the new home or unset it.",
            ]
          : []),
        "If a background service is installed, run `weavewing service install` again so it uses the new home.",
      ];
      yield* Console.log(`${lines.join("\n")}\n`);
    }),
  ),
);
