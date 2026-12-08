import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ServerInstallation } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import { CLI_COMMAND_NAME, LEGACY_CLI_COMMAND_NAME } from "@weave/shared/releaseIdentity";
import { resolveCommandPath } from "@weave/shared/shell";

import packageJson from "../../package.json" with { type: "json" };
import {
  findPosixLauncher,
  findWindowsShims,
  readPosixLauncherTarget,
  resolveLauncherPath,
} from "../cloud/pinnedRuntime.ts";

// A runtime unpacked from a pre-rename `t3-*` archive runs `t3`.
const PINNED_RUNTIME_ENTRY = /^(.*)\/runtime\/((?:weavewing-)?versions)\/[^/]+\/(?:weave|t3)$/;

export type CliRunner = "npx" | "pnpm dlx" | "bunx";

/** Detection is best-effort; callers must fail closed to a plain `weavewing` command. */
export function detectCliRunner(entryPath: string): CliRunner | null {
  const path = entryPath.replaceAll("\\", "/");
  if (path.includes("/_npx/")) {
    return "npx";
  }
  if (
    path.includes("/pnpm/dlx/") ||
    path.includes("/.pnpm/dlx/") ||
    path.includes("/pnpm-cache/dlx/")
  ) {
    return "pnpm dlx";
  }
  if (path.includes("/.bun/install/cache/") || path.includes("/bunx-")) {
    return "bunx";
  }
  return null;
}

/** npm packages of this CLI: upstream's `t3`, and the `weavewing` build of this fork. Each package's bin has its own name. */
const NPM_PACKAGE_NAMES = [CLI_COMMAND_NAME, LEGACY_CLI_COMMAND_NAME];
const isNpmPackageName = (name: string) => NPM_PACKAGE_NAMES.includes(name);

const InstallManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  bin: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
const decodeInstallManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(InstallManifest));

/**
 * `WEAVE_NPM_LAUNCHER_PATH` is inherited by child shells, so accept it only for this package
 * version to avoid claiming another invocation is the npm install.
 */
export const resolveEntryPath = Effect.gen(function* () {
  const npmLauncher = (yield* HostProcess.Environment).WEAVE_NPM_LAUNCHER_PATH?.trim();
  if (npmLauncher) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifest = yield* fs
      .readFileString(path.join(path.dirname(npmLauncher), "../package.json"))
      .pipe(Effect.flatMap(decodeInstallManifest), Effect.option);
    if (
      Option.isSome(manifest) &&
      isNpmPackageName(manifest.value.name) &&
      manifest.value.version === packageJson.version
    ) {
      return npmLauncher;
    }
  }
  if (yield* HostProcess.IsExecutable) return yield* HostProcess.ExecutablePath;
  return (yield* HostProcess.Arguments)[1] ?? "";
});

