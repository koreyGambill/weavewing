import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Random from "effect/Random";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import { APP_BASE_NAME } from "./DesktopBranding.ts";
import { CLI_COMMAND_NAME } from "@weave/shared/releaseIdentity";

// AppImage mounts change each run; the launcher must mount the image itself.
const { logInfo, logWarning } = makeComponentLogger("desktop-cli-shim");

/** Marks the shims this app writes. Upstream T3 Code never writes it, so it proves ownership. */
export const MARKER = "Written by Weavewing: runs the desktop app's bundled CLI.";
/**
 * Older Weavewing apps and upstream T3 Code both wrote this into `<home>/bin/t3`, so it proves
 * ownership only together with the app path the shim runs.
 */
export const LEGACY_MARKER = "Written by Weavewing: runs the desktop app's bundled weave CLI.";

const SERVER_ENTRY = "apps/server/dist/bin.mjs";

const shellWord = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
/** cmd.exe expands `%` even inside quotes; Windows paths cannot contain `"`. */
const cmdText = (value: string) => value.replaceAll("%", "%%");
const cmdWord = (value: string) => `"${cmdText(value)}"`;

export const MOVED = `${APP_BASE_NAME} has moved or been removed. Open the app once to update this command.`;

export type CliShimTarget =
  | { readonly kind: "appimage"; readonly appImage: string; readonly executableName: string }
  | { readonly kind: "direct"; readonly executable: string; readonly entry: string }
  | { readonly kind: "windows"; readonly executable: string; readonly entry: string };

/** Embed this install's home and executable path so `sudo`, which clears the environment, uses the same install. */
export const renderCliShim = (input: {
  readonly target: CliShimTarget;
  readonly shimPath: string;
  readonly weaveHome: string;
}) => {
  const { target } = input;
  if (target.kind === "windows") {
    const utf8 = [target.executable, target.entry, input.shimPath, input.weaveHome].some((value) =>
      [...value].some((character) => character.codePointAt(0)! > 0x7f),
    );
    const restore = utf8 ? ["chcp %weavepage% >nul"] : [];
    return [
      "@echo off",
      `rem ${MARKER}`,
      // Delayed expansion would rewrite `!name!` in paths and arguments.
      "setlocal EnableExtensions DisableDelayedExpansion",
      // Ctrl-C skips codepage restoration, so switch to UTF-8 only for non-ASCII install paths.
      ...(utf8
        ? [`for /f "tokens=2 delims=:." %%c in ('chcp') do set "weavepage=%%c"`, "chcp 65001 >nul"]
        : []),
      `set "WEAVE_CLI_PATH=${cmdText(input.shimPath)}"`,
      `if not defined WEAVE_HOME set "WEAVE_HOME=${cmdText(input.weaveHome)}"`,
      'set "ELECTRON_RUN_AS_NODE=1"',
      // Electron's Windows executable starts without stdin; this tells the CLI to reopen the console.
      'set "WEAVE_DESKTOP_CLI_LAUNCHER=1"',
      // A goto, not a parenthesized block: "Program Files (x86)" would close the block early.
      `if exist ${cmdWord(target.executable)} goto run`,
      ...restore,
      `echo ${MOVED} 1>&2`,
      "exit /b 127",
      ":run",
      `${cmdWord(target.executable)} ${cmdWord(target.entry)} %*`,
      'set "weave_exit=%ERRORLEVEL%"',
      ...restore,
      "exit /b %weave_exit%",
      "",
    ].join("\r\n");
  }
  const header = [
    "#!/bin/sh",
    `# ${MARKER}`,
    `export WEAVE_CLI_PATH=${shellWord(input.shimPath)}`,
    `home=${shellWord(input.weaveHome)}`,
    'export WEAVE_HOME="${WEAVE_HOME:-$home}"',
    "export ELECTRON_RUN_AS_NODE=1",
    `app=${shellWord(target.kind === "appimage" ? target.appImage : target.executable)}`,
    'if [ ! -x "$app" ]; then',
    `  echo "${MOVED}" >&2`,
    "  exit 127",
    "fi",
  ];
  if (target.kind === "direct") {
    return [...header, `exec "$app" ${shellWord(target.entry)} "$@"`, ""].join("\n");
  }
  const run = (root: string) =>
    `"${root}/${target.executableName}" "${root}/resources/app.asar/${SERVER_ENTRY}" "$@"`;
  return [
    ...header,
    // Extract-and-run would make the runtime start the app instead of mounting it.
    "unset APPIMAGE_EXTRACT_AND_RUN",
    // Its own session keeps a group signal (Ctrl-C, SSH hangup) from unmounting it under the
    // running server; the traps unmount it after. Without setsid the extract fallback runs.
    "work=$(mktemp -d) || exit 1",
    'setsid "$app" --appimage-mount >"$work/mount" 2>/dev/null &',
    "mounter=$!",
    `trap 'kill "$mounter" 2>/dev/null; rm -rf "$work"' EXIT`,
    "trap 'exit 130' INT TERM HUP",
    "mount=",
    'while kill -0 "$mounter" 2>/dev/null; do',
    '  mount=$(head -n 1 "$work/mount")',
    '  [ -d "$mount" ] && break',
    "  mount=",
    "  sleep 0.05",
    "done",
    // Without FUSE the runtime cannot mount (it prints why and exits); extracting the image still works.
    'if [ -z "$mount" ]; then',
    '  (cd "$work" && "$app" --appimage-extract >/dev/null) || { echo "Could not open $app." >&2; exit 1; }',
    '  mount="$work/squashfs-root"',
    "fi",
    // The runtime sets this when it launches the app; the CLI skips its path-keyed compile cache on it.
    'export APPIMAGE="$app"',
    run("$mount"),
    "",
  ].join("\n");
};

