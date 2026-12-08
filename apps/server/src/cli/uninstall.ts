// @effect-diagnostics nodeBuiltinImport:off
// Windows cleanup must outlive this executable to delete its directory; scoped ChildProcess kills children on exit.
import * as NodeChildProcess from "node:child_process";

import * as HostProcess from "@weave/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag, Prompt } from "effect/cli";

import * as BootService from "../cloud/bootService.ts";
import {
  findPosixLaunchers,
  findWindowsShims,
  generatedWindowsShimTarget,
  isVersionExecutable,
  pinnedRuntimeVersionsDir,
  recordsOwnRelease,
  readPosixLauncherTarget,
  resolveLauncherPath,
} from "../cloud/pinnedRuntime.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as CliService from "./service.ts";

export class CliUninstallError extends Schema.TaggedError<CliUninstallError>()(
  "CliUninstallError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface UninstallPlan {
  readonly service: boolean;
  readonly otherHomeService: string | undefined;
  readonly owned: OwnedRuntimes;
  readonly launchers: ReadonlyArray<string>;
  /** Folders to delete: the whole runtime folder, or only this install's runtimes in it. */
  readonly removals: ReadonlyArray<string>;
  readonly userdataDir: string;
}

/**
 * The runtimes uninstall may remove: the private store, and legacy runtimes that record this
 * repository's release. Anything else in the legacy store may be upstream T3 Code's in a shared
 * home, so it stays, along with any launcher into it.
 */
export interface OwnedRuntimes {
  readonly runtimeDir: string;
  /** Private store first, in this home's spelling and its real path. */
  readonly privateDirs: ReadonlyArray<string>;
  readonly ownLegacy: ReadonlyArray<string>;
  readonly otherLegacy: ReadonlyArray<string>;
}

export const findOwnedRuntimes = Effect.fn("cli.uninstall.find_owned_runtimes")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = (dir: string) => fs.realPath(dir).pipe(Effect.orElseSucceed(() => dir));
  const privateDir = pinnedRuntimeVersionsDir(path, baseDir, "private");
  const legacyDir = pinnedRuntimeVersionsDir(path, baseDir, "legacy");
  const ownLegacy: Array<string> = [];
  const otherLegacy: Array<string> = [];
  for (const entry of yield* fs.readDirectory(legacyDir).pipe(Effect.orElseSucceed(() => []))) {
    const dir = path.join(legacyDir, entry);
    if (yield* recordsOwnRelease(dir, entry)) ownLegacy.push(dir);
    else otherLegacy.push(dir);
  }
  return {
    runtimeDir: path.dirname(privateDir),
    privateDirs: [privateDir, yield* real(privateDir)],
    ownLegacy: [...ownLegacy, ...(yield* Effect.forEach(ownLegacy, real))],
    otherLegacy,
  } satisfies OwnedRuntimes;
});

/** Whether `target` is the executable of a runtime uninstall may remove. */
const isOwnedTarget = (path: Path.Path, owned: OwnedRuntimes, target: string) =>
  owned.privateDirs.some((dir) => isVersionExecutable(path, dir, target)) ||
  owned.ownLegacy.some(
    (dir) =>
      isVersionExecutable(path, path.dirname(dir), target) &&
      path.resolve(path.dirname(target)) === path.resolve(dir),
  );