export const resolveServerInstallation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const entry = yield* fs.realPath(yield* resolveEntryPath);
  // Windows has no symlinks or scripts to follow, so the installer's shim that runs this
  // executable is the launcher; `update` needs it by its full path.
  if (platform === "win32") {
    const versionsDir = path.dirname(path.dirname(entry));
    if (
      !/^(?:weave|t3)\.exe$/i.test(path.basename(entry)) ||
      !/^(?:weavewing-)?versions$/.test(path.basename(versionsDir))
    ) {
      return null;
    }
    const launcher = (yield* findWindowsShims(entry))[0];
    if (launcher === undefined) return null;
    return {
      kind: "weave-launcher",
      launcher,
      baseDir: path.dirname(path.dirname(versionsDir)),
    } satisfies ServerInstallation;
  }
  const runtime = PINNED_RUNTIME_ENTRY.exec(entry);
  if (runtime) {
    const launchedAs = yield* resolveLauncherPath;
    if (launchedAs === undefined) return null;
    const link = yield* fs.readLink(launchedAs).pipe(Effect.option);
    // A launcher script execs the runtime itself, so look for the script that runs it.
    const launcher = Option.isSome(link)
      ? launchedAs
      : yield* findPosixLauncher({
          launchedAs,
          versionsDir: path.join(runtime[1] || "/", "runtime", runtime[2]!),
        });
    // None for a runtime started directly, as SSH launches do, or through a copy.
    if (launcher === undefined) return null;
    const target = Option.isSome(link)
      ? path.resolve(path.dirname(launcher), link.value)
      : yield* readPosixLauncherTarget(launcher);
    // Keep the home as the launcher spells it; `weavewing update` only repoints launchers into that spelling.
    const linked = target === undefined ? null : PINNED_RUNTIME_ENTRY.exec(target);
    if (!linked || (yield* fs.realPath(linked[1] || "/")) !== (runtime[1] || "/")) return null;
    return {
      kind: "weave-launcher",
      launcher,
      baseDir: linked[1] || "/",
    } satisfies ServerInstallation;
  }
  const match = /^(.*)\/lib\/node_modules\/(t3|weavewing)\/(?:dist\/bin\.mjs|bin\/\2\.mjs)$/.exec(
    entry,
  );
  // Only upstream's `t3` is on the registry; a `weavewing` package came from a local tarball, so
  // updating it has no registry command, and clients point to the install guide instead.
  if (!match) {
    const runner = detectCliRunner(entry);
    if (runner === null || npmPackageNameOf(entry) !== LEGACY_CLI_COMMAND_NAME) return null;
    return { kind: runner === "pnpm dlx" ? "pnpm-dlx" : runner } satisfies ServerInstallation;
  }
  if (match[2] !== LEGACY_CLI_COMMAND_NAME) return null;
  const prefix = match[1] || "/";
  if (
    prefix.includes("/node_modules/") ||
    /\/(?:Cellar|Caskroom)\//i.test(prefix) ||
    /\/mise\/installs\/(?!node\/)[^/]+\//.test(prefix)
  )
    return null;

  const packageRoot = path.join(prefix, "lib/node_modules/t3");
  const manifest = yield* fs
    .readFileString(path.join(packageRoot, "package.json"))
    .pipe(Effect.flatMap(decodeInstallManifest));
  const binEntry = manifest.bin?.t3;
  if (manifest.name !== "t3" || binEntry === undefined) return null;
  const bin = yield* fs.realPath(path.join(packageRoot, binEntry));
  const globalBin = yield* fs.realPath(path.join(prefix, "bin/t3"));
  if (globalBin !== bin || bin !== entry) return null;
  return { kind: "npm-global", prefix } satisfies ServerInstallation;
}).pipe(Effect.orElseSucceed(() => null));

/** The npm package a runner's cache holds, when its path names one. */
const npmPackageNameOf = (entryPath: string) =>
  /\/(?:node_modules|cache)\/(t3|weavewing)(?:\/|@)/.exec(entryPath.replaceAll("\\", "/"))?.[1];

/**
 * The command this CLI goes by: an npm package's own bin name when it runs from one, since the
 * `t3` package installs only `t3`, and otherwise `weavewing`.
 */
const commandNameOf = (entryPath: string) =>
  /\/node_modules\/(t3|weavewing)\//.exec(entryPath.replaceAll("\\", "/"))?.[1] ?? CLI_COMMAND_NAME;

/** The original package spec is unavailable at startup; infer its channel from the version. */
function suggestedPackageSpec(version: string): string {
  const channel = /^[^-+]+-(nightly|preview)\./.exec(version)?.[1];
  return channel === undefined ? "t3" : `t3@${channel}`;
}

const shellWord = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;

