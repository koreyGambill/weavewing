import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const environmentFor = (
  path: Path.Path,
  input: { home: string; baseDir: string; platform?: NodeJS.Platform; isPackaged?: boolean },
) =>
  DesktopEnvironment.DesktopEnvironment.of({
    path,
    platform: input.platform ?? "linux",
    isPackaged: input.isPackaged ?? true,
    homeDirectory: input.home,
    baseDir: input.baseDir,
    stateDir: path.join(input.baseDir, "userdata"),
    desktopSettingsPath: path.join(input.baseDir, "userdata", "desktop-settings.json"),
    serverRoot: "/opt/T3 Code/resources/app.asar",
    appImagePath: Option.none(),
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

/** A shim as an older app wrote it into bin/t3: the shared marker, running `executable`. */
const legacyShim = (input: {
  readonly executable: string;
  readonly shimPath: string;
  readonly weaveHome: string;
  readonly windows?: boolean;
}) =>
  DesktopCliShim.renderCliShim({
    target: input.windows
      ? { kind: "windows", executable: input.executable, entry: "x" }
      : { kind: "direct", executable: input.executable, entry: "x" },
    shimPath: input.shimPath,
    weaveHome: input.weaveHome,
  }).replace(DesktopCliShim.MARKER, DesktopCliShim.LEGACY_MARKER);

const commandIn = (
  input: {
    home: string;
    baseDir?: string;
    platform?: NodeJS.Platform;
    isPackaged?: boolean;
    env?: NodeJS.ProcessEnv;
  },
  spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"],
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const baseDir = input.baseDir ?? path.join(input.home, ".t3");
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
    const make = DesktopCliCommand.make.pipe(
      Effect.provideService(
        DesktopEnvironment.DesktopEnvironment,
        environmentFor(path, { ...input, baseDir }),
      ),
      Effect.provideService(HostProcess.Environment, input.env ?? { PATH: "", SHELL: "/bin/zsh" }),
    );
    return yield* spawner
      ? make.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
      : make;
  });

/** `inherited` stands in for the app's own environment, which `extendEnv` passes on. */
const fakePowerShell = (initial: string, inherited: Record<string, string> = {}) => {
  const registry = { path: initial, failReads: false, writes: 0 };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const { options } = command as unknown as {
        readonly options: { readonly env?: Record<string, string>; readonly extendEnv?: boolean };
      };
      const env = { ...(options.extendEnv ? inherited : {}), ...options.env };
      let exitCode = 0;
      let stdout = "";
      if (env.WEAVE_SET === "1") {
        registry.path = env.WEAVE_PATH ?? "";
        registry.writes += 1;
      } else if (registry.failReads) {
        exitCode = 1;
      } else {
        stdout = Buffer.from(registry.path, "utf8").toString("base64");
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { registry, spawner };
};

it.layer(NodeServices.layer)("DesktopCliCommand", (it) => {
  it.effect("links the launcher onto PATH and removes only that link", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const command = yield* commandIn({ home, env });
      const link = path.join(home, ".local", "bin", "weavewing");

      expect(yield* command.state).toEqual({
        supported: true,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      });
      yield* command.installOnFirstLaunch;
      expect((yield* command.state).installedPath).toBe(link);
      const installed = yield* command.install;
      expect(installed.installedPath).toBe(link);
      expect(installed.launcherPath).toBe(path.join(home, ".t3", "command", "weavewing"));
      expect(installed.pathSetup).toEqual({ file: "~/.zshrc", added: false });
      expect(yield* fs.readLink(link)).toBe(path.join(home, ".t3", "command", "weavewing"));
      expect((yield* command.install).installedPath).toBe(link);

      // Add to PATH appends one line, once, and keeps a final line with no newline intact.
      const zshrc = path.join(home, ".zshrc");
      yield* fs.writeFileString(zshrc, "# mine");
      // A folder already on PATH needs nothing.
      env.PATH = path.join(home, ".local", "bin");
      yield* command.addToPath;
      expect(yield* fs.readFileString(zshrc)).toBe("# mine");
      env.PATH = "";
      yield* Effect.all([command.addToPath, command.addToPath], { concurrency: "unbounded" });
      expect((yield* command.addToPath).pathSetup).toEqual({ file: "~/.zshrc", added: true });
      expect(yield* fs.readFileString(zshrc)).toBe(
        '# mine\n# Added by Weavewing\nexport PATH="$PATH:$HOME/.local/bin"\n',
      );

      expect((yield* command.uninstall).installedPath).toBeNull();
      expect(yield* fs.exists(link)).toBe(false);
      expect(yield* fs.exists(path.join(home, ".t3", "command", "weavewing"))).toBe(true);
      // Removed stays removed: first launch never installs again.
      yield* command.installOnFirstLaunch;
      expect(yield* fs.exists(link)).toBe(false);

      // Also when first launch was put off (no shell PATH yet) and the user removed it meanwhile.
      const laterHome = yield* fs.makeTempDirectoryScoped();
      const later = yield* commandIn({ home: laterHome, env });
      yield* later.install;
      yield* later.uninstall;
      yield* later.installOnFirstLaunch;
      expect(yield* fs.exists(path.join(laterHome, ".local", "bin", "weavewing"))).toBe(false);

      // An app that ran before left its settings or launcher. Its user may have removed t3 or
      // chosen another, so first launch leaves it to Settings, where Install still works.
      for (const left of ["userdata/desktop-settings.json", "bin/t3", "command/weavewing"]) {
        const upgradedHome = yield* fs.makeTempDirectoryScoped();
        const leftFile = path.join(upgradedHome, ".t3", left);
        yield* fs.makeDirectory(path.dirname(leftFile), { recursive: true });
        yield* fs.writeFileString(leftFile, `#!/bin/sh\n# ${DesktopCliShim.MARKER}\n`);
        const upgraded = yield* commandIn({ home: upgradedHome, env });
        yield* upgraded.installOnFirstLaunch;
        const upgradedLink = path.join(upgradedHome, ".local", "bin", "weavewing");
        expect(yield* fs.exists(upgradedLink)).toBe(false);
        expect((yield* upgraded.install).installedPath).toBe(upgradedLink);
      }
    }),
  );

  it.effect("never replaces or removes a t3 it did not create", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const command = yield* commandIn({ home, env });
      const theirs = path.join(home, ".local", "bin", "weavewing");
      yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
      yield* fs.writeFileString(theirs, "someone's weavewing\n");
      yield* fs.makeDirectory(path.join(home, "bin"), { recursive: true });
      yield* fs.symlink(path.join(home, "gone"), path.join(home, "bin", "weavewing"));

      const error = yield* Effect.flip(command.install);
      expect(error.message).toContain("Another weavewing command is already in");
      yield* command.uninstall;
      expect(yield* fs.readFileString(theirs)).toBe("someone's weavewing\n");
      expect(yield* fs.readLink(path.join(home, "bin", "weavewing"))).toBe(path.join(home, "gone"));

      // A fresh install beside someone else's t3 (even off PATH or a dangling link) adds no second
      // t3 in ~/bin.
      for (const dangling of [false, true]) {
        const besideHome = yield* fs.makeTempDirectoryScoped();
        const other = path.join(besideHome, ".local", "bin", "weavewing");
        yield* fs.makeDirectory(path.dirname(other), { recursive: true });
        yield* dangling
          ? fs.symlink(path.join(besideHome, "gone"), other)
          : fs.writeFileString(other, "someone's weavewing\n");
        yield* (yield* commandIn({ home: besideHome })).installOnFirstLaunch;
        expect(yield* fs.exists(path.join(besideHome, "bin", "weavewing"))).toBe(false);
      }

      const launcher = path.join(home, ".t3", "command", "weavewing");
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(launcher, "npm's t3\n");
      env.PATH = path.dirname(launcher);
      expect(yield* command.state).toMatchObject({ onPath: false, shadowedBy: launcher });
      expect((yield* Effect.flip(command.install)).message).toContain("Could not set up");
      yield* command.uninstall;
      expect(yield* fs.readFileString(launcher)).toBe("npm's t3\n");
    }),
  );

  it.effect("finds and removes a link left by a previous T3 home", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const before = yield* commandIn({ home, baseDir: path.join(home, "old-t3"), env });
      const link = (yield* before.install).installedPath;

      const after = yield* commandIn({ home, baseDir: path.join(home, "new-t3"), env });
      // A first launch leaves another home's command alone; only Install takes it over.
      yield* after.installOnFirstLaunch;
      expect(yield* fs.readLink(link!)).toBe(path.join(home, "old-t3", "command", "weavewing"));
      // On PATH, it runs the other home's launcher. Settings offers Install (not Remove, and not
      // "another t3 runs first"), which updates that link in place.
      env.PATH = path.dirname(link!);
      expect(yield* after.state).toMatchObject({ installedPath: null, onPath: false });
      expect((yield* after.state).shadowedBy).toBeUndefined();
      env.PATH = "";
      // Off PATH, Add to PATH would expose the other home's command, not this one.
      expect((yield* after.state).pathSetup).toBeUndefined();
      yield* Effect.flip(after.addToPath);
      expect(yield* fs.exists(path.join(home, ".zshrc"))).toBe(false);
      // Behind another t3 the install fails, and the old link still works.
      const shadow = path.join(home, "shadow");
      yield* fs.makeDirectory(shadow);
      yield* fs.writeFileString(path.join(shadow, "weavewing"), "#!/bin/sh\n", { mode: 0o755 });
      env.PATH = shadow;
      yield* Effect.flip(after.install);
      expect(yield* fs.readLink(link!)).toBe(path.join(home, "old-t3", "command", "weavewing"));
      // Install takes it over, also with its folder first on PATH.
      env.PATH = path.dirname(link!);
      expect((yield* after.install).installedPath).toBe(link);
      expect(yield* fs.readLink(link!)).toBe(path.join(home, "new-t3", "command", "weavewing"));
      env.PATH = "";
      yield* after.uninstall;
      expect(yield* fs.exists(path.join(home, ".local", "bin", "weavewing"))).toBe(false);
      expect(yield* fs.exists(path.join(home, "bin", "weavewing"))).toBe(false);

      // A folder already on PATH wins, even written with a trailing slash.
      env.PATH = `${path.join(home, "bin")}/`;
      expect((yield* after.install).installedPath).toBe(path.join(home, "bin", "weavewing"));

      // An old link of ours is updated where it is, not moved to a folder that may be off PATH.
      yield* fs.writeFileString(path.join(home, "bin", "weavewing.staging"), "mine");
      yield* fs.remove(path.join(home, "bin", "weavewing"));
      yield* fs.symlink(
        path.join(home, "old-t3", "command", "weavewing"),
        path.join(home, "bin", "weavewing"),
      );
      env.PATH = "";
      expect((yield* after.install).installedPath).toBe(path.join(home, "bin", "weavewing"));
      expect(yield* fs.readLink(path.join(home, "bin", "weavewing"))).toBe(
        path.join(home, "new-t3", "command", "weavewing"),
      );
      expect(yield* fs.exists(path.join(home, ".local", "bin", "weavewing"))).toBe(false);
      expect(yield* fs.readFileString(path.join(home, "bin", "weavewing.staging"))).toBe("mine");
    }),
  );

  it.effect("refuses to install behind another t3 that runs first", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const shadow = path.join(home, "shadow");
      yield* fs.makeDirectory(shadow);
      yield* fs.writeFileString(path.join(shadow, "weavewing"), "#!/bin/sh\n", { mode: 0o755 });
      env.PATH = [shadow, `${path.join(home, ".local", "bin")}/`].join(":");

      const command = yield* commandIn({ home, env });
      const theirs = path.join(shadow, "weavewing");
      expect((yield* command.state).shadowedBy).toBe(theirs);
      const error = yield* Effect.flip(command.install);
      expect(error.message).toContain(theirs);
      yield* command.installOnFirstLaunch;
      expect(yield* fs.exists(path.join(home, ".local", "bin", "weavewing"))).toBe(false);
      expect(yield* fs.readFileString(theirs)).toBe("#!/bin/sh\n");

      // Its folder is already on PATH behind theirs; adding it again would change which t3 runs.
      yield* fs.makeDirectory(path.join(home, ".local", "bin"), { recursive: true });
      yield* fs.symlink(
        path.join(home, ".t3", "command", "weavewing"),
        path.join(home, ".local", "bin", "weavewing"),
      );
      const behind = yield* command.state;
      expect(behind.installedPath).toBe(path.join(home, ".local", "bin", "weavewing"));
      expect(behind.pathSetup).toBeUndefined();
      // Off PATH behind theirs, adding the folder would still put ours first.
      env.PATH = shadow;
      expect((yield* command.state).pathSetup).toBeUndefined();
      yield* Effect.flip(command.addToPath);
      expect(yield* fs.exists(path.join(home, ".zshrc"))).toBe(false);
      env.PATH = [shadow, `${path.join(home, ".local", "bin")}/`].join(":");
      yield* fs.remove(path.join(home, ".local", "bin", "weavewing"));

      // A first-launch install that failed is not retried behind the user's back.
      yield* fs.remove(theirs);
      yield* command.installOnFirstLaunch;
      expect(yield* fs.exists(path.join(home, ".local", "bin", "weavewing"))).toBe(false);
      const installed = yield* command.install;
      expect(installed).toMatchObject({
        onPath: true,
        installedPath: path.join(home, ".local", "bin", "weavewing"),
      });
      expect(installed.shadowedBy).toBeUndefined();
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "skips a t3 directory or a file this user cannot execute",
    () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const folder = path.join(home, "folder");
        const plain = path.join(home, "plain");
        const shadow = path.join(home, "shadow");
        yield* fs.makeDirectory(path.join(folder, "weavewing"), { recursive: true });
        yield* fs.makeDirectory(plain);
        yield* fs.writeFileString(path.join(plain, "weavewing"), "notes\n");
        // Root can execute mode 0o601; other users must honor the owner permissions.
        yield* fs.chmod(path.join(plain, "weavewing"), process.getuid?.() === 0 ? 0o600 : 0o601);
        yield* fs.makeDirectory(shadow);
        yield* fs.writeFileString(path.join(shadow, "weavewing"), "#!/bin/sh\n", { mode: 0o755 });
        env.PATH = [folder, plain, shadow, path.join(home, ".local", "bin")].join(":");

        const command = yield* commandIn({ home, env });
        expect((yield* command.state).shadowedBy).toBe(path.join(shadow, "weavewing"));

        const error = yield* Effect.flip(command.install);
        expect(error.message).toContain(path.join(shadow, "weavewing"));

        yield* fs.remove(shadow, { recursive: true });
        expect(yield* command.install).toMatchObject({
          onPath: true,
          installedPath: path.join(home, ".local", "bin", "weavewing"),
        });
      }),
  );

  it.effect("does not treat its own launcher as another t3 when its folder is first on PATH", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const launcher = path.join(home, ".t3", "command", "weavewing");
      env.PATH = [path.dirname(launcher), path.join(home, ".local", "bin")].join(":");

      const command = yield* commandIn({ home, env });
      const installed = yield* command.install;

      expect(yield* fs.exists(launcher)).toBe(true);
      expect(installed).toMatchObject({
        onPath: true,
        installedPath: path.join(home, ".local", "bin", "weavewing"),
      });
      expect(installed.shadowedBy).toBeUndefined();
      expect(yield* command.state).toEqual(installed);

      const removed = yield* command.uninstall;
      expect(removed.installedPath).toBeNull();
      expect(removed.onPath).toBe(true);
      expect(yield* command.state).toEqual(removed);
      expect(yield* fs.exists(installed.installedPath!)).toBe(false);
      expect(yield* fs.exists(launcher)).toBe(true);
    }),
  );

  it.effect(
    "adds weavewing beside a t3 link an older app made, and removes both, never an upstream t3",
    () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        // An older Weavewing app wrote bin/t3 for this app and linked `t3` to it; upstream left
        // its own t3 elsewhere.
        const legacyLauncher = path.join(home, ".t3", "bin", "t3");
        yield* fs.makeDirectory(path.dirname(legacyLauncher), { recursive: true });
        const ours = legacyShim({
          executable: process.execPath,
          shimPath: legacyLauncher,
          weaveHome: path.join(home, ".t3"),
        });
        yield* fs.writeFileString(legacyLauncher, ours, { mode: 0o755 });
        const legacyLink = path.join(home, ".local", "bin", "t3");
        yield* fs.makeDirectory(path.dirname(legacyLink), { recursive: true });
        yield* fs.symlink(legacyLauncher, legacyLink);
        const upstream = path.join(home, "bin", "t3");
        yield* fs.makeDirectory(path.dirname(upstream), { recursive: true });
        yield* fs.writeFileString(upstream, "upstream t3\n");
        const command = yield* commandIn({ home, env });

        // An upgraded app leaves the command to Settings, which offers to install weavewing.
        yield* command.installOnFirstLaunch;
        expect((yield* command.state).installedPath).toBeNull();
        const link = path.join(home, ".local", "bin", "weavewing");
        expect((yield* command.install).installedPath).toBe(link);
        expect(yield* fs.readLink(link)).toBe(path.join(home, ".t3", "command", "weavewing"));
        expect(yield* fs.readLink(legacyLink)).toBe(legacyLauncher);

        yield* command.uninstall;
        expect(yield* fs.exists(link)).toBe(false);
        expect(Option.isSome(yield* fs.readLink(legacyLink).pipe(Effect.option))).toBe(false);
        expect(yield* fs.readFileString(upstream)).toBe("upstream t3\n");
        expect(yield* fs.exists(legacyLauncher)).toBe(true);

        // Upstream's app wrote the same file with the same marker, running its own app: its `t3`
        // link and launcher are never retargeted or removed.
        const sharedHome = yield* fs.makeTempDirectoryScoped();
        const sharedLauncher = path.join(sharedHome, ".t3", "bin", "t3");
        const upstreamShim = legacyShim({
          executable: "/opt/T3 Code/t3code",
          shimPath: sharedLauncher,
          weaveHome: path.join(sharedHome, ".t3"),
        });
        yield* fs.makeDirectory(path.dirname(sharedLauncher), { recursive: true });
        yield* fs.writeFileString(sharedLauncher, upstreamShim, { mode: 0o755 });
        const upstreamLink = path.join(sharedHome, ".local", "bin", "t3");
        yield* fs.makeDirectory(path.dirname(upstreamLink), { recursive: true });
        yield* fs.symlink(sharedLauncher, upstreamLink);
        const shared = yield* commandIn({ home: sharedHome, env });
        yield* shared.install;
        yield* shared.uninstall;
        expect(yield* fs.readLink(upstreamLink)).toBe(sharedLauncher);
        expect(yield* fs.readFileString(sharedLauncher)).toBe(upstreamShim);

        // A fresh app beside an upstream t3 still installs weavewing, and leaves that t3 alone.
        const freshHome = yield* fs.makeTempDirectoryScoped();
        const freshUpstream = path.join(freshHome, ".local", "bin", "t3");
        yield* fs.makeDirectory(path.dirname(freshUpstream), { recursive: true });
        yield* fs.writeFileString(freshUpstream, "upstream t3\n");
        yield* (yield* commandIn({ home: freshHome, env })).installOnFirstLaunch;
        expect(yield* fs.readLink(path.join(freshHome, ".local", "bin", "weavewing"))).toBe(
          path.join(freshHome, ".t3", "command", "weavewing"),
        );
        expect(yield* fs.readFileString(freshUpstream)).toBe("upstream t3\n");
      }),
  );

  it.effect(
    "puts only the weavewing folder on the Windows PATH and removes an older app's bin folder, never upstream's",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const environment = environmentFor(path, {
          home,
          baseDir: path.join(home, ".t3"),
          platform: "win32",
        });
        const legacyDir = path.dirname(DesktopCliShim.launcherPath(environment));
        const commandDir = path.dirname(DesktopCliShim.commandPath(environment));
        // An older app put its bin folder, which holds t3.cmd, on PATH and recorded it.
        const marker = path.join(home, ".t3", "userdata", "cli-command-path-entry");
        yield* fs.makeDirectory(path.dirname(marker), { recursive: true });
        yield* fs.writeFileString(marker, `${legacyDir}\n`);
        const legacyCmd = DesktopCliShim.launcherPath(environment);
        yield* fs.makeDirectory(legacyDir, { recursive: true });
        const shimFor = (executable: string) =>
          legacyShim({
            executable,
            shimPath: legacyCmd,
            weaveHome: environment.baseDir,
            windows: true,
          });
        // Upstream's app wrote that t3.cmd in this shared home: its PATH entry stays.
        yield* fs.writeFileString(legacyCmd, shimFor("C:\\Program Files\\T3 Code\\T3 Code.exe"));
        const { registry, spawner } = fakePowerShell(`C:\\Tools;${legacyDir}`);
        const command = yield* commandIn({ home, platform: "win32" }, spawner);

        expect((yield* command.state).installedPath).toBeNull();
        yield* command.install;
        expect(registry.path).toBe(`C:\\Tools;${legacyDir};${commandDir}`);
        expect(path.basename(commandDir)).toBe("command");
        yield* command.uninstall;
        expect(registry.path).toBe(`C:\\Tools;${legacyDir}`);
        expect((yield* fs.readFileString(marker)).trim()).toBe(legacyDir);

        // A t3.cmd that runs this app is an older Weavewing app's: its entry goes too.
        yield* fs.writeFileString(legacyCmd, shimFor(process.execPath));
        yield* command.install;
        yield* command.uninstall;
        expect(registry.path).toBe("C:\\Tools");
      }),
  );

  it.effect("writes bin/t3 only to refresh one an older Weavewing app wrote for this app", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const legacyIn = (home: string) => path.join(home, ".t3", "bin", "t3");

      // A fresh install creates no t3 at all.
      const fresh = yield* fs.makeTempDirectoryScoped();
      yield* (yield* commandIn({ home: fresh, env })).install;
      expect(yield* fs.exists(legacyIn(fresh))).toBe(false);
      expect(yield* fs.exists(path.join(fresh, ".t3", "command", "weavewing"))).toBe(true);

      for (const [executable, refreshed] of [
        ["/opt/T3 Code/t3code", false],
        [process.execPath, true],
      ] as const) {
        const home = yield* fs.makeTempDirectoryScoped();
        const shim = legacyShim({
          executable,
          shimPath: legacyIn(home),
          weaveHome: path.join(home, ".t3"),
        });
        yield* fs.makeDirectory(path.dirname(legacyIn(home)), { recursive: true });
        yield* fs.writeFileString(legacyIn(home), shim, { mode: 0o755 });
        yield* (yield* commandIn({ home, env })).install;
        const after = yield* fs.readFileString(legacyIn(home));
        expect(after === shim, executable).toBe(!refreshed);
        expect(after.includes(DesktopCliShim.MARKER), executable).toBe(refreshed);
      }
    }),
  );

  it.effect("leaves the Windows PATH alone when it cannot be read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const userPath = "C:\\Users\\Me\\npm;%USERPROFILE%\\tools";
      const { registry, spawner } = fakePowerShell(userPath);
      const command = yield* commandIn({ home, platform: "win32" }, spawner);

      registry.failReads = true;
      const error = yield* Effect.flip(command.install);
      expect(error.message).toContain("left unchanged");
      expect(registry).toMatchObject({ path: userPath, writes: 0 });

      registry.failReads = false;
      const launcherDir = DesktopCliShim.commandPath(
        environmentFor(yield* Path.Path, { home, baseDir: `${home}/.t3`, platform: "win32" }),
      ).replace(/[\\/]weavewing\.cmd$/, "");
      yield* command.install;
      expect(registry.path).toBe(`${userPath};${launcherDir}`);
      yield* command.uninstall;
      expect(registry.path).toBe(userPath);

      // A `;` in the folder would split it into two PATH entries, so nothing is written.
      const split = fakePowerShell(userPath);
      const semicolon = yield* commandIn(
        { home, baseDir: `${home}\\T3;Home`, platform: "win32" },
        split.spawner,
      );
      expect((yield* Effect.flip(semicolon.install)).message).toContain('has a ";"');
      expect(split.registry).toMatchObject({ path: userPath, writes: 0 });

      // An inherited WEAVE_SET=1 never turns a read into a write of the whole PATH.
      const inherited = fakePowerShell(userPath, { WEAVE_SET: "1", WEAVE_PATH: "C:\\other" });
      const reader = yield* commandIn({ home, platform: "win32" }, inherited.spawner);
      yield* reader.install;
      expect(inherited.registry).toMatchObject({ path: `${userPath};${launcherDir}`, writes: 1 });
    }),
  );

  it.effect("does not claim or remove a Windows PATH entry the user added", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const launcherDir = path.dirname(
        DesktopCliShim.commandPath(
          environmentFor(path, { home, baseDir: path.join(home, ".t3"), platform: "win32" }),
        ),
      );
      const userPath = `C:\\Tools;${launcherDir}`;
      const { registry, spawner } = fakePowerShell(userPath);
      const command = yield* commandIn({ home, platform: "win32" }, spawner);

      expect((yield* command.state).installedPath).toBeNull();
      yield* command.uninstall;
      expect(registry.path).toBe(userPath);

      // A fresh install beside a standalone weavewing.cmd (from `weavewing install`), even off
      // PATH, leaves PATH alone.
      const besideHome = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(besideHome, ".local", "bin"), { recursive: true });
      yield* fs.writeFileString(
        path.join(besideHome, ".local", "bin", "weavewing.cmd"),
        "@echo off\r\n",
      );
      const beside = fakePowerShell("C:\\Tools");
      yield* (yield* commandIn({ home: besideHome, platform: "win32" }, beside.spawner))
        .installOnFirstLaunch;
      expect(beside.registry).toMatchObject({ path: "C:\\Tools", writes: 0 });
    }),
  );
});
