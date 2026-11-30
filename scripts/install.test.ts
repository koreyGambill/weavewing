// @effect-diagnostics nodeBuiltinImport:off - Drives the real shell installer against a local GitHub fixture.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

/** The launcher install.sh, `weavewing install`, and `weavewing update` write; exec by absolute path. */
const launcherScript = (executable: string) =>
  `#!/bin/sh\nexec '${executable.replaceAll("'", "'\\''")}' "$@"\n`;

const nightlies = Array.from({ length: 100 }, (_, index) => ({
  tag_name: `weavewing-v1.2.4-nightly.20261020.${200 - index}`,
}));

// The fork publishes the shell installer's CLI only for Linux x64 and macOS on Apple silicon.
const linuxX64 =
  HostProcess.Platform.defaultValue() === "linux" &&
  HostProcess.Architecture.defaultValue() === "x64";

/** Unpacks a stub of this fork's release, with the markers and executable reuse requires. */
const markInstalled = async (target: string, version: string) => {
  await NodeFSP.writeFile(NodePath.join(target, "t3"), `#!/bin/sh\necho 't3 v${version}'\n`, {
    mode: 0o755,
  });
  await NodeFSP.writeFile(NodePath.join(target, ".install-complete"), `${version}\n`);
  await NodeFSP.writeFile(
    NodePath.join(target, ".install-source"),
    `koreyGambill/weavewing weavewing-v${version}\n`,
  );
};

describe.skipIf(!linuxX64)("installer home", () => {
  it("installs a relative home from a directory ending in a newline", async () => {
    const temporaryRoot = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-home-")),
    );
    const root = NodePath.join(temporaryRoot, "cwd\n");
    const homeName = "-custom home\\home\n";
    const home = NodePath.join(root, homeName);
    const version = "1.2.3";
    const target = NodePath.join(home, "runtime/versions", version);
    const launcher = NodePath.join(root, "bin/weavewing");
    try {
      await NodeFSP.mkdir(target, { recursive: true });
      await markInstalled(target, version);
      await NodeFSP.writeFile(NodePath.join(target, "t3"), "#!/bin/sh\necho 't3 v1.2.3'\n", {
        mode: 0o755,
      });
      const install = () =>
        NodeChildProcess.spawnSync("sh", [NodePath.resolve(import.meta.dirname, "install.sh")], {
          cwd: root,
          env: {
            ...process.env,
            HOME: root,
            T3CODE_HOME: homeName,
            T3CODE_VERSION: version,
            T3CODE_INSTALL_BIN_DIR: NodePath.dirname(launcher),
            T3CODE_RELEASE_BASE_URL: "http://127.0.0.1:1",
          },
          encoding: "utf8",
        });
      // The second run replaces the launcher the first wrote, newlines in its path and all.
      const first = install();
      expect(first.status, first.stdout + first.stderr).toBe(0);
      const { status, stdout, stderr } = install();
      expect(status, stdout + stderr).toBe(0);
      expect(stderr).toContain(`Installed Weavewing ${version}`);
      expect(await NodeFSP.readFile(launcher, "utf8")).toBe(
        launcherScript(NodePath.join(target, "t3")),
      );
      expect(
        NodeChildProcess.execFileSync(launcher, ["--version"], {
          cwd: NodeOS.tmpdir(),
          encoding: "utf8",
        }).trim(),
      ).toBe("t3 v1.2.3");
    } finally {
      await NodeFSP.rm(temporaryRoot, { recursive: true, force: true });
    }
  });
});