/**
 * The launcher older apps wrote, `<home>/bin/t3`. Older apps linked a `t3` command to it, upstream
 * T3 Code writes the same file in a shared home, and SSH launches fall back to it.
 */
export const launcherPath = (environment: DesktopEnvironment.DesktopEnvironment["Service"]) =>
  environment.path.join(
    environment.baseDir,
    "bin",
    // Older apps and SSH launches look for this launcher as bin/t3, so it keeps that name.
    environment.platform === "win32" ? "t3.cmd" : "t3",
  );

/**
 * The `weavewing` command the app links or puts on PATH, and SSH launches run. It has a folder of
 * its own, because on Windows the whole folder goes on PATH, and a `t3` there would shadow another.
 */
export const commandPath = (environment: DesktopEnvironment.DesktopEnvironment["Service"]) =>
  environment.path.join(
    environment.baseDir,
    "command",
    environment.platform === "win32" ? `${CLI_COMMAND_NAME}.cmd` : CLI_COMMAND_NAME,
  );

const shimTargetFor = (environment: DesktopEnvironment.DesktopEnvironment["Service"]) => {
  const path = environment.path;
  const entry = path.join(environment.serverRoot, SERVER_ENTRY);
  return environment.platform === "win32"
    ? ({ kind: "windows", executable: process.execPath, entry } satisfies CliShimTarget)
    : Option.match(environment.appImagePath, {
        onSome: (appImage): CliShimTarget => ({
          kind: "appimage",
          appImage,
          executableName: path.basename(process.execPath),
        }),
        onNone: (): CliShimTarget => ({ kind: "direct", executable: process.execPath, entry }),
      });
};

/** The app a shim as {@link renderCliShim} writes it runs, read back from its text. */
const shimApp = (content: string) => {
  const posix = /^app='((?:[^']|'"'"')*)'$/m.exec(content)?.[1];
  if (posix !== undefined) return posix.replaceAll(`'"'"'`, "'");
  return /^if exist "([^"]*)" goto run\r?$/m.exec(content)?.[1]?.replaceAll("%%", "%");
};

/**
 * Whether a shim's text proves this app wrote it: this app's marker, or the older shared marker on
 * a shim that runs this very app. An upstream shim runs upstream's app, so it never passes.
 */
export const isOwnShim = (
  content: string,
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
) => {
  if (content.includes(MARKER)) return true;
  if (!content.includes(LEGACY_MARKER)) return false;
  const target = shimTargetFor(environment);
  return shimApp(content) === (target.kind === "appimage" ? target.appImage : target.executable);
};

/**
 * Writes the `weavewing` command, and refreshes `<home>/bin/t3` only where an older Weavewing app
 * provably wrote it; a fresh install never creates it. Returns the command, which the server names
 * in its hints.
 */
export const install = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (!environment.isPackaged) return Option.none<string>();
  const fs = yield* FileSystem.FileSystem;
  const path = environment.path;
  const target = shimTargetFor(environment);

  const writeShim = Effect.fn("desktop.cliShim.writeShim")(
    function* (shimPath: string, create: boolean) {
      const content = renderCliShim({ target, shimPath, weaveHome: environment.baseDir });
      const existing = yield* fs.readFileString(shimPath).pipe(Effect.option);
      if (Option.isNone(existing) && !create) return Option.none<string>();
      if (Option.isSome(existing) && !isOwnShim(existing.value, environment)) {
        yield* logWarning("leaving a launcher the app did not write", { shimPath });
        return Option.none<string>();
      }
      if (Option.getOrUndefined(existing) !== content) {
        yield* fs.makeDirectory(path.dirname(shimPath), { recursive: true });
        // Unique per call: backend startup and the first-launch command install can race here.
        const staging = `${shimPath}.${process.pid}.${yield* Random.nextIntBetween(0, 0xffffff)}.tmp`;
        yield* fs.writeFileString(staging, content, { mode: 0o755 });
        yield* fs.rename(staging, shimPath);
        yield* logInfo("installed launcher", { shimPath });
      }
      return Option.some(shimPath);
    },
    (effect, shimPath) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          logWarning("could not install launcher", { shimPath, cause: Cause.pretty(cause) }).pipe(
            Effect.as(Option.none<string>()),
          ),
        ),
      ),
  );

  yield* writeShim(launcherPath(environment), false);
  return yield* writeShim(commandPath(environment), true);
}).pipe(Effect.withSpan("desktop.cliShim.install"));
