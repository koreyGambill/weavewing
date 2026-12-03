/* oxlint-disable t3code/no-global-process-runtime -- Runs in the packaged engine before an Effect runtime exists. */
// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics globalDate:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeV8 from "node:v8";
import * as NodeZlib from "node:zlib";
import * as NodeURL from "node:url";

export const runtimeIdentity = () =>
  [
    process.versions.electron,
    process.version,
    process.platform,
    process.arch,
    NodeV8.cachedDataVersionTag(),
  ].join("-");

// Node 24's portable key is CRC32 of the one-byte ESM type followed by the relative filename.
// Generation verifies this against files produced by the packaged engine before shipping them.
export const cacheKey = (active: string, filename: string) =>
  NodeZlib.crc32(NodePath.relative(active, filename), NodeZlib.crc32(Buffer.from([1])))
    .toString(16)
    .padStart(8, "0");

export function seedPreparedCache(prepared: string, active: string, runtime: string): boolean {
  try {
    const manifest: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(prepared, "manifest.json"), "utf8"),
    );
    if (
      typeof manifest !== "object" ||
      manifest === null ||
      !("format" in manifest) ||
      manifest.format !== 1 ||
      !("runtime" in manifest) ||
      manifest.runtime !== runtime ||
      !("entries" in manifest) ||
      !Array.isArray(manifest.entries) ||
      manifest.entries.length === 0
    )
      return false;
    for (const entry of manifest.entries) {
      if (
        typeof entry?.module !== "string" ||
        typeof entry?.file !== "string" ||
        !/^[a-f0-9]{8}$/.test(entry.file) ||
        !/^(app|server)\.asar\/apps\/server\/dist\/[^/\\]+\.mjs$/.test(entry.module)
      )
        return false;
      const source = NodePath.join(prepared, entry.file);
      const destination = NodePath.join(
        active,
        cacheKey(active, NodePath.join(NodePath.dirname(prepared), entry.module)),
      );
      try {
        // Node replaces cache files atomically. A directory link would instead allow writes into signed resources.
        if (process.platform === "win32") NodeFS.linkSync(source, destination);
        else NodeFS.symlinkSync(source, destination);
      } catch {}
      if (!NodeFS.existsSync(destination)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const STALE_COMPILE_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1_000;
const COMPILE_CACHE_FILE_PATTERN = /^[a-f0-9]{8}$/;

function isRecognizedCompileCacheDir(dir: string, depth: number): boolean {
  const entries = NodeFS.readdirSync(dir, { withFileTypes: true });
  return entries.every((entry) => {
    if (entry.isDirectory()) {
      return depth < 2 && isRecognizedCompileCacheDir(NodePath.join(dir, entry.name), depth + 1);
    }
    return (
      (entry.isFile() || entry.isSymbolicLink()) && COMPILE_CACHE_FILE_PATTERN.test(entry.name)
    );
  });
}

function newestCacheMtimeMs(dir: string, depth: number): number {
  let newest = NodeFS.lstatSync(dir).mtimeMs;
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const child = NodePath.join(dir, entry.name);
    const stat = NodeFS.lstatSync(child);
    if (stat.mtimeMs > newest) newest = stat.mtimeMs;
    if (entry.isDirectory() && depth < 2) {
      const nested = newestCacheMtimeMs(child, depth + 1);
      if (nested > newest) newest = nested;
    }
  }
  return newest;
}

function isPlainRealDirectory(dir: string): string | null {
  const stat = NodeFS.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  const realDir = NodeFS.realpathSync(dir);
  const expectedDir = NodePath.join(
    NodeFS.realpathSync(NodePath.dirname(dir)),
    NodePath.basename(dir),
  );
  return realDir === expectedDir ? realDir : null;
}

export function pruneStaleCompileCacheDirs(
  parentDir: string,
  keepNames: ReadonlySet<string>,
  options?: {
    readonly maxAgeMs?: number;
    readonly nowMs?: number;
    readonly namePattern?: RegExp;
    readonly ownedAncestorDir?: string;
  },
): number {
  let removed = 0;
  const maxAgeMs = options?.maxAgeMs ?? STALE_COMPILE_CACHE_MAX_AGE_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const cutoff = nowMs - maxAgeMs;
  try {
    if (options?.ownedAncestorDir !== undefined) {
      const realAncestor = isPlainRealDirectory(options.ownedAncestorDir);
      if (realAncestor === null) return 0;
    }
    const realParentDir = isPlainRealDirectory(parentDir);
    if (realParentDir === null) return 0;
    if (options?.ownedAncestorDir !== undefined) {
      const realAncestor = NodeFS.realpathSync(options.ownedAncestorDir);
      const rel = NodePath.relative(realAncestor, realParentDir);
      if (rel === "" || rel.startsWith("..") || NodePath.isAbsolute(rel)) return 0;
    }
    for (const entry of NodeFS.readdirSync(realParentDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || keepNames.has(entry.name)) continue;
      if (entry.name.startsWith("appimage-")) continue;
      if (options?.namePattern && !options.namePattern.test(entry.name)) continue;
      const candidate = NodePath.join(realParentDir, entry.name);
      try {
        if (!isRecognizedCompileCacheDir(candidate, 0)) continue;
        if (newestCacheMtimeMs(candidate, 0) < cutoff) {
          NodeFS.rmSync(candidate, { recursive: true, force: true });
          removed++;
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Concurrent removal or restricted permissions must not prevent enabling this launch's cache.
  }
  return removed;
}

export function enablePreparedServerCache(entry: string, cacheRoot: string): boolean {
  try {
    const archive = entry.match(/^(.*[\\/](?:app|server)\.asar)[\\/]/)?.[1];
    if (!archive) return false;
    const resources = NodeFS.realpathSync(NodePath.dirname(archive));
    // Keep different installations and builds separate without reading or copying their source files.
    const prepared = NodePath.join(resources, "server-compile-cache");
    if (process.env.APPIMAGE && !NodeFS.existsSync(NodePath.join(prepared, "manifest.json")))
      return false;
    const identity = NodeZlib.crc32(resources).toString(16);
    NodeFS.mkdirSync(NodePath.join(cacheRoot, "server"), { recursive: true });
    if (process.env.APPIMAGE) {
      try {
        for (const candidate of NodeFS.readdirSync(NodePath.join(cacheRoot, "server"), {
          withFileTypes: true,
        })) {
          if (!candidate.isDirectory() || !candidate.name.startsWith("appimage-")) continue;
          const abandoned = NodePath.join(cacheRoot, "server", candidate.name);
          let hasStaleLink = false;
          // Node nests files under an engine/UID directory and can replace links with regular files.
          const removable = NodeFS.readdirSync(abandoned, { withFileTypes: true }).every(
            (engine) =>
              engine.isDirectory() &&
              NodeFS.readdirSync(NodePath.join(abandoned, engine.name), {
                withFileTypes: true,
              }).every((file) => {
                if (!/^[a-f0-9]{8}$/.test(file.name)) return false;
                if (!file.isSymbolicLink()) return file.isFile();
                const target = NodeFS.readlinkSync(
                  NodePath.join(abandoned, engine.name, file.name),
                );
                const mount = target.match(/^(.*[\\/]\.mount_[^/\\]+)[\\/]/)?.[1];
                if (
                  !mount ||
                  !NodePath.isAbsolute(target) ||
                  NodePath.basename(NodePath.dirname(target)) !== "server-compile-cache" ||
                  !/^[a-f0-9]{8}$/.test(NodePath.basename(target))
                )
                  return false;
                if (NodeFS.lstatSync(mount, { throwIfNoEntry: false })) return false;
                hasStaleLink = true;
                return true;
              }),
          );
          if (removable && hasStaleLink) NodeFS.rmSync(abandoned, { recursive: true, force: true });
        }
      } catch {
        // Concurrent removal or restricted permissions must not prevent enabling this launch's cache.
      }
    }
    const directory = process.env.APPIMAGE
      ? NodeFS.mkdtempSync(NodePath.join(cacheRoot, "server", "appimage-"))
      : NodePath.join(cacheRoot, "server", identity);
    pruneStaleCompileCacheDirs(
      NodePath.join(cacheRoot, "server"),
      new Set([NodePath.basename(directory)]),
      { namePattern: /^[0-9a-f]{1,8}$/, ownedAncestorDir: cacheRoot },
    );
    if (process.env.APPIMAGE) {
      // Each mount has different module paths; discard its links rather than accumulating caches.
      process.once("exit", () => {
        try {
          NodeFS.rmSync(directory, { recursive: true, force: true });
        } catch {}
      });
    }
    const result = NodeModule.enableCompileCache({
      directory,
      portable: true,
    });
    const active = NodeModule.getCompileCacheDir();
    if (result.status !== NodeModule.constants.compileCacheStatus.ENABLED || !active) return false;
    const seeded = seedPreparedCache(prepared, active, runtimeIdentity());
    if (seeded) Reflect.set(globalThis, Symbol.for("t3code.preparedServerCache"), true);
    return true;
  } catch {
    return false;
  }
}

export async function generatePreparedServerCache(resourcesInput: string): Promise<void> {
  const resources = NodeFS.realpathSync(resourcesInput);
  const prepared = NodePath.join(resources, "server-compile-cache");
  const archive = NodeFS.existsSync(NodePath.join(resources, "server.asar"))
    ? "server.asar"
    : "app.asar";
  const dist = NodePath.join(resources, archive, "apps/server/dist");
  NodeFS.mkdirSync(prepared, { recursive: true });
  const result = NodeModule.enableCompileCache({ directory: prepared, portable: true });
  if (result.status !== NodeModule.constants.compileCacheStatus.ENABLED)
    throw new Error("Cannot enable release compile cache");
  const files = NodeFS.readdirSync(dist);
  const cli = files.find((file) => /^binCli-.*\.mjs$/.test(file));
  if (!cli) throw new Error("Missing bundled server CLI");
  const servers = files.filter((file) => /^server-.*\.mjs$/.test(file));
  if (servers.length > 1) throw new Error("Ambiguous bundled server entry");
  const server = servers[0];
  if (!server) throw new Error("Missing bundled server entry");
  await import(NodeURL.pathToFileURL(NodePath.join(dist, cli)).href);
  // The CLI loads the server dynamically; importing its declarative layers does not launch them.
  await import(NodeURL.pathToFileURL(NodePath.join(dist, server)).href);
  NodeModule.flushCompileCache();
  const active = NodeModule.getCompileCacheDir()!;
  const entries = files
    .filter((file) => file.endsWith(".mjs"))
    .flatMap((file) => {
      const key = cacheKey(active, NodePath.join(dist, file));
      if (!NodeFS.existsSync(NodePath.join(active, key))) return [];
      NodeFS.copyFileSync(NodePath.join(active, key), NodePath.join(prepared, key));
      return [{ module: `${archive}/apps/server/dist/${file}`, file: key }];
    });
  if (![cli, server].every((file) => entries.some((entry) => entry.module.endsWith(`/${file}`))))
    throw new Error("Packaged engine cache key format is unsupported");
  NodeFS.writeFileSync(
    NodePath.join(prepared, "manifest.json"),
    JSON.stringify({ format: 1, runtime: runtimeIdentity(), entries }),
  );
  NodeFS.rmSync(active, { recursive: true });
}