// regression: #22490
describe.skipIf(!linuxX64)("installer channel lookup", () => {
  it.each([
    // regression: #32897
    ["stable", "1.2.3", 1],
    ["preview", "1.2.4-preview.20261019.50", 0],
  ])("finds %s %s behind nightlies and %i HTTP 504s", async (channel, version, failures) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-index-"));
    const target = NodePath.join(root, "home/runtime/versions", version);
    const server = NodeHttp.createServer((request, response) => {
      if (failures-- > 0) return response.writeHead(504).end();
      const url = new URL(request.url ?? "/", "http://fixture");
      const body =
        url.pathname === "/koreyGambill/weavewing/releases/latest" &&
        request.headers.accept === "application/json"
          ? { tag_name: "weavewing-v1.2.3" }
          : url.pathname === "/repos/koreyGambill/weavewing/releases"
            ? {
                "1": nightlies,
                "2": [{ tag_name: `weavewing-v${version}` }, { tag_name: "weavewing-v1.2.3" }],
              }[url.searchParams.get("page") ?? ""]
            : undefined;
      if (body === undefined) response.statusCode = 404;
      // The API pretty-prints and the installer reads it line by line.
      response.end(JSON.stringify(body ?? [], null, 2));
    });
    try {
      // An existing completed install isolates release resolution from archive downloads.
      await NodeFSP.mkdir(target, { recursive: true });
      await markInstalled(target, version);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
      const origin = `http://127.0.0.1:${address.port}`;
      const source = await NodeFSP.readFile(
        NodePath.resolve(import.meta.dirname, "install.sh"),
        "utf8",
      );
      const installer = NodePath.join(root, "install.sh");
      await NodeFSP.writeFile(installer, source.replace(/https:\/\/(api\.)?github\.com/g, origin));
      const { code, output } = await new Promise<{ code: number | null; output: string }>(
        (resolve, reject) => {
          const child = NodeChildProcess.spawn("sh", [installer], {
            env: {
              ...process.env,
              T3CODE_VERSION: "",
              T3CODE_CHANNEL: channel,
              T3CODE_HOME: NodePath.join(root, "home"),
              T3CODE_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
              // A wrong version must fail here instead of downloading a real release.
              T3CODE_RELEASE_BASE_URL: origin,
            },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let output = "";
          child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.on("error", reject);
          child.on("close", (code) => resolve({ code, output }));
        },
      );
      expect(code, output).toBe(0);
      expect(output).toContain(`Installed Weavewing ${version}`);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

// regression: #35834
describe.skipIf(!linuxX64)("installer archive download", () => {
  it("names the archive when it returns 404", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-archive-"));
    const archive = "t3-1.2.3-linux-x64.tar.gz";
    const server = NodeHttp.createServer((request, response) => {
      if (request.url === "/weavewing-v1.2.3/SHA256SUMS")
        return response.end(`${"0".repeat(64)}  ${archive}\n`);
      response.writeHead(404).end();
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
      const { code, output } = await new Promise<{ code: number | null; output: string }>(
        (resolve, reject) => {
          const child = NodeChildProcess.spawn(
            "sh",
            [NodePath.resolve(import.meta.dirname, "install.sh")],
            {
              env: {
                ...process.env,
                T3CODE_CHANNEL: "",
                T3CODE_VERSION: "1.2.3",
                T3CODE_HOME: NodePath.join(root, "home"),
                T3CODE_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
                T3CODE_RELEASE_BASE_URL: `http://127.0.0.1:${address.port}`,
              },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let output = "";
          child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.on("error", reject);
          child.on("close", (code) => resolve({ code, output }));
        },
      );
      expect(code, output).not.toBe(0);
      expect(output).toMatch(new RegExp(`weavewing install: .*${archive.replaceAll(".", "\\.")}`));
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

/** Runs an installer for a version that is already unpacked, so only the command step runs. */
async function installOver(input: {
  readonly script: "install.sh" | "install.ps1";
  readonly home: string;
  readonly binDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}) {
  const target = NodePath.join(input.home, "runtime", "versions", "1.2.3");
  await NodeFSP.mkdir(target, { recursive: true });
  await markInstalled(target, "1.2.3");
  const installer = NodePath.resolve(import.meta.dirname, input.script);
  const [command, args] =
    input.script === "install.sh"
      ? ["sh", [installer]]
      : ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer]];
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    env: {
      ...process.env,
      T3CODE_CHANNEL: "",
      T3CODE_VERSION: "1.2.3",
      T3CODE_HOME: input.home,
      T3CODE_INSTALL_BIN_DIR: input.binDir,
      T3CODE_RELEASE_BASE_URL: "http://127.0.0.1:9",
      ...input.env,
    },
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}`, target };
}

describe.skipIf(!linuxX64)("install.sh weavewing command", () => {
  it("replaces only this home's own launchers and prints a PATH command", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-link-"));
    try {
      const home = NodePath.join(root, "home");
      const binDir = NodePath.join(root, "bin");
      const link = NodePath.join(binDir, "weavewing");
      await NodeFSP.mkdir(binDir, { recursive: true });

      await NodeFSP.writeFile(link, "#!/bin/sh\necho mine\n");
      const foreign = await installOver({ script: "install.sh", home, binDir });
      expect(foreign.code).not.toBe(0);
      expect(foreign.output).toContain(`another weavewing is already at ${link}`);
      expect(await NodeFSP.readFile(link, "utf8")).toBe("#!/bin/sh\necho mine\n");
      // Not even from inside the versions folder, where `.` would resolve into it.
      const fromVersions = await installOver({
        script: "install.sh",
        home,
        binDir,
        cwd: foreign.target,
      });
      expect(fromVersions.code).not.toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe("#!/bin/sh\necho mine\n");

      // A link that only looks like it points into versions (join() would normalize the ..).
      await NodeFSP.rm(link);
      await NodeFSP.mkdir(NodePath.join(home, "other"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(home, "other/t3"), "#!/bin/sh\n");
      await NodeFSP.symlink(`${home}/runtime/versions/../../other/t3`, link);
      const climbing = await installOver({ script: "install.sh", home, binDir });
      expect(climbing.code).not.toBe(0);
      expect(await NodeFSP.readlink(link)).toBe(`${home}/runtime/versions/../../other/t3`);

      // Only `<version>/t3` counts, not another program inside a version.
      await NodeFSP.rm(link);
      await NodeFSP.symlink(NodePath.join(home, "runtime/versions/1.0.0/helper"), link);
      const sibling = await installOver({ script: "install.sh", home, binDir });
      expect(sibling.code).not.toBe(0);
      expect(await NodeFSP.readlink(link)).toBe(
        NodePath.join(home, "runtime/versions/1.0.0/helper"),
      );

      // An upgrade over an older version's link, written through a symlinked T3 home.
      await NodeFSP.rm(link);
      await NodeFSP.symlink(NodePath.join(home, "runtime/versions/1.0.0/t3"), link);
      await NodeFSP.symlink(home, NodePath.join(root, "alias"));
      const upgrade = await installOver({
        script: "install.sh",
        home: NodePath.join(root, "alias"),
        binDir,
        env: { HOME: root, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" },
      });
      expect(upgrade.code, upgrade.output).toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe(
        launcherScript(NodePath.join(root, "alias/runtime/versions/1.2.3/t3")),
      );
      expect(upgrade.output).toContain(
        `printf '\\n%s\\n' 'export PATH="$PATH:$HOME/bin"' >> ~/.zshrc`,
      );

      // Containers and CI often have no SHELL; `set -u` must not stop the installer there.
      const noShell = await installOver({
        script: "install.sh",
        home,
        binDir,
        env: { HOME: root, SHELL: undefined, PATH: "/usr/bin:/bin" },
      });
      expect(noShell.code, noShell.output).toBe(0);
      expect(noShell.output).toContain(`Add ${binDir} to your PATH`);

      // Its folder on PATH with a trailing slash is still this command, not another one.
      const slashed = await installOver({
        script: "install.sh",
        home,
        binDir,
        env: { HOME: root, PATH: `${binDir}/:/usr/bin:/bin` },
      });
      expect(slashed.code, slashed.output).toBe(0);
      expect(slashed.output).toContain("Run weavewing to use Weavewing here");

      // A relative folder is made absolute, so the PATH command never follows the working directory.
      const relative = await installOver({
        script: "install.sh",
        home,
        binDir: "bin",
        cwd: root,
        env: { HOME: root, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" },
      });
      expect(relative.code, relative.output).toBe(0);
      expect(relative.output).toContain(`'export PATH="$PATH:$HOME/bin"'`);

      // A launcher script someone edited is theirs now.
      const edited = `${launcherScript(NodePath.join(home, "runtime/versions/1.2.3/t3"))}# mine\n`;
      await NodeFSP.writeFile(link, edited);
      const overEdited = await installOver({ script: "install.sh", home, binDir });
      expect(overEdited.code).not.toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe(edited);

      await NodeFSP.rm(link);
      await NodeFSP.symlink(NodePath.join(home, "command/weavewing"), link);
      const overDesktop = await installOver({
        script: "install.sh",
        home: `${home}//`,
        binDir: `${binDir}/`,
      });
      expect(overDesktop.code, overDesktop.output).toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe(
        launcherScript(NodePath.join(home, "runtime/versions/1.2.3/t3")),
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("never writes a t3 in the bin folder, even one an older install of this home made", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-legacy-"));
    try {
      const home = NodePath.join(root, "home");
      const binDir = NodePath.join(root, "bin");
      await NodeFSP.mkdir(binDir, { recursive: true });
      // A generated launcher into this home cannot be told from upstream's in the same home.
      const legacy = NodePath.join(binDir, "t3");
      const legacyScript = launcherScript(NodePath.join(home, "runtime/versions/1.0.0/t3"));
      await NodeFSP.writeFile(legacy, legacyScript, { mode: 0o755 });
      // It runs first on PATH, and the new command does not shadow it.
      const installed = await installOver({
        script: "install.sh",
        home,
        binDir,
        env: { HOME: root, PATH: `${binDir}:/usr/bin:/bin` },
      });
      expect(installed.code, installed.output).toBe(0);
      expect(await NodeFSP.readFile(legacy, "utf8")).toBe(legacyScript);
      expect(await NodeFSP.readFile(NodePath.join(binDir, "weavewing"), "utf8")).toBe(
        launcherScript(NodePath.join(home, "runtime/versions/1.2.3/t3")),
      );
      expect(installed.output).toContain("Run weavewing to use Weavewing here");
      expect(installed.output).not.toContain("runs first");
      // Recorded, so a prune by either command keeps what the new one runs.
      expect(await NodeFSP.readFile(NodePath.join(home, "runtime/launchers"), "utf8")).toBe(
        `${NodePath.join(binDir, "weavewing")}\n`,
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "install.ps1 weavewing command",
  () => {
    it("replaces only its own weavewing.cmd, also in non-ASCII and bracketed paths", async () => {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-ps1-"));
      try {
        // Windows PowerShell 5.1 reads files as ANSI by default and expands wildcards in paths.
        const home = NodePath.join(root, "José", ".t3");
        const binDir = NodePath.join(root, "bin[t3]");
        const shim = NodePath.join(binDir, "weavewing.cmd");
        await NodeFSP.mkdir(binDir, { recursive: true });

        const desktopShim = '@echo off\r\n"C:\\Program Files\\T3 Code\\T3 Code.exe" "x" %*\r\n';
        await NodeFSP.writeFile(shim, desktopShim);
        const foreign = await installOver({ script: "install.ps1", home, binDir });
        expect(foreign.code).not.toBe(0);
        expect(foreign.output).toContain("another weavewing is already at");
        expect(await NodeFSP.readFile(shim, "utf8")).toBe(desktopShim);

        // A hand-edited wrapper may set its own environment; replacing it would drop that.
        const edited = `@echo off\r\nset "T3CODE_HOME=D:\\other"\r\n"${NodePath.join(home, "runtime", "versions", "1.0.0", "t3.exe")}" %*`;
        await NodeFSP.writeFile(shim, edited, "utf8");
        const wrapper = await installOver({ script: "install.ps1", home, binDir });
        expect(wrapper.code).not.toBe(0);
        expect(await NodeFSP.readFile(shim, "utf8")).toBe(edited);

        const climbing = `@echo off\r\n"${NodePath.join(home, "runtime", "versions")}\\..\\other\\t3.exe" %*`;
        await NodeFSP.writeFile(shim, climbing, "utf8");
        const outside = await installOver({ script: "install.ps1", home, binDir });
        expect(outside.code).not.toBe(0);
        expect(await NodeFSP.readFile(shim, "utf8")).toBe(climbing);

        const older = NodePath.join(home, "runtime", "versions", "1.0.0", "t3.exe");
        await NodeFSP.writeFile(shim, `@echo off\r\n"${older}" %*`, "utf8");
        const upgrade = await installOver({ script: "install.ps1", home, binDir });
        expect(upgrade.code, upgrade.output).toBe(0);
        expect(await NodeFSP.readFile(shim, "utf8")).toContain(
          NodePath.join(upgrade.target, "t3.exe"),
        );

        const again = await installOver({ script: "install.ps1", home, binDir });
        expect(again.code, again.output).toBe(0);

        // Another weavewing first on PATH still runs, so the installer names this one in full.
        const otherBin = NodePath.join(root, "other");
        await NodeFSP.mkdir(otherBin);
        await NodeFSP.writeFile(NodePath.join(otherBin, "weavewing.cmd"), "@echo off\r\n");
        // Windows spells it Path; a second PATH key would be ambiguous.
        const pathKey =
          Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
        const shadowed = await installOver({
          script: "install.ps1",
          home,
          binDir,
          env: { [pathKey]: `${otherBin};${process.env[pathKey] ?? ""}` },
        });
        expect(shadowed.code, shadowed.output).toBe(0);
        expect(shadowed.output).toContain(
          `Another weavewing at ${NodePath.join(otherBin, "weavewing.cmd")} runs first`,
        );

        // Its own folder on PATH with a trailing separator is already on PATH.
        const slashed = await installOver({
          script: "install.ps1",
          home,
          binDir,
          env: { [pathKey]: `${binDir}\\;${process.env[pathKey] ?? ""}` },
        });
        expect(slashed.code, slashed.output).toBe(0);
        expect(slashed.output).toContain("to use Weavewing here");
        // The same when the install folder itself is given with a trailing separator.
        const bothSlashed = await installOver({
          script: "install.ps1",
          home,
          binDir: `${binDir}\\`,
          env: { [pathKey]: `${binDir}\\;${process.env[pathKey] ?? ""}` },
        });
        expect(bothSlashed.code, bothSlashed.output).toBe(0);
        expect(bothSlashed.output).toContain("to use Weavewing here");
      } finally {
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    });
  },
);

describe.skipIf(!linuxX64)("installer checksum", () => {
  it.each(
    ["home\\data", "home\ndata"].flatMap((homeName) =>
      [true, false].map((validChecksum) => ({ homeName, validChecksum })),
    ),
  )(
    "verifies home $homeName with valid checksum $validChecksum",
    async ({ homeName, validChecksum }) => {
      const availableTools = ["sha256sum", "shasum"].filter(
        (tool) =>
          NodeChildProcess.spawnSync("sh", ["-c", 'command -v "$1"', "sh", tool]).status === 0,
      );
      expect(availableTools.length).toBeGreaterThan(0);
      for (const checksumTool of availableTools) {
        const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-checksum-"));
        const home = NodePath.join(root, homeName);
        const version = "1.2.3";
        const stem = `t3-${version}-linux-${HostProcess.Architecture.defaultValue()}`;
        const archiveName = `${stem}.tar.gz`;
        const server = NodeHttp.createServer();
        try {
          const tools = NodePath.join(root, "tools");
          await NodeFSP.mkdir(tools);
          for (const command of [
            "sh",
            "uname",
            "tar",
            "gzip",
            "cut",
            "curl",
            "grep",
            "mkdir",
            "mktemp",
            "rm",
            "mv",
            "ln",
            "chmod",
            "sed",
            checksumTool,
          ]) {
            const executable = NodeChildProcess.execFileSync(
              "sh",
              ["-c", 'command -v "$1"', "sh", command],
              { encoding: "utf8" },
            ).trim();
            await NodeFSP.symlink(executable, NodePath.join(tools, command));
          }
          await NodeFSP.mkdir(NodePath.join(root, stem));
          await NodeFSP.writeFile(
            NodePath.join(root, stem, "t3"),
            "#!/bin/sh\necho 't3 v1.2.3'\n",
            { mode: 0o755 },
          );
          const archivePath = NodePath.join(root, archiveName);
          NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", root, stem]);
          const archive = await NodeFSP.readFile(archivePath);
          const digest = NodeCrypto.createHash("sha256").update(archive).digest("hex");
          server.on("request", (request, response) => {
            response.end(
              request.url?.endsWith("/SHA256SUMS")
                ? `${validChecksum ? digest : "0".repeat(64)}  ${archiveName}\n`
                : archive,
            );
          });
          await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
          const { code, output } = await new Promise<{ code: number | null; output: string }>(
            (resolve, reject) => {
              const child = NodeChildProcess.spawn(
                "sh",
                [NodePath.resolve(import.meta.dirname, "install.sh")],
                {
                  env: {
                    ...process.env,
                    PATH: tools,
                    T3CODE_VERSION: version,
                    T3CODE_HOME: home,
                    T3CODE_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
                    T3CODE_RELEASE_BASE_URL: `http://127.0.0.1:${address.port}`,
                  },
                  stdio: ["ignore", "pipe", "pipe"],
                },
              );
              let output = "";
              child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
              child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
              child.on("error", reject);
              child.on("close", (code) => resolve({ code, output }));
            },
          );
          const versions = NodePath.join(home, "runtime/versions");
          if (validChecksum) {
            expect(code, `${checksumTool}: ${output}`).toBe(0);
            expect(
              await NodeFSP.readFile(NodePath.join(versions, version, ".install-complete"), "utf8"),
            ).toBe("1.2.3\n");
            expect(
              NodeChildProcess.execFileSync(NodePath.join(root, "bin/weavewing"), ["--version"], {
                encoding: "utf8",
              }).trim(),
            ).toBe("t3 v1.2.3");
          } else {
            expect(code).not.toBe(0);
            expect(output).toContain("checksum mismatch");
            expect(output).not.toContain("Installed Weavewing");
            expect(await NodeFSP.readdir(versions)).toEqual([]);
          }
        } finally {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await NodeFSP.rm(root, { recursive: true, force: true });
        }
      }
    },
  );
});

/** Serves one fork release of `version` whose t3 prints `t3 v<version> <label>`. */
async function serveRelease(root: string, version: string, label: string) {
  const stem = `t3-${version}-linux-x64`;
  await NodeFSP.mkdir(NodePath.join(root, stem));
  await NodeFSP.writeFile(
    NodePath.join(root, stem, "t3"),
    `#!/bin/sh\necho 't3 v${version} ${label}'\n`,
    { mode: 0o755 },
  );
  const archivePath = NodePath.join(root, `${stem}.tar.gz`);
  NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", root, stem]);
  const archive = await NodeFSP.readFile(archivePath);
  const digest = NodeCrypto.createHash("sha256").update(archive).digest("hex");
  const requests: Array<string> = [];
  const server = NodeHttp.createServer((request, response) => {
    requests.push(request.url ?? "");
    if (request.url === `/weavewing-v${version}/SHA256SUMS`)
      return response.end(`${digest}  ${stem}.tar.gz\n`);
    if (request.url === `/weavewing-v${version}/${stem}.tar.gz`) return response.end(archive);
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return { server, requests, origin: `http://127.0.0.1:${address.port}` };
}

/** Runs install.sh against a fixture release without blocking this process's fixture server. */
const installFrom = (input: {
  readonly home: string;
  readonly bin: string;
  readonly origin: string;
}) =>
  new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      "sh",
      [NodePath.resolve(import.meta.dirname, "install.sh")],
      {
        env: {
          ...process.env,
          T3CODE_CHANNEL: "",
          T3CODE_VERSION: "1.2.3",
          T3CODE_HOME: input.home,
          T3CODE_INSTALL_BIN_DIR: input.bin,
          T3CODE_RELEASE_BASE_URL: input.origin,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stderr }));
  });

describe.skipIf(!linuxX64)("installer cache provenance", () => {
  it.each([
    ["a bare marker on a build that names itself weavewing", undefined, "weavewing v1.2.3"],
    ["both markers but no executable", "koreyGambill/weavewing weavewing-v1.2.3\n", undefined],
  ])("replaces a same-version folder with %s", async (_name, sourceRecord, prints) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-source-"));
    const home = NodePath.join(root, "home");
    const target = NodePath.join(home, "runtime/versions/1.2.3");
    const { server, requests, origin } = await serveRelease(root, "1.2.3", "fork");
    try {
      await NodeFSP.mkdir(target, { recursive: true });
      if (prints !== undefined)
        await NodeFSP.writeFile(NodePath.join(target, "t3"), `#!/bin/sh\necho '${prints}'\n`, {
          mode: 0o755,
        });
      await NodeFSP.writeFile(NodePath.join(target, ".install-complete"), "1.2.3\n");
      if (sourceRecord !== undefined)
        await NodeFSP.writeFile(NodePath.join(target, ".install-source"), sourceRecord);
      const install = () => installFrom({ home, bin: NodePath.join(root, "bin"), origin });

      const first = await install();
      expect(first.status, first.stderr).toBe(0);
      expect(first.stderr).not.toContain("already downloaded");
      expect(
        NodeChildProcess.execFileSync(NodePath.join(root, "bin/weavewing"), ["--version"], {
          encoding: "utf8",
        }).trim(),
      ).toBe("t3 v1.2.3 fork");
      expect(await NodeFSP.readFile(NodePath.join(target, ".install-source"), "utf8")).toBe(
        "koreyGambill/weavewing weavewing-v1.2.3\n",
      );

      // The fork's own record is reused without another request.
      const downloads = requests.length;
      const second = await install();
      expect(second.status, second.stderr).toBe(0);
      expect(second.stderr).toContain("already downloaded");
      expect(requests.length).toBe(downloads);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["an upstream release record", "pingdotgg/t3code v1.2.3\n"],
    ["no record, from a build that does not name itself", undefined],
  ])(
    "never replaces the runtime under an upstream t3 in a shared home, with %s",
    async (_name, sourceRecord) => {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-source-"));
      const home = NodePath.join(root, "home");
      const target = NodePath.join(home, "runtime/versions/1.2.3");
      const bin = NodePath.join(root, "bin");
      const { server, requests, origin } = await serveRelease(root, "1.2.3", "fork");
      try {
        await NodeFSP.mkdir(target, { recursive: true });
        const upstream = "#!/bin/sh\necho 't3 v1.2.3'\n";
        await NodeFSP.writeFile(NodePath.join(target, "t3"), upstream, { mode: 0o755 });
        await NodeFSP.writeFile(NodePath.join(target, ".install-complete"), "1.2.3\n");
        if (sourceRecord !== undefined)
          await NodeFSP.writeFile(NodePath.join(target, ".install-source"), sourceRecord);
        await NodeFSP.mkdir(bin);
        const upstreamLauncher = launcherScript(NodePath.join(target, "t3"));
        await NodeFSP.writeFile(NodePath.join(bin, "t3"), upstreamLauncher, { mode: 0o755 });

        const result = await installFrom({ home, bin, origin });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("T3CODE_HOME=<directory>");
        expect(requests).toEqual([]);
        expect(await NodeFSP.readFile(NodePath.join(target, "t3"), "utf8")).toBe(upstream);
        expect(await NodeFSP.readFile(NodePath.join(bin, "t3"), "utf8")).toBe(upstreamLauncher);
        expect(await NodeFSP.readdir(bin)).toEqual(["t3"]);

        // A separate home installs beside it.
        const separate = await installFrom({
          home: NodePath.join(root, "weavewing-home"),
          bin,
          origin,
        });
        expect(separate.status, separate.stderr).toBe(0);
        expect(await NodeFSP.readFile(NodePath.join(target, "t3"), "utf8")).toBe(upstream);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("installer platforms", () => {
  it.each([
    ["Linux", "aarch64", "there is no Weavewing CLI for linux-arm64"],
    ["Darwin", "x86_64", "there is no Weavewing CLI or desktop app for Intel Macs"],
  ])("stops on %s %s before any download", async (system, machine, message) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-platform-"));
    try {
      const tools = NodePath.join(root, "tools");
      await NodeFSP.mkdir(tools);
      await NodeFSP.writeFile(
        NodePath.join(tools, "uname"),
        `#!/bin/sh\n[ "$1" = -s ] && echo ${system} || echo ${machine}\n`,
        { mode: 0o755 },
      );
      const { status, stderr } = NodeChildProcess.spawnSync(
        "sh",
        [NodePath.resolve(import.meta.dirname, "install.sh")],
        {
          env: {
            ...process.env,
            PATH: `${tools}:${process.env.PATH ?? ""}`,
            T3CODE_VERSION: "1.2.3",
            T3CODE_HOME: NodePath.join(root, "home"),
            T3CODE_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
            T3CODE_RELEASE_BASE_URL: "http://127.0.0.1:1",
          },
          encoding: "utf8",
        },
      );
      expect(status).not.toBe(0);
      expect(stderr).toContain(`weavewing install: ${message}`);
      expect(stderr).not.toContain("Downloading");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});