/** The launchers this process may have started from, `weavewing` or `t3`, into a runtime it owns. */
export const findOwnedLaunchers = Effect.fn("cli.uninstall.find_launchers")(function* (input: {
  readonly launchedAs: string | undefined;
  readonly owned: OwnedRuntimes;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  if (input.launchedAs === undefined) return [];
  if (platform === "win32") {
    const owned: Array<string> = [];
    for (const shimPath of yield* findWindowsShims(input.launchedAs)) {
      const contents = yield* fs.readFileString(shimPath).pipe(Effect.option);
      const target = Option.isSome(contents)
        ? generatedWindowsShimTarget(contents.value)
        : undefined;
      if (target !== undefined && isOwnedTarget(path, input.owned, target)) owned.push(shimPath);
    }
    return owned;
  }
  const executable = yield* fs
    .realPath(input.launchedAs)
    .pipe(Effect.orElseSucceed(() => input.launchedAs!));
  if (!isOwnedTarget(path, input.owned, executable)) return [];
  return yield* findPosixLaunchers({
    launchedAs: input.launchedAs,
    versionsDir: path.dirname(path.dirname(executable)),
  });
});

/** Whether `launcher` is a link, unedited launcher script, or unedited `.cmd` shim into a runtime this install owns. */
const ownsLauncher = Effect.fn("cli.uninstall.owns_launcher")(function* (
  launcher: string,
  owned: OwnedRuntimes,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  // The link's own text keeps a pruned (dangling) target; the real path sees through a
  // symlinked Weave home.
  const targets =
    platform === "win32"
      ? [
          yield* fs.readFileString(launcher).pipe(
            Effect.map(generatedWindowsShimTarget),
            Effect.orElseSucceed(() => undefined),
          ),
        ]
      : [
          yield* fs.readLink(launcher).pipe(
            Effect.map((link) => path.resolve(path.dirname(launcher), link)),
            Effect.orElseSucceed(() => undefined),
          ),
          yield* fs.realPath(launcher).pipe(Effect.orElseSucceed(() => undefined)),
          yield* readPosixLauncherTarget(launcher),
        ];
  return targets.some((target) => target !== undefined && isOwnedTarget(path, owned, target));
});

/**
 * Launchers recorded in `runtime/launchers` by the install scripts and `install` that still
 * point into a runtime this install owns. npx can run a different version than the installed
 * one, so the launcher this process started from does not always name them.
 */
export const findRecordedLaunchers = Effect.fn("cli.uninstall.find_recorded_launchers")(function* (
  owned: OwnedRuntimes,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const recorded = yield* fs
    .readFileString(path.join(owned.runtimeDir, "launchers"))
    .pipe(Effect.orElseSucceed(() => ""));
  const launchers: Array<string> = [];
  for (const launcher of recorded.split(/\r?\n/).filter(Boolean)) {
    if (yield* ownsLauncher(launcher, owned)) launchers.push(launcher);
  }
  return launchers;
});

// cmd.exe needs verbatim quoting and a literal path, with delayed expansion disabled.
export function spawnWindowsRemoval(comspec: string, dir: string) {
  return NodeChildProcess.spawn(
    comspec,
    [
      "/d",
      "/v:off",
      "/s",
      "/c",
      '"ping -n 3 127.0.0.1 >nul & rmdir /s /q "%WEAVE_UNINSTALL_RUNTIME%""',
    ],
    {
      env: { ...process.env, WEAVE_UNINSTALL_RUNTIME: dir },
      windowsVerbatimArguments: true,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    },
  );
}

const planUninstall = Effect.fn("cli.uninstall.plan")(function* (input: {
  readonly baseDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const service = yield* BootService.BootService;
  const status = yield* service.status;
  const installedBaseDir =
    status.supported && status.installed ? status.installedBaseDir : undefined;
  const servesThisHome =
    installedBaseDir !== undefined &&
    path.resolve(installedBaseDir) === path.resolve(input.baseDir);
  const owned = yield* findOwnedRuntimes(input.baseDir);
  const exists = (dir: string) => fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
  const launchedAs = (yield* HostProcess.IsExecutable) ? yield* resolveLauncherPath : undefined;
  const launchedFrom = yield* findOwnedLaunchers({ launchedAs, owned });
  const ownLegacy = [...new Set(owned.ownLegacy.filter((dir) => dir.startsWith(owned.runtimeDir)))];
  const removals =
    owned.otherLegacy.length === 0
      ? (yield* exists(owned.runtimeDir))
        ? [owned.runtimeDir]
        : []
      : [...((yield* exists(owned.privateDirs[0]!)) ? [owned.privateDirs[0]!] : []), ...ownLegacy];
  const plan: UninstallPlan = {
    service: servesThisHome,
    otherHomeService: servesThisHome ? undefined : installedBaseDir,
    owned,
    launchers: [...new Set([...launchedFrom, ...(yield* findRecordedLaunchers(owned))])],
    removals,
    userdataDir: path.join(input.baseDir, "userdata"),
  };
  return plan;
});

export const uninstallCommand = Command.make("uninstall", {
  ...projectLocationFlags,
  yes: Flag.Boolean("yes").pipe(
    Flag.withAlias("y"),
    Flag.withDescription(
      "Remove everything without asking. Required from a script, where there is no prompt.",
    ),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Remove Weavewing from this machine: the background service, its launchers, and every downloaded version. Your projects and threads are kept.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      return yield* runUninstall({ baseDir: config.baseDir, assumeYes: flags.yes }).pipe(
        Effect.provide(CliService.layer(config)),
      );
    }),
  ),
);

const logOtherHomeService = (plan: UninstallPlan) =>
  plan.otherHomeService === undefined
    ? Effect.void
    : Console.log(
        `The Weavewing service serves ${plan.otherHomeService}, so it was not removed. Pass \`${BootService.formatBootServiceBaseDirOption(plan.otherHomeService)}\` to remove it.`,
      );

const runUninstall = Effect.fn("cli.uninstall.run")(function* (input: {
  readonly baseDir: string;
  readonly assumeYes: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const service = yield* BootService.BootService;
  const plan = yield* planUninstall({ baseDir: input.baseDir });

  if (!plan.service && plan.launchers.length === 0 && plan.removals.length === 0) {
    yield* Console.log(`Nothing to remove: Weavewing is not installed for ${input.baseDir}.`);
    if (!(yield* HostProcess.IsExecutable)) {
      yield* Console.log(
        "  This CLI runs from a Node script, so it was installed by npm or built from source. Remove it the same way (`npm uninstall -g weavewing`, or delete the checkout).",
      );
    }
    yield* logOtherHomeService(plan);
    return;
  }

  yield* Console.log("This will remove:");
  if (plan.service) yield* Console.log("  the background service (stopping it first)");
  for (const launcher of plan.launchers) yield* Console.log(`  the launcher at ${launcher}`);
  for (const removal of plan.removals) {
    yield* Console.log(
      removal === plan.owned.runtimeDir
        ? `  every downloaded version under ${removal}`
        : `  the downloaded runtimes in ${removal}`,
    );
  }
  for (const other of plan.owned.otherLegacy) {
    yield* Console.log(
      `  but not ${other}: it may be upstream T3 Code's, which a t3 command may run. Delete it yourself if nothing does.`,
    );
  }
  yield* Console.log(
    `Your projects, threads, and settings under ${plan.userdataDir} are kept. Delete that directory yourself if you want them gone too.`,
  );

  if (!input.assumeYes) {
    if (!(process.stdin.isTTY && process.stdout.isTTY)) {
      return yield* new CliUninstallError({
        reason:
          "Not a terminal, so nothing was removed. Rerun with --yes to confirm from a script.",
      });
    }
    const confirmed = yield* Prompt.run(
      Prompt.Confirm({ message: "Remove Weavewing from this machine?", initial: false }),
    ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed(false) }));
    if (!confirmed) {
      yield* Console.log("Left as is.");
      return;
    }
  }

  if (plan.service) {
    yield* service.uninstall;
    yield* Console.log("Removed the background service.");
  }
  for (const launcher of plan.launchers) {
    // The prompt can wait a long time; never delete a file that replaced the launcher meanwhile.
    if (!(yield* ownsLauncher(launcher, plan.owned))) {
      yield* Console.log(`Left ${launcher}: it no longer runs this install.`);
      continue;
    }
    yield* fs
      .remove(launcher, { force: true })
      .pipe(
        Effect.mapError(
          () => new CliUninstallError({ reason: `Could not remove the launcher at ${launcher}.` }),
        ),
      );
    yield* Console.log(`Removed ${launcher}.`);
  }
  for (const removal of plan.removals) {
    // Windows refuses to unlink this running executable; a detached shell removes it after exit.
    if (platform === "win32") {
      const comspec = environment["ComSpec"] ?? environment["COMSPEC"] ?? "cmd.exe";
      yield* Effect.try({
        try: () => spawnWindowsRemoval(comspec, removal).unref(),
        catch: () =>
          new CliUninstallError({
            reason: `Could not schedule removal of ${removal}. Delete it yourself once this window is closed.`,
          }),
      });
      yield* Console.log(`${removal} will be removed once this command exits.`);
    } else {
      yield* fs
        .remove(removal, { recursive: true, force: true })
        .pipe(
          Effect.mapError(() => new CliUninstallError({ reason: `Could not remove ${removal}.` })),
        );
      yield* Console.log(`Removed ${removal}.`);
    }
  }
  yield* Console.log("");
  yield* Console.log("Weavewing is uninstalled. Thanks for trying it.");
  yield* logOtherHomeService(plan);
});