/** PowerShell also treats typographic quotes as delimiters; escape them and suppress expansion. */
const powershellWord = (value: string) =>
  `"${value
    .replaceAll("`", "``")
    .replaceAll("$", "`$")
    .replace(/["\u201C\u201D\u201E]/g, "$&$&")}"`;

export const hostShellWord = (platform: NodeJS.Platform, value: string) =>
  platform === "win32" ? powershellWord(value) : shellWord(value);

function formatCliCommand(input: {
  readonly subcommand: string;
  readonly entryPath: string;
  readonly version: string;
  readonly platform: NodeJS.Platform;
}): string {
  const runner = detectCliRunner(input.entryPath);
  if (runner === null) {
    return `${commandNameOf(input.entryPath)} ${input.subcommand}`;
  }
  // Only upstream's `t3` can be fetched again by name; anything else runs from its own entry.
  if (npmPackageNameOf(input.entryPath) !== LEGACY_CLI_COMMAND_NAME) {
    return `node ${hostShellWord(input.platform, input.entryPath)} ${input.subcommand}`;
  }
  return `${runner} ${suggestedPackageSpec(input.version)} ${input.subcommand}`;
}

export const resolveCliCommand = Effect.fn("invocation.resolveCliCommand")(function* (
  subcommand: string,
) {
  return formatCliCommand({
    subcommand,
    entryPath: yield* resolveEntryPath,
    version: packageJson.version,
    platform: yield* HostProcess.Platform,
  });
});

/** Script installs have no single launcher; desktop shims and standalone binaries do. */
const resolveInstallLauncher = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const shim = (yield* HostProcess.Environment).WEAVE_CLI_PATH?.trim();
  if (shim && (yield* fs.exists(shim).pipe(Effect.orElseSucceed(() => false)))) {
    return Option.some(shim);
  }
  return (yield* HostProcess.IsExecutable)
    ? Option.some(yield* HostProcess.ExecutablePath)
    : Option.none<string>();
});

/**
 * Uses this install's `weavewing` on PATH, then a `t3` on PATH that is provably this install's (an
 * install from before the rename), the originating runner, or its absolute launcher path.
 * Arguments are quoted for POSIX shells or PowerShell on Windows.
 */
export const resolveHostCliCommand = Effect.fn("invocation.resolveHostCliCommand")(function* (
  subcommand: string,
  args: ReadonlyArray<string> = [],
) {
  const platform = yield* HostProcess.Platform;
  const withArgs = (prefix: string) =>
    // An empty subcommand names the root command.
    [prefix.trimEnd(), ...args.map((arg) => hostShellWord(platform, arg))].join(" ");
  const entryPath = yield* resolveEntryPath;
  const command = formatCliCommand({
    subcommand,
    entryPath,
    version: packageJson.version,
    platform,
  });
  const commandName = commandNameOf(entryPath);
  if (command !== `${commandName} ${subcommand}`) {
    return { command: withArgs(command), launcher: false };
  }
  const shim = (yield* HostProcess.Environment).WEAVE_CLI_PATH?.trim();
  const fs = yield* FileSystem.FileSystem;
  const real = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => null));
  // Windows `.cmd` shims are text files that never realpath to the executable they run.
  const own = shim
    ? yield* real(shim)
    : platform !== "win32" && (yield* HostProcess.IsExecutable)
      ? ((yield* real(entryPath)) ?? entryPath)
      : null;
  /** What a command on PATH runs: itself, or the executable an unedited launcher script execs. */
  const runs = Effect.fn("invocation.resolveHostCliCommand.runs")(function* (onPath: string) {
    const target = platform === "win32" ? undefined : yield* readPosixLauncherTarget(onPath);
    return [yield* real(onPath), ...(target === undefined ? [] : [yield* real(target)])];
  });
  for (const name of new Set([commandName, CLI_COMMAND_NAME, LEGACY_CLI_COMMAND_NAME])) {
    const onPath = yield* resolveCommandPath(name);
    if (onPath === null) continue;
    // Unverifiable, another name could be another install's, such as upstream's `t3`, so only
    // this CLI's own command name is trusted then.
    const ours = own === null ? name === commandName : (yield* runs(onPath)).includes(own);
    if (ours) return { command: withArgs(`${name} ${subcommand}`), launcher: false };
  }
  const launcher = yield* resolveInstallLauncher;
  if (Option.isNone(launcher)) return { command: withArgs(command), launcher: false };
  // PowerShell runs a quoted path only through the call operator.
  const quoted = hostShellWord(platform, launcher.value);
  const call = platform === "win32" ? `& ${quoted}` : quoted;
  return { command: withArgs(`${call} ${subcommand}`), launcher: true };
});

/** A hint's command, run against the caller's `--base-dir` when one was given. */
export const resolveHostCliHint = (
  subcommand: string,
  baseDir: Option.Option<string>,
  args: ReadonlyArray<string> = [],
) =>
  resolveHostCliCommand(subcommand, [
    ...Option.match(baseDir, { onNone: () => [], onSome: (dir) => ["--base-dir", dir] }),
    ...args,
  ]).pipe(Effect.map(({ command }) => command));

/**
 * `sudo` resets PATH on most distributions, which drops a user-installed Node
 * (nvm, fnm, a tarball) and with it `npx` or a global npm install, so the command
 * carries PATH through unless Node is on root's PATH too. An absolute launcher
 * needs neither.
 */
export const resolveRootCliCommand = Effect.fn("invocation.resolveRootCliCommand")(function* (
  subcommand: string,
  args: ReadonlyArray<string> = [],
) {
  const { command, launcher } = yield* resolveHostCliCommand(subcommand, args);
  if (launcher) return `sudo ${command}`;
  const executablePath = yield* HostProcess.ExecutablePath;
  const systemNode = ROOT_PATH_DIRECTORIES.some((directory) =>
    executablePath.startsWith(`${directory}/`),
  );
  return systemNode ? `sudo ${command}` : `sudo env "PATH=$PATH" ${command}`;
});

const ROOT_PATH_DIRECTORIES = [
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
];
