// @effect-diagnostics nodeBuiltinImport:off - Fixtures exercise the standalone worker without Effect dependencies.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import {
  DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
  DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import {
  artifactDigests,
  databaseBackupDecision,
  migrationMayLoseData,
  classifyDatabaseBackup,
  localDesktopBuildEnvironment,
  claimPreparedOutput,
  localBuildInstallIdentity,
  retryPreparationInterop,
  prunePreparedOutputs,
  assertPreparedUpdate,
  buildCacheKey,
  findCachedBuild,
  assertShellVersion,
  captureLocalLinks,
  checkLocalLink,
  installedReceiptPath,
  parseMonitorSourceRef,
  selectUpdatePath,
  publishUpdateMarker,
  restoreCommandShim,
  snapshotCommandShim,
  verifyCommandShim,
  writeLocalUpdateWorker,
  runtimeHealth,
  stopLocalRuntime,
} from "./update-local-desktop.ts";

// Runtime identity and output ownership read /proc, which only Linux (and so WSL) has.
const hasProcfs = NodeFS.existsSync("/proc/self/stat");

function linkFixture(source = "wsl", target = "windows") {
  const userdata = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-links-"));
  NodeFS.writeFileSync(NodePath.join(userdata, "environment-id"), source);
  NodeFS.mkdirSync(NodePath.join(userdata, "secrets"));
  const credential = NodePath.join(userdata, "secrets/peer-link-fixture.bin");
  NodeFS.writeFileSync(credential, "existing-peer-token");
  const db = new NodeSqlite.DatabaseSync(NodePath.join(userdata, "statev2.sqlite"));
  db.exec(
    "CREATE TABLE peer_environment_links(environment_id TEXT, urls_json TEXT, linked_at TEXT, secret_name TEXT)",
  );
  db.prepare("INSERT INTO peer_environment_links VALUES (?, ?, ?, ?)").run(
    target,
    '["http://peer.test:3773"]',
    "original-link",
    "peer-link-fixture",
  );
  db.close();
  return {
    userdata,
    credential,
    [Symbol.dispose]() {
      NodeFS.rmSync(userdata, { recursive: true, force: true });
    },
  };
}

function peerResponse(input: string | URL | Request, init?: RequestInit, target = "windows") {
  if (String(input).endsWith("/.well-known/weave/environment"))
    return Response.json({
      environmentId: target,
      capabilities: { mcpModeLimitHeader: true, linkFence: true },
    });
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  if (new Headers(init?.headers).get("authorization") !== "Bearer existing-peer-token")
    return new Response(null, { status: 401 });
  const message = JSON.parse(String(init?.body));
  if (message.method === "initialize")
    return Response.json({ result: {} }, { headers: { "mcp-session-id": "fixture-session" } });
  if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (message.params?.name !== "weave_thread_list")
    throw new Error("Only the read-only probe is allowed");
  return Response.json({ result: { structuredContent: { total: 0 } } });
}

it.each([
  ["wsl", "windows"],
  ["windows", "wsl"],
])("proves %s → %s with the existing identity, URL and credential", async (source, target) => {
  using fixture = linkFixture(source, target);
  using _fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => peerResponse(input, init, target));
  const before = await captureLocalLinks(fixture.userdata);
  expect(before).toEqual({
    environmentId: source,
    links: [{ environmentId: target, urls: ["http://peer.test:3773"], linkedAt: "original-link" }],
  });
  expect(await checkLocalLink(fixture.userdata, before, target, 10)).toMatchObject({
    sourceEnvironmentId: source,
    targetEnvironmentId: target,
    status: "passed",
    descriptor: true,
    mcp: true,
    url: "http://peer.test:3773",
    error: "",
  });
  expect(NodeFS.readFileSync(fixture.credential, "utf8")).toBe("existing-peer-token");
  expect(await captureLocalLinks(fixture.userdata)).toEqual(before);
});

it.each(["starting", "wrong-identity", "missing-capability", "deadline"])(
  "withholds credentials when the descriptor is %s",
  async (failure) => {
    using fixture = linkFixture();
    const before = await captureLocalLinks(fixture.userdata);
    using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      failure === "starting"
        ? new Response(null, { status: 503 })
        : Response.json({
            environmentId: failure === "wrong-identity" ? "other" : "windows",
            capabilities: { mcpModeLimitHeader: true, linkFence: failure !== "missing-capability" },
          }),
    );
    expect(
      await checkLocalLink(fixture.userdata, before, "windows", failure === "deadline" ? 0 : 10),
    ).toMatchObject({
      status: "warning",
      descriptor: false,
      mcp: false,
    });
    expect(
      fetch.mock.calls.every(([, init]) => !new Headers(init?.headers).has("authorization")),
    ).toBe(true);
  },
);

it("waits for peer identity before reading its credential or making an MCP call", async () => {
  using fixture = linkFixture();
  const before = await captureLocalLinks(fixture.userdata);
  NodeFS.rmSync(fixture.credential);
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => peerResponse(input, init));
  expect(await checkLocalLink(fixture.userdata, before, "windows", 10, true)).toMatchObject({
    status: "passed",
    descriptor: true,
    mcp: false,
  });
  expect(
    fetch.mock.calls.every(([input]) => String(input).endsWith("/.well-known/weave/environment")),
  ).toBe(true);
});

it.each(["refused", "tool-error", "malformed"])(
  "records a safe warning when authenticated MCP is %s",
  async (failure) => {
    using fixture = linkFixture();
    const before = await captureLocalLinks(fixture.userdata);
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/mcp") && init?.method === "POST") {
        if (failure === "refused") return new Response(null, { status: 401 });
        if (JSON.parse(String(init.body)).method === "tools/call")
          return Response.json({
            result:
              failure === "tool-error"
                ? { isError: true, content: [{ text: "existing-peer-token" }] }
                : {},
          });
      }
      return peerResponse(input, init);
    });
    const result = await checkLocalLink(fixture.userdata, before, "windows", 10);
    expect(result).toMatchObject({
      status: "warning",
      descriptor: true,
      mcp: false,
      error:
        failure === "refused"
          ? "Peer refused the existing credential; the link expired or was revoked"
          : "Authenticated read-only MCP check failed with the existing peer credential",
    });
    expect(JSON.stringify(result)).not.toContain("existing-peer-token");
  },
);

it("reports a direction the source never linked as not-linked without probing", async () => {
  using fixture = linkFixture("windows", "mac");
  const before = await captureLocalLinks(fixture.userdata);
  using fetch = vi.spyOn(globalThis, "fetch");
  expect(await checkLocalLink(fixture.userdata, before, "wsl", 10, true)).toMatchObject({
    sourceEnvironmentId: "windows",
    targetEnvironmentId: "wsl",
    status: "not-linked",
    error: "",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["identity", "link"])("warns when the original %s was replaced", async (failure) => {
  using fixture = linkFixture();
  const before = await captureLocalLinks(fixture.userdata);
  if (failure === "identity")
    NodeFS.writeFileSync(NodePath.join(fixture.userdata, "environment-id"), "replacement");
  else {
    const db = new NodeSqlite.DatabaseSync(NodePath.join(fixture.userdata, "statev2.sqlite"));
    db.exec("UPDATE peer_environment_links SET linked_at = 'replacement'");
    db.close();
  }
  using fetch = vi.spyOn(globalThis, "fetch");
  expect(await checkLocalLink(fixture.userdata, before, "windows", 10)).toMatchObject({
    status: "warning",
    descriptor: false,
    mcp: false,
  });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  [undefined, undefined, ["apps/web/src/App.tsx"], "full"],
  ["a".repeat(40), undefined, ["apps/web/src/App.tsx", "apps/server/src/bin.ts"], "wsl-only"],
  ["a".repeat(40), undefined, ["apps/web/src/App.tsx"], "wsl-only"],
  ["a".repeat(40), undefined, ["apps/server/src/bin.ts"], "wsl-only"],
  ["a".repeat(40), undefined, ["packages/contracts/src/environment.ts"], "full"],
  ["a".repeat(40), undefined, ["packages/client-runtime/src/rpc.ts"], "full"],
  ["a".repeat(40), undefined, ["apps/server/src/persistence/Migrations/100_New.ts"], "full"],
  ["a".repeat(40), undefined, ["apps/server/src/persistence/databaseMigrationHead.ts"], "full"],
  ["a".repeat(40), undefined, ["apps/server/src/threadWorkspace/workspaceMigration.ts"], "full"],
  ["a".repeat(40), undefined, ["apps/server/src/db/migrations/1.sql"], "full"],
  ["a".repeat(40), undefined, ["apps/desktop/src/main.ts"], "full"],
  ["a".repeat(40), undefined, ["pnpm-lock.yaml"], "full"],
  ["a".repeat(40), undefined, ["apps/server/package.json"], "full"],
  ["a".repeat(40), undefined, ["apps/server/native/module.node"], "full"],
  ["a".repeat(40), undefined, ["packages/shared/src/Net.ts"], "full"],
  ["a".repeat(40), "full", [], "full"],
  [undefined, "wsl-only", [], "wsl-only"],
] as const)("selects a safe update path (%s, %s, %s)", (commit, force, changed, expected) => {
  expect(selectUpdatePath(commit, force, changed)).toBe(expected);
});

it.skipIf(!hasProcfs)(
  "requires the expected runtime executable and original environment identity",
  async () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-runtime-"));
    const runtime = NodePath.join(home, "wsl-runtime/sha256-fixture/weave");
    NodeFS.mkdirSync(NodePath.dirname(runtime), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "userdata"));
    NodeFS.copyFileSync(process.execPath, runtime);
    const child = NodeChildProcess.spawn(
      runtime,
      ["-e", 'process.stdin.resume(); process.stdout.write("ready")'],
      { stdio: "pipe" },
    );
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout!.once("data", () => resolve());
        child.once("error", reject);
      });
      NodeFS.writeFileSync(
        NodePath.join(home, "userdata/server-runtime.json"),
        JSON.stringify({ pid: child.pid, port: 3774 }),
      );
      NodeFS.writeFileSync(NodePath.join(home, "userdata/environment-id"), "original");
      using fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(Response.json({ environmentId: "original" }));
      expect(await runtimeHealth(home, "fixture", "original")).toMatchObject({
        healthy: true,
        pid: child.pid,
        environmentId: "original",
      });
      fetch.mockResolvedValue(Response.json({ environmentId: "replacement" }));
      expect(await runtimeHealth(home, "fixture", "original")).toMatchObject({
        healthy: false,
        pid: child.pid,
      });
      fetch.mockResolvedValue(new Response("not JSON"));
      expect(await runtimeHealth(home, "fixture", "original")).toMatchObject({
        healthy: false,
        pid: child.pid,
      });
      expect(await runtimeHealth(home, "other", "original")).toEqual({ healthy: false });
    } finally {
      child.stdin!.end();
      await exited;
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  },
);

it.skipIf(!hasProcfs).each([false, true])(
  "stops the captured runtime with bounded grace (force=%s)",
  async (force) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-stop-"));
    const runtime = NodePath.join(home, "wsl-runtime/sha256-fixture/weave");
    NodeFS.mkdirSync(NodePath.dirname(runtime), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(home, "userdata"));
    NodeFS.copyFileSync(process.execPath, runtime);
    const child = NodeChildProcess.spawn(
      runtime,
      [
        "-e",
        `
    process.on('SIGTERM', () => {
      process.stdout.write('terminated');
      ${force ? "" : "process.exit(0)"}
    });
    process.stdin.resume();
    process.stdout.write('ready');
  `,
      ],
      { stdio: "pipe" },
    );
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout!.once("data", () => resolve());
        child.once("error", reject);
      });
      NodeFS.writeFileSync(
        NodePath.join(home, "userdata/server-runtime.json"),
        JSON.stringify({ pid: child.pid, port: 3774 }),
      );
      using _fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => Response.json({ environmentId: "original" }));
      using signals = vi.spyOn(process, "kill");
      await expect(stopLocalRuntime(home, "other", "original")).rejects.toThrow(
        "identity is unknown",
      );
      await expect(stopLocalRuntime(home, "fixture", "replacement")).rejects.toThrow(
        "identity is unknown",
      );
      expect(signals).not.toHaveBeenCalled();
      vi.useFakeTimers();
      const terminated = new Promise<void>((resolve) =>
        child.stdout!.once("data", () => resolve()),
      );
      const stopping = stopLocalRuntime(home, "fixture", "original");
      await terminated;
      expect(signals.mock.calls).toEqual([[child.pid, "SIGTERM"]]);
      if (force) {
        await vi.advanceTimersByTimeAsync(4900);
        expect(signals.mock.calls).toEqual([[child.pid, "SIGTERM"]]);
        await vi.advanceTimersByTimeAsync(100);
      }
      await exited;
      await vi.advanceTimersByTimeAsync(100);
      expect(await stopping).toEqual({ stopped: true, pid: child.pid, forced: force });
      expect(signals.mock.calls).toEqual(
        force
          ? [
              [child.pid, "SIGTERM"],
              [child.pid, "SIGKILL"],
            ]
          : [[child.pid, "SIGTERM"]],
      );
    } finally {
      vi.useRealTimers();
      child.kill("SIGKILL");
      await exited;
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  },
);

it.each([
  "packages/contracts/src/environment.ts",
  "packages/client-runtime/src/rpc.ts",
  "apps/server/src/persistence/Migrations/100_New.ts",
  "apps/server/src/threadWorkspace/workspaceMigration.ts",
])("refuses a forced runtime update across an incompatible change: %s", (file) => {
  expect(() => selectUpdatePath("a".repeat(40), "wsl-only", [file])).toThrow("--full");
});

it("refuses a runtime-only update across a version bump", async () => {
  const manifest = (version: string) => () => Promise.resolve(JSON.stringify({ version }));
  await expect(assertShellVersion(manifest("0.1.9"), "0.1.9")).resolves.toBeUndefined();
  await expect(assertShellVersion(manifest("0.1.9"), "0.1.10")).rejects.toThrow("--full");
});

it("resolves the installed receipt from --install-dir unless one is given explicitly", async () => {
  const toLinux = vi.fn((path: string) => Promise.resolve(`/mnt/c/${path.slice(3)}`));
  await expect(
    installedReceiptPath({ "install-dir": "C:\\Apps\\Weavewing" }, toLinux),
  ).resolves.toBe("/mnt/c/Apps\\Weavewing/.weavewing-local-update.json");
  await expect(
    installedReceiptPath({ "install-dir": "C:\\x", "installed-receipt": "/r.json" }, toLinux),
  ).resolves.toBe("/r.json");
  await expect(installedReceiptPath({}, toLinux)).resolves.toBeUndefined();
});

it("rejects stale commits, config, missing files and changed prepared content", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prepared-update-"));
  try {
    const artifact = NodePath.join(root, "client");
    NodeFS.mkdirSync(artifact);
    const file = NodePath.join(artifact, "index.html");
    NodeFS.writeFileSync(file, "original");
    const config = NodePath.join(root, "config.json");
    NodeFS.writeFileSync(config, "config");
    const prepared = {
      schema: 2 as const,
      commit: "a".repeat(40),
      updatePath: "full",
      cacheKey: "cache",
      files: artifactDigests([artifact, config]),
      artifacts: artifactDigests([artifact]),
      staged: artifact,
    };
    expect(() => assertPreparedUpdate(prepared, prepared.commit)).not.toThrow();
    expect(() => assertPreparedUpdate(prepared, "b".repeat(40))).toThrow("commit");
    NodeFS.writeFileSync(config, "changed config");
    expect(() => assertPreparedUpdate(prepared, prepared.commit)).toThrow("Prepared");
    NodeFS.writeFileSync(config, "config");
    NodeFS.writeFileSync(file, "changed client");
    expect(() => assertPreparedUpdate(prepared, prepared.commit)).toThrow("Prepared");
    NodeFS.writeFileSync(file, "original");
    NodeFS.writeFileSync(NodePath.join(artifact, "extra.js"), "extra");
    expect(() => assertPreparedUpdate(prepared, prepared.commit)).toThrow("Prepared");
    NodeFS.rmSync(file);
    expect(() => assertPreparedUpdate(prepared, prepared.commit)).toThrow("Prepared");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("keys cached builds by commit, tool inputs and update path", () => {
  const inputs = { commit: "a".repeat(40), updatePath: "full", monitor: "first" };
  expect(buildCacheKey(inputs)).toBe(buildCacheKey({ ...inputs }));
  for (const replacement of [
    { commit: "b".repeat(40) },
    { updatePath: "wsl-only" },
    { monitor: "second" },
  ])
    expect(buildCacheKey({ ...inputs, ...replacement })).not.toBe(buildCacheKey(inputs));
});

it("reuses completed builds before staging and rejects changed artifacts", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-cache-"));
  try {
    const directory = NodePath.join(root, "attempt");
    NodeFS.mkdirSync(directory);
    const artifact = NodePath.join(directory, "runtime.tar.gz");
    NodeFS.writeFileSync(artifact, "verified runtime");
    NodeFS.writeFileSync(
      NodePath.join(directory, "build-cache.json"),
      JSON.stringify({ schema: 1, cacheKey: "inputs", artifacts: artifactDigests([artifact]) }),
    );
    expect(findCachedBuild(root, "inputs")).toBe(directory);
    expect(findCachedBuild(root, "other inputs")).toBeUndefined();
    NodeFS.writeFileSync(artifact, "modified runtime");
    expect(findCachedBuild(root, "inputs")).toBeUndefined();
    NodeFS.rmSync(artifact);
    expect(findCachedBuild(root, "inputs")).toBeUndefined();
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("excludes ambient build settings and origins from local builds", () => {
  const clean = localDesktopBuildEnvironment({ HOME: "/fixture", PATH: "/bin" });
  const contaminated = localDesktopBuildEnvironment({
    HOME: "/fixture",
    PATH: "/bin",
    VITE_HTTP_URL: "http://localhost",
    VITE_WS_URL: "ws://localhost",
    VITE_RELEASE_CHANNEL: "preview",
    VITE_HOSTED_APP_URL: "https://preview.test",
    APP_VERSION: "wrong",
    VERCEL_ENV: "production",
    VERCEL_URL: "preview.test",
    NODE_ENV: "development",
    NODE_OPTIONS: "--require /untrusted.cjs",
  });
  expect(contaminated).toEqual(clean);
  expect(contaminated).not.toHaveProperty("VITE_HTTP_URL");
  expect(contaminated).not.toHaveProperty("VITE_WS_URL");
});

it.skipIf(!hasProcfs).each([".activation-claimed", ".preparation-active"])(
  "reclaims %s only when its PID and start time no longer identify an owner",
  async (name) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prepared-owner-"));
    try {
      const marker = NodePath.join(root, name);
      await claimPreparedOutput(marker);
      await expect(claimPreparedOutput(marker)).rejects.toThrow("active");
      const ownerFile = NodePath.join(marker, "owner.json");
      const owner = JSON.parse(NodeFS.readFileSync(ownerFile, "utf8"));
      NodeFS.writeFileSync(ownerFile, JSON.stringify({ ...owner, startTime: "previous-process" }));
      await expect(claimPreparedOutput(marker)).resolves.toBeUndefined();
      NodeFS.writeFileSync(ownerFile, JSON.stringify({ ...owner, pid: 2147483647 }));
      await expect(claimPreparedOutput(marker)).resolves.toBeUndefined();
      NodeFS.writeFileSync(ownerFile, "{");
      NodeFS.utimesSync(marker, 1, 1);
      await expect(claimPreparedOutput(marker)).resolves.toBeUndefined();
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

it("invalidates cached builds after a lockfile, local config, or dependency install change", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "build-install-"));
  try {
    NodeFS.mkdirSync(NodePath.join(root, "apps/web"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(root, "node_modules"));
    const identity = () => buildCacheKey(localBuildInstallIdentity(root));
    for (const name of ["pnpm-lock.yaml", "node_modules/.modules.yaml", ".env.local"]) {
      const before = identity();
      NodeFS.writeFileSync(NodePath.join(root, name), "changed input");
      expect(identity()).not.toBe(before);
    }
    const before = identity();
    NodeFS.renameSync(NodePath.join(root, "node_modules"), NodePath.join(root, "old-modules"));
    NodeFS.mkdirSync(NodePath.join(root, "node_modules"));
    NodeFS.copyFileSync(
      NodePath.join(root, "old-modules/.modules.yaml"),
      NodePath.join(root, "node_modules/.modules.yaml"),
    );
    expect(identity()).not.toBe(before);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("retries preparation interop stalls, bounds attempts, and preserves deterministic failures", async () => {
  const transient = new Error("accept4 failed 110");
  const run = vi.fn().mockRejectedValueOnce(transient).mockResolvedValue("prepared");
  await expect(retryPreparationInterop(run)).resolves.toBe("prepared");
  expect(run).toHaveBeenCalledTimes(2);
  const stalled = vi.fn().mockRejectedValue(transient);
  await expect(retryPreparationInterop(stalled)).rejects.toBe(transient);
  expect(stalled).toHaveBeenCalledTimes(3);
  const failure = new Error("Unowned candidate");
  const invalid = vi.fn().mockRejectedValue(failure);
  await expect(retryPreparationInterop(invalid)).rejects.toBe(failure);
  expect(invalid).toHaveBeenCalledTimes(1);
});

it.skipIf(!hasProcfs)(
  "prunes crashed preparations and activations while retaining a live owner",
  async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "prune-prepared-"));
    try {
      for (let index = 0; index < 6; index++) {
        const output = NodePath.join(root, String(index));
        NodeFS.mkdirSync(output);
        NodeFS.writeFileSync(
          NodePath.join(output, "config.json"),
          JSON.stringify({ output, updatePath: "wsl-only" }),
        );
        if (index >= 2)
          NodeFS.writeFileSync(
            NodePath.join(output, "build-cache.json"),
            JSON.stringify({ schema: 1 }),
          );
        if (index < 3) {
          const marker = NodePath.join(
            output,
            index === 1 ? ".activation-claimed" : ".preparation-active",
          );
          await claimPreparedOutput(marker);
          if (index < 2)
            NodeFS.writeFileSync(
              NodePath.join(marker, "owner.json"),
              JSON.stringify({ platform: "linux", pid: 2147483647, startTime: "dead" }),
            );
        }
        NodeFS.utimesSync(output, index + 1, index + 1);
      }
      const foreign = NodePath.join(root, "database-backups/statev2.sqlite");
      NodeFS.mkdirSync(NodePath.dirname(foreign));
      NodeFS.writeFileSync(foreign, "made by hand");
      NodeFS.utimesSync(NodePath.dirname(foreign), 1, 1);
      await prunePreparedOutputs(root, NodePath.join(root, "5"), NodePath.join(root, "evidence"));
      expect(NodeFS.existsSync(NodePath.join(root, "0"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(root, "1"))).toBe(false);
      for (const index of [2, 3, 4, 5])
        expect(NodeFS.existsSync(NodePath.join(root, String(index)))).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(root, "evidence/0/config.json"))).toBe(true);
      expect(NodeFS.existsSync(foreign)).toBe(true);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

it("backs up the database unless installed and candidate migrations are provably identical", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "migration-backup-"));
  const git = async (...args: string[]) => {
    const result = NodeChildProcess.spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  const commit = async () => {
    await git("add", ".");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  try {
    await git("init");
    const persistence = NodePath.join(root, "apps/server/src/persistence");
    NodeFS.mkdirSync(NodePath.join(persistence, "Migrations"), { recursive: true });
    const registryFile = NodePath.join(persistence, "Migrations.ts");
    const registry = (imports: string, entries: string, startup = "start();") =>
      NodeFS.writeFileSync(
        registryFile,
        `import Migration0001 from "./Migrations/001_Initial.ts";\n${imports}\nconst entries = [\n  [1, "Initial", Migration0001, true],\n${entries}];\n${startup}\n`,
      );
    const newImport = 'import Migration0002 from "./Migrations/002_New.ts";\n';
    const newEntry = '  [2, "New", Migration0002, false],\n';
    registry("", "");
    const lockfile = NodePath.join(root, "pnpm-lock.yaml");
    NodeFS.writeFileSync(
      lockfile,
      "importers:\n  apps/server:\n    dependencies:\n      effect:\n        specifier: 4.1.3\n        version: 4.1.3\n",
    );
    const migration = NodePath.join(persistence, "Migrations/001_Initial.ts");
    NodeFS.writeFileSync(migration, "initial");
    const installed = await commit();
    NodeFS.writeFileSync(NodePath.join(root, "web.ts"), "new UI");
    const unchanged = await commit();
    expect(await databaseBackupDecision(git, installed, unchanged)).toMatchObject({
      required: false,
      reason: "migration-set-unchanged",
      installedCommit: installed,
    });
    expect(await databaseBackupDecision(git, unchanged, unchanged)).toMatchObject({
      required: false,
    });
    for (const unknown of [undefined, "f".repeat(40)])
      expect(await databaseBackupDecision(git, unknown, unchanged)).toMatchObject({
        required: true,
        reason: "installed-history-unavailable",
      });
    NodeFS.writeFileSync(NodePath.join(persistence, "Sqlite.ts"), "startup migration helper");
    const startup = await commit();
    expect(await databaseBackupDecision(git, unchanged, startup)).toMatchObject({
      required: true,
      reason: "migration-runtime-changed",
    });
    NodeFS.appendFileSync(lockfile, "      other: 1.0.0\n");
    const unrelatedDependency = await commit();
    expect(await databaseBackupDecision(git, startup, unrelatedDependency)).toMatchObject({
      required: false,
    });
    NodeFS.writeFileSync(
      lockfile,
      NodeFS.readFileSync(lockfile, "utf8").replaceAll("4.1.3", "4.1.4"),
    );
    const effectChanged = await commit();
    expect(await databaseBackupDecision(git, unrelatedDependency, effectChanged)).toMatchObject({
      required: true,
      reason: "migration-runtime-changed",
    });
    NodeFS.rmSync(lockfile);
    const unknownEffect = await commit();
    expect(await databaseBackupDecision(git, unknownEffect, unknownEffect)).toMatchObject({
      required: true,
      reason: "migration-set-unavailable",
    });
    NodeFS.writeFileSync(
      lockfile,
      "importers:\n  apps/server:\n    dependencies:\n      effect:\n        specifier: 4.1.3\n        version: 4.1.3\n",
    );
    NodeFS.writeFileSync(NodePath.join(persistence, "Migrations/002_New.ts"), "new migration");
    NodeFS.writeFileSync(NodePath.join(persistence, "Migrations/002_New.test.ts"), "its test");
    registry(newImport, newEntry);
    const added = await commit();
    expect(await databaseBackupDecision(git, installed, added)).toMatchObject({
      required: true,
      reason: "migration-runtime-changed",
    });
    expect(await databaseBackupDecision(git, startup, added)).toMatchObject({
      required: true,
      reason: "migration-set-changed",
    });
    expect(await databaseBackupDecision(git, added, installed)).toMatchObject({ required: true });
    for (const [imports, entries, code] of [
      [newImport, newEntry, "rewriteData();"],
      [newImport, newEntry, "start();\nrewriteData();"],
      [newImport, '  [2, "Other", Migration0002, false],\n', undefined],
      [newImport, "", undefined],
    ] as const) {
      registry(imports, entries, code);
      expect(await databaseBackupDecision(git, startup, await commit())).toMatchObject({
        required: true,
        reason: "migration-runtime-changed",
      });
    }
    registry(newImport, newEntry);
    NodeFS.writeFileSync(migration, "edited historical migration");
    const edited = await commit();
    expect(await databaseBackupDecision(git, added, edited)).toMatchObject({
      required: true,
      reason: "migration-runtime-changed",
    });
    NodeFS.rmSync(registryFile);
    const missing = await commit();
    expect(await databaseBackupDecision(git, missing, missing)).toMatchObject({
      required: true,
      reason: "migration-set-unavailable",
    });
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("does not retry a staging timeout but retries timeouts for explicitly idempotent probes", async () => {
  const timeout = new Error("powershell.exe timed out after 300000ms");
  const staging = vi.fn().mockRejectedValue(timeout);
  await expect(retryPreparationInterop(staging)).rejects.toBe(timeout);
  expect(staging).toHaveBeenCalledTimes(1);
  const probe = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValue("alive");
  await expect(retryPreparationInterop(probe, true)).resolves.toBe("alive");
  expect(probe).toHaveBeenCalledTimes(2);
});

it("requires backups for destructive pending migrations and uncertain histories", () => {
  const manifest = [
    [1, "Initial"],
    [2, "Addition"],
    [3, "Cleanup"],
  ] as const;
  const classifications = manifest.map(([id, name]) => ({ id, name, destructive: id === 3 }));
  const ledger = manifest.map(([id, name]) => ({ id, name }));
  expect(classifyDatabaseBackup(manifest, classifications, ledger)).toEqual({
    required: false,
    reason: "migration-set-unchanged",
  });
  expect(
    classifyDatabaseBackup(manifest.slice(0, 2), classifications.slice(0, 2), ledger.slice(0, 1)),
  ).toEqual({ required: false, reason: "additive-migrations-only" });
  expect(classifyDatabaseBackup(manifest, classifications, ledger.slice(0, 2))).toEqual({
    required: true,
    reason: "destructive-migrations",
  });
  for (const recorded of [
    null,
    [ledger[0]!, ledger[2]!],
    [{ id: 4, name: "Future" }],
    [{ id: 1, name: "Other" }],
  ])
    expect(classifyDatabaseBackup(manifest, classifications, recorded).required).toBe(true);
  expect(classifyDatabaseBackup(manifest, classifications.slice(1), ledger).required).toBe(true);
  expect(
    classifyDatabaseBackup(
      manifest,
      classifications.map((entry) => ({ ...entry, name: "Wrong" })),
      ledger,
    ).required,
  ).toBe(true);
});

/** The packaged worker beside an installed app with one migration; each test adds a pending one. */
function backupFixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "worker-backup-"));
  const packaging = NodeChildProcess.spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "const source = process.argv[1]; process.argv[1] = 'worker-packaging-fixture'; const {writeLocalUpdateWorker} = await import(source); await writeLocalUpdateWorker(process.argv[2], process.argv[3]);",
      NodePath.join(import.meta.dirname, "update-local-desktop.ts"),
      NodePath.resolve(import.meta.dirname, ".."),
      root,
    ],
    { encoding: "utf8" },
  );
  expect(packaging.status, packaging.stderr).toBe(0);
  const reader = NodePath.join(root, "database-migrations.mjs");
  const packaged = NodeFS.readFileSync(reader, "utf8");
  const archive = NodePath.join(root, "runtime.tar.gz");
  NodeFS.writeFileSync(archive, "verified installed runtime");
  const receipt = NodePath.join(root, "installed.json");
  NodeFS.writeFileSync(
    receipt,
    JSON.stringify({ commit: "installed", digest: artifactDigests([archive])[archive] }),
  );
  const makeHome = (name: string) => {
    const userdata = NodePath.join(root, name, "userdata");
    NodeFS.mkdirSync(userdata, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(userdata, "settings.json"), "{}");
    const database = NodePath.join(userdata, "statev2.sqlite");
    const db = new NodeSqlite.DatabaseSync(database);
    db.exec(
      "CREATE TABLE effect_sql_migrations(migration_id INTEGER PRIMARY KEY, name TEXT); INSERT INTO effect_sql_migrations VALUES (1, 'Initial')",
    );
    db.close();
    return database;
  };
  const database = makeHome("home");
  const backups = NodePath.join(root, "backups");
  NodeFS.mkdirSync(backups);
  let updates = 0;
  return {
    root,
    database,
    backups,
    makeHome,
    retire() {
      return NodeChildProcess.spawnSync(
        process.execPath,
        [
          NodePath.join(root, "worker.mjs"),
          "--worker",
          "retire-backups",
          NodePath.join(root, "config.json"),
        ],
        { encoding: "utf8" },
      );
    },
    /** An earlier update's folder, holding a database copy of the given age unless it has none. */
    earlier(digit: string, hours?: number, source: string | null = database) {
      const directory = NodePath.join(backups, digit.repeat(40), "backup-wsl");
      NodeFS.mkdirSync(directory, { recursive: true });
      const stat = source === null ? undefined : NodeFS.statSync(source, { bigint: true });
      if (source !== null)
        NodeFS.writeFileSync(
          NodePath.join(backups, digit.repeat(40), "backup-source.json"),
          JSON.stringify({
            database: NodeFS.realpathSync(source),
            file: `${stat!.ino}-${stat!.birthtimeNs}`,
          }),
        );
      const copy = NodePath.join(directory, "statev2.sqlite");
      if (hours !== undefined) {
        NodeFS.writeFileSync(copy, `copy ${digit}`);
        const at = NodeFS.statSync(copy).mtimeMs / 1000 - hours * 3600;
        NodeFS.utimesSync(copy, at, at);
      }
      return copy;
    },
    backUp(
      pending: "additive" | "destructive" | "unclassified" | "none",
      options: {
        home?: string;
        installedCommit?: string;
        backupTimeoutMs?: number;
        nodeOptions?: string;
        windowsDisk?: { drive: string; freeBytes: number; holdsLinux: boolean };
      } = {},
    ) {
      const classified =
        pending === "unclassified" ? "" : `destructive: ${pending === "destructive"}`;
      const metadata =
        pending === "none"
          ? `export const migrationManifest = [[1, "Initial"]];
export const migrationClassifications = [{id: 1, name: "Initial", destructive: true}];`
          : `export const migrationManifest = [[1, "Initial"], [2, "New"]];
export const migrationClassifications = [{id: 1, name: "Initial", destructive: true}, {id: 2, name: "New", ${classified}}];`;
      NodeFS.writeFileSync(
        reader,
        packaged.replace(
          /export const migrationManifest = .*;\nexport const migrationClassifications = .*;/,
          metadata,
        ),
      );
      const wslBackupRoot = NodePath.join(backups, `${"f".repeat(39)}${++updates}`);
      const config = NodePath.join(root, "config.json");
      NodeFS.writeFileSync(
        NodePath.join(root, "activation-state.json"),
        JSON.stringify({ windowsDisk: options.windowsDisk }),
      );
      NodeFS.writeFileSync(
        config,
        JSON.stringify({
          wslHome: NodePath.join(root, options.home ?? "home"),
          wslBackupRoot,
          installedReceipt: receipt,
          installedRuntimeArchive: archive,
          backupTimeoutMs: options.backupTimeoutMs,
          databaseBackup: {
            required: true,
            reason: "migration-set-changed",
            installedCommit: options.installedCommit ?? "installed",
          },
        }),
      );
      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [NodePath.join(root, "worker.mjs"), "--worker", "backup", config],
        {
          encoding: "utf8",
          env: { ...process.env, NODE_OPTIONS: options.nodeOptions ?? "" },
        },
      );
      return {
        status: result.status,
        stderr: result.stderr,
        copy: NodePath.join(wslBackupRoot, "backup-wsl/statev2.sqlite"),
        settings: NodePath.join(wslBackupRoot, "backup-wsl/settings.json"),
        receipt: result.status === 0 ? JSON.parse(result.stdout).databaseBackup : undefined,
      };
    },
    [Symbol.dispose]() {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

const exists = (file: string) => NodeFS.existsSync(file);

it.each([
  ["additive", "installed", false, "additive-migrations-only"],
  ["none", "installed", false, "migration-set-unchanged"],
  ["destructive", "installed", true, "destructive-migrations"],
  ["unclassified", "installed", true, "database-migrations-unavailable"],
  ["additive", "wrong", true, "installed-runtime-unverified"],
] as const)(
  "given a recent copy, pending migrations: %s, installed commit: %s, makes a new one: %s",
  (pending, installedCommit, ran, reason) => {
    using fixture = backupFixture();
    const recent = fixture.earlier("a", 23);
    const result = fixture.backUp(pending, { installedCommit });
    expect(result.status, result.stderr).toBe(0);
    expect(result.receipt).toMatchObject({ ran, reason });
    expect(exists(result.copy)).toBe(ran);
    expect(exists(recent)).toBe(true);
  },
);

it("keeps the last database copy through updates that make none, and says where it is", () => {
  using fixture = backupFixture();
  const last = fixture.earlier("a", 5);
  fixture.backUp("additive");
  const { receipt, settings } = fixture.backUp("none");
  expect(NodeFS.readFileSync(last, "utf8")).toBe("copy a");
  expect(exists(settings)).toBe(true);
  const at = NodeFS.statSync(last).mtime.toISOString().slice(0, 16).replace("T", " ");
  expect(receipt.summary).toBe(
    `No new copy of the Linux database was made, because this update has no destructive migration. Newest copy: ${at} UTC, ${last}.`,
  );
  expect(receipt.warning).toBeUndefined();
});

it("keeps the copy from before a migration until an update is verified", () => {
  using fixture = backupFixture();
  const first = fixture.backUp("destructive");
  expect(first.status, first.stderr).toBe(0);
  const twoDaysAgo = NodeFS.statSync(first.copy).mtimeMs / 1000 - 48 * 3600;
  NodeFS.utimesSync(first.copy, twoDaysAgo, twoDaysAgo);
  const db = new NodeSqlite.DatabaseSync(fixture.database);
  db.exec("INSERT INTO effect_sql_migrations VALUES (2, 'New')");
  // A migration, VACUUM and a reopened file are still the same database.
  db.exec("PRAGMA journal_mode = WAL; ALTER TABLE effect_sql_migrations ADD COLUMN at; VACUUM");
  db.close();

  const retry = fixture.backUp("destructive");
  expect(retry.receipt).toMatchObject({ ran: false, copies: [first.copy] });
  const before = new NodeSqlite.DatabaseSync(first.copy, { readOnly: true });
  expect(before.prepare("SELECT name FROM effect_sql_migrations").all()).toEqual([
    { name: "Initial" },
  ]);
  before.close();

  const replaced = fixture.backUp("unclassified");
  expect(replaced.receipt.copies).toEqual([replaced.copy, first.copy]);
  const retired = fixture.retire();
  expect(retired.status, retired.stderr).toBe(0);
  expect([first.copy, retry.settings, replaced.copy].map(exists)).toEqual([false, false, false]);
});

it("removes only copies of its own database", () => {
  using fixture = backupFixture();
  const other = fixture.earlier("a", 48, fixture.makeHome("second"));
  const unknown = fixture.earlier("b", 48, null);
  const foreign = NodePath.join(fixture.backups, "database-backups/statev2.sqlite");
  NodeFS.mkdirSync(NodePath.dirname(foreign));
  NodeFS.writeFileSync(foreign, "made by hand");
  const made = fixture.backUp("destructive");
  expect(made.receipt.copies).toEqual([made.copy]);
  expect(made.receipt.warning).toContain(unknown);
  expect(made.receipt.warning).not.toContain(other);
  const retired = fixture.retire();
  expect(retired.status, retired.stderr).toBe(0);
  expect([other, unknown, foreign, made.copy].map(exists)).toEqual([true, true, true, false]);
});

it("removes nothing when the home leads to another database by then", () => {
  using fixture = backupFixture();
  const linked = NodePath.join(fixture.root, "linked");
  NodeFS.symlinkSync(NodePath.join(fixture.root, "home"), linked);
  const other = fixture.earlier("a", 5, fixture.makeHome("second"));
  const made = fixture.backUp("destructive", { home: "linked" });
  expect(made.status, made.stderr).toBe(0);
  NodeFS.unlinkSync(linked);
  NodeFS.symlinkSync(NodePath.join(fixture.root, "second"), linked);
  const retired = fixture.retire();
  expect(retired.status).not.toBe(0);
  expect(retired.stderr).toContain("leads to another database");
  expect([other, made.copy].map(exists)).toEqual([true, true]);
});

it("keeps the copy of a database that was moved aside and started again", () => {
  using fixture = backupFixture();
  const damaged = fixture.backUp("destructive");
  NodeFS.renameSync(fixture.database, `${fixture.database}.damaged`);
  fixture.makeHome("home");
  const made = fixture.backUp("destructive");
  expect(made.receipt.copies).toEqual([made.copy]);
  expect(made.receipt.warning).toContain(damaged.copy);
  expect(fixture.retire().status).toBe(0);
  expect([damaged.copy, made.copy].map(exists)).toEqual([true, false]);
});

it("treats a migration as destructive when its code can lose data, whatever the registry says", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "migration-risk-"));
  try {
    const persistence = NodePath.join(root, "apps/server/src/persistence");
    NodeFS.mkdirSync(NodePath.join(persistence, "Migrations"), { recursive: true });
    const body = (sql: string) =>
      `import * as Effect from "effect/Effect";\nimport * as SqlClient from "effect/sql/SqlClient";\n\n// Runs once after an update.\nexport default Effect.gen(function* () {\n  const sql = yield* SqlClient.SqlClient;\n  yield* sql\`${sql}\`;\n});\n`;
    NodeFS.writeFileSync(
      NodePath.join(persistence, "Migrations/001_ClearOldRows.ts"),
      body("\n    delete\n    from notes WHERE archived_at IS NOT NULL\n  "),
    );
    NodeFS.writeFileSync(
      NodePath.join(persistence, "Migrations/002_Index.ts"),
      body("CREATE INDEX notes_at ON notes(at)"),
    );
    NodeFS.writeFileSync(
      NodePath.join(persistence, "Migrations.ts"),
      `const entries = [[1, "ClearOldRows"], [2, "Index"], [3, "Absent"]];
export const migrationManifest = entries;
export const migrationClassifications = entries.map(([id, name]) => ({ id, name, destructive: false }));`,
    );
    NodeFS.writeFileSync(
      NodePath.join(persistence, "databaseMigrationHead.ts"),
      "export function recordedMigrations() {}",
    );
    await writeLocalUpdateWorker(root, root);
    const packaged = await import(
      NodeURL.pathToFileURL(NodePath.join(root, "database-migrations.mjs")).href
    );
    expect(
      packaged.migrationClassifications.map((entry: { destructive: boolean }) => entry.destructive),
    ).toEqual([true, false, true]);

    const file = NodePath.join(root, "migration.ts");
    const risky = (sql: string) => {
      NodeFS.writeFileSync(file, body(sql));
      return migrationMayLoseData(file);
    };
    for (const sql of [
      "DROP TABLE notes",
      "alter table notes\n drop column body",
      "ALTER TABLE notes DROP body",
      "UPDATE notes SET body = ''",
      "REPLACE INTO notes VALUES (1)",
      "insert or\n replace into notes VALUES (1)",
      "ALTER TABLE notes RENAME TO old_notes",
    ])
      expect(risky(sql), sql).toBe(true);
    for (const sql of [
      "DROP INDEX notes_at",
      "drop trigger if exists t",
      "DROP VIEW v",
      "CREATE TABLE a (b REFERENCES c ON DELETE CASCADE ON UPDATE CASCADE)",
      "CREATE TRIGGER t AFTER UPDATE OF body ON notes BEGIN SELECT 1; END",
      "CREATE TRIGGER t AFTER DELETE ON notes BEGIN SELECT 1; END",
    ])
      expect(risky(sql), sql).toBe(false);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("does not count an interrupted copy, and removes it once nothing can be writing it", () => {
  using fixture = backupFixture();
  // Kills the worker once the database is copied and the settings are next.
  const preload = NodePath.join(fixture.root, "preload.mjs");
  NodeFS.writeFileSync(
    preload,
    'import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; fs.cpSync = () => process.kill(process.pid, "SIGKILL"); syncBuiltinESMExports();',
  );
  const interrupted = fixture.backUp("destructive", { nodeOptions: `--import=${preload}` });
  expect(interrupted.status).toBeNull();
  expect(exists(`${interrupted.copy}.partial`)).toBe(true);
  const next = fixture.backUp("additive");
  expect(next.receipt.copies).toEqual([]);
  // Its writer may still be alive.
  expect(fixture.retire().status).toBe(0);
  expect(exists(`${interrupted.copy}.partial`)).toBe(true);
  const old = NodeFS.statSync(`${interrupted.copy}.partial`).mtimeMs / 1000 - 16 * 60;
  NodeFS.utimesSync(`${interrupted.copy}.partial`, old, old);
  expect(fixture.retire().status).toBe(0);
  expect(exists(`${interrupted.copy}.partial`)).toBe(false);
});

it("blocks a required snapshot on low space and skips safe updates", () => {
  using fixture = backupFixture();
  const windowsDisk = { drive: "D:", freeBytes: 1024 ** 3, holdsLinux: true };
  const safe = fixture.backUp("additive", { windowsDisk });
  expect(safe.receipt).toMatchObject({ ran: false, reason: "additive-migrations-only" });
  const blocked = fixture.backUp("destructive", { windowsDisk });
  expect(blocked.status).not.toBe(0);
  expect(blocked.stderr).toContain("Windows disk D:");
  expect(exists(blocked.copy)).toBe(false);
});

it("names the earlier copy when a required new one fails", () => {
  using fixture = backupFixture();
  const old = fixture.earlier("a", 48);
  const failed = fixture.backUp("destructive", { backupTimeoutMs: 1 });
  expect(failed.status).not.toBe(0);
  expect(failed.stderr).toContain(`verified update removes it: ${old}`);
  expect(exists(old)).toBe(true);
});

it("publishes the update marker SSH launches wait on", () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-marker-"));
  try {
    publishUpdateMarker(home, 1_000);
    const marker = NodePath.join(home, "runtime", DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE);
    expect(JSON.parse(NodeFS.readFileSync(marker, "utf8"))).toEqual({
      startedAt: 1_000,
      expiresAt: 1_000 + DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
    });
    expect(NodeFS.readdirSync(NodePath.dirname(marker))).toEqual([
      DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
    ]);
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
});

const sha256 = (content: string) => NodeCrypto.createHash("sha256").update(content).digest("hex");

const commandFor = (home: string, digest: string) =>
  `#!/bin/sh\napp='${home}/wsl-runtime/sha256-${digest}/weave'\nexec "$app" "$@"\n`;

function commandFixture(previous: string | null) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-command-"));
  const home = NodePath.join(root, ".weave");
  const shim = NodePath.join(home, "command/weavewing");
  const saved = NodePath.join(root, "output/command-rollback");
  const write = (content: string) => {
    NodeFS.mkdirSync(NodePath.dirname(shim), { recursive: true });
    NodeFS.writeFileSync(shim, content, { mode: 0o755 });
  };
  if (previous !== null) write(previous);
  return {
    home,
    shim,
    saved,
    write,
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

it.each([
  ["a desktop that wrote none", null],
  ["the command it had", '#!/bin/sh\nexec /home/me/.weave/wsl-runtime/sha256-old/t3 "$@"\n'],
] as const)("rolls the WSL command back to %s", async (_name, previous) => {
  using fixture = commandFixture(previous);
  const published = commandFor(fixture.home, "new");
  expect(snapshotCommandShim(fixture.home, fixture.saved, sha256(published))).toEqual({
    existed: previous !== null,
  });
  // The candidate desktop pointed the command at its runtime once that was healthy.
  fixture.write(published);
  expect(await verifyCommandShim(fixture.home, "new", () => Promise.resolve())).toMatchObject({
    matches: true,
    retried: false,
  });

  expect(restoreCommandShim(fixture.home, fixture.saved)).toMatchObject({ restored: true });

  if (previous === null) expect(NodeFS.existsSync(fixture.shim)).toBe(false);
  else {
    expect(NodeFS.readFileSync(fixture.shim, "utf8")).toBe(previous);
    expect(NodeFS.statSync(fixture.shim).mode & 0o777).toBe(0o755);
  }
  expect(NodeFS.readdirSync(NodePath.dirname(fixture.shim))).toEqual(
    previous === null ? [] : ["weavewing"],
  );
});

it("rolls back a command published before any probe read it back", async () => {
  const { renderWslCommandShim } = await import(
    new URL("../apps/desktop/src/wsl/DesktopWslEnvironment.ts", import.meta.url).href
  );
  using fixture = commandFixture(
    '#!/bin/sh\nexec /home/me/.weave/wsl-runtime/sha256-old/t3 "$@"\n',
  );
  const published = renderWslCommandShim(NodePath.dirname(fixture.home), "sha256-new");
  const expectedSha256 = NodeCrypto.createHash("sha256").update(published).digest("hex");
  snapshotCommandShim(fixture.home, fixture.saved, expectedSha256);
  // The candidate desktop published its command, and the rollback began before a health probe ran.
  fixture.write(published);

  expect(restoreCommandShim(fixture.home, fixture.saved)).toMatchObject({ restored: true });

  expect(NodeFS.readFileSync(fixture.shim, "utf8")).toContain("sha256-old");
});

it.each([
  [
    "a custom command written after the activation published its own",
    '#!/bin/sh\nexec /opt/custom/weave "$@"\n',
  ],
  // It names the candidate runtime, so a check of the `app=` line alone would take it for ours.
  [
    "a wrapper around the candidate runtime that the activation never wrote",
    (home: string) => `#!/bin/sh\nset -e\n${commandFor(home, "new")}`,
  ],
] as const)("leaves %s when rolling back", async (_name, content) => {
  using fixture = commandFixture(null);
  snapshotCommandShim(fixture.home, fixture.saved, sha256(commandFor(fixture.home, "new")));
  fixture.write(commandFor(fixture.home, "new"));
  const custom = typeof content === "string" ? content : content(fixture.home);
  fixture.write(custom);

  expect(restoreCommandShim(fixture.home, fixture.saved)).toMatchObject({ restored: false });

  expect(NodeFS.readFileSync(fixture.shim, "utf8")).toBe(custom);
});

it.each([
  ["publishes the command once more", true],
  ["reports a command still on the previous runtime", false],
] as const)("when the WSL command misses the activated runtime, %s", async (_name, publishes) => {
  using fixture = commandFixture(null);
  snapshotCommandShim(fixture.home, fixture.saved);
  fixture.write(commandFor(fixture.home, "old"));
  let publishCount = 0;

  const result = await verifyCommandShim(fixture.home, "new", async () => {
    publishCount += 1;
    if (publishes) fixture.write(commandFor(fixture.home, "new"));
  });

  expect(publishCount).toBe(1);
  expect(result).toMatchObject({
    matches: publishes,
    retried: true,
    target: NodePath.join(
      fixture.home,
      "wsl-runtime",
      `sha256-${publishes ? "new" : "old"}`,
      "weave",
    ),
  });
});

it("does not count a command SSH would skip for lacking the execute bit", async () => {
  using fixture = commandFixture(null);
  fixture.write(commandFor(fixture.home, "new"));
  NodeFS.chmodSync(fixture.shim, 0o644);

  const result = await verifyCommandShim(fixture.home, "new", () => Promise.resolve());

  expect(result).toMatchObject({ matches: false, retried: true, target: null });
});

it("leaves the WSL command alone when no snapshot was taken", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-command-"));
  try {
    const shim = NodePath.join(root, ".weave/command/weavewing");
    NodeFS.mkdirSync(NodePath.dirname(shim), { recursive: true });
    NodeFS.writeFileSync(shim, "current");
    expect(restoreCommandShim(NodePath.join(root, ".weave"), NodePath.join(root, "none"))).toEqual({
      restored: false,
    });
    expect(NodeFS.readFileSync(shim, "utf8")).toBe("current");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("accepts upstream tags, weavewing release tags, and commit SHAs in source-tag", () => {
  expect(parseMonitorSourceRef("v0.1.10-nightly.20261115.4736\n", "source-tag")).toBe(
    "refs/tags/v0.1.10-nightly.20261115.4736",
  );
  expect(parseMonitorSourceRef("weavewing-v0.2.0-nightly.20261206.1", "source-tag")).toBe(
    "refs/tags/weavewing-v0.2.0-nightly.20261206.1",
  );
  expect(parseMonitorSourceRef("7a25336753", "source-tag")).toBe("7a25336753");
  expect(() => parseMonitorSourceRef("--all", "source-tag")).toThrow(
    "source-tag must contain the release tag or commit SHA the monitors came from.",
  );
  expect(() => parseMonitorSourceRef("main", "source-tag")).toThrow();
});

it.skipIf(!hasProcfs)(
  "verifies a .weave runtime and command shim while a pre-migration install keeps userdata in .t3",
  async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "update-t3-home-"));
    const legacyHome = NodePath.join(root, ".t3");
    const weaveHome = NodePath.join(root, ".weave");
    const runtime = NodePath.join(weaveHome, "wsl-runtime/sha256-fixture/weave");
    const shim = NodePath.join(weaveHome, "command/weavewing");
    NodeFS.mkdirSync(NodePath.dirname(runtime), { recursive: true });
    NodeFS.mkdirSync(NodePath.dirname(shim), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(legacyHome, "userdata"), { recursive: true });
    NodeFS.copyFileSync(process.execPath, runtime);
    NodeFS.writeFileSync(shim, `#!/bin/sh\napp='${runtime}'\nexec "$app" "$@"\n`, { mode: 0o755 });
    const child = NodeChildProcess.spawn(
      runtime,
      ["-e", 'process.stdin.resume(); process.stdout.write("ready")'],
      { stdio: "pipe" },
    );
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout!.once("data", () => resolve());
        child.once("error", reject);
      });
      NodeFS.writeFileSync(
        NodePath.join(legacyHome, "userdata/server-runtime.json"),
        JSON.stringify({ pid: child.pid, port: 3774 }),
      );
      NodeFS.writeFileSync(NodePath.join(legacyHome, "userdata/environment-id"), "original");
      using _fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(Response.json({ environmentId: "original" }));
      expect(await runtimeHealth(legacyHome, "fixture", "original")).toMatchObject({
        healthy: true,
        pid: child.pid,
        environmentId: "original",
        commandMatches: true,
      });
      expect(await verifyCommandShim(legacyHome, "fixture", async () => {})).toMatchObject({
        matches: true,
        retried: false,
        target: runtime,
      });
    } finally {
      child.stdin!.end();
      await exited;
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);
