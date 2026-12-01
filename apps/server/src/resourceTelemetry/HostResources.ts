// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect has no free-space query.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import type { HostPressure, HostPressureLevel, HostResourcesSnapshot } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as Config from "../config.ts";

const GiB = 1024 ** 3;
const calm: HostPressure = { cpu: "none", memory: "none", disk: "none" };
const rank = { none: 0, elevated: 1, severe: 2 } as const;

export class HostResources extends Context.Service<
  HostResources,
  {
    readonly read: Effect.Effect<HostResourcesSnapshot>;
    readonly pressure: Stream.Stream<HostPressure>;
  }
>()("t3/resourceTelemetry/HostResources") {}

// Linux CPU list syntax, as in Cpus_allowed_list: "0-3,8,10-11".
function parseCpuList(list: string): ReadonlySet<number> | null {
  const cpus = new Set<number>();
  for (const range of list.split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(range.trim());
    if (!match) return null;
    for (let cpu = Number(match[1]); cpu <= Number(match[2] ?? match[1]); cpu++) cpus.add(cpu);
  }
  return cpus;
}

// os.cpus() compacts online CPUs, so its indices are not CPU ids; /proc/stat lines are keyed.
function pinnedCpu(stat: string, allowed: ReadonlySet<number>) {
  const cpu = { idle: 0, total: 0, count: 0 };
  for (const [, id, fields] of stat.matchAll(/^cpu(\d+) (.+)$/gm)) {
    if (!allowed.has(Number(id))) continue;
    const counters = (fields ?? "").trim().split(/\s+/).map(Number);
    const at = (index: number) => counters[index] ?? 0;
    // user nice system idle iowait irq softirq steal
    const idle = at(3) + at(4);
    cpu.idle += idle;
    cpu.total += idle + at(0) + at(1) + at(2) + at(5) + at(6) + at(7);
    cpu.count++;
  }
  return cpu.count > 0 ? cpu : null;
}

function readCpu() {
  const cpus = NodeOS.cpus();
  const cpu = cpus.reduce(
    (sum, { times }) => ({
      idle: sum.idle + times.idle,
      total: sum.total + times.user + times.nice + times.sys + times.idle + times.irq,
    }),
    { idle: 0, total: 0 },
  );
  return { ...cpu, count: cpus.length };
}

function darwinAvailableMemory(output: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(output)?.[1];
  const free = /^Pages free:\s+(\d+)\./m.exec(output)?.[1];
  const inactive = /^Pages inactive:\s+(\d+)\./m.exec(output)?.[1];
  const speculative = /^Pages speculative:\s+(\d+)\./m.exec(output)?.[1];
  if (!pageSize || !free || !inactive || !speculative) return null;
  // vm_stat excludes speculative from free; add it once, without overlapping purgeable pages.
  const available = (Number(free) + Number(inactive) + Number(speculative)) * Number(pageSize);
  return Number.isSafeInteger(available) && Number(pageSize) > 0 ? available : null;
}

function cgroupNumber(text: string, pattern: RegExp): number | null {
  const value = pattern.exec(text)?.[1];
  return value === undefined ? null : Number(value);
}

function shortage(
  previous: HostPressureLevel,
  available: number,
  elevated: number,
  severe: number,
): HostPressureLevel {
  if (available < severe * (previous === "severe" ? 1.25 : 1)) return "severe";
  return available < elevated * (previous === "none" ? 1 : 1.25) ? "elevated" : "none";
}

function cpuPressure(
  previous: HostPressureLevel,
  utilization: number | null,
  waiting: number,
  elevated: number,
  severe: number,
): HostPressureLevel {
  // PSI can be high while a single quota-limited job waits on an otherwise idle machine.
  if (utilization === null || utilization < (previous === "none" ? 0.9 : 0.85)) return "none";
  if (waiting >= severe * (previous === "severe" ? 0.8 : 1)) return "severe";
  return waiting >= elevated * (previous === "none" ? 1 : 0.8) ? "elevated" : "none";
}

function cpuWait(text: string) {
  return cgroupNumber(text, /^some .*\bavg60=(\d+(?:\.\d+)?)/m);
}

const make = Effect.fn("makeHostResources")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const { stateDir, worktreesDir } = yield* Config.ServerConfig;
  const levels = yield* Ref.make(calm);

  // libuv cannot cancel statfs on a hung mount. Leave at most one call per path in flight.
  const pending = new Set<string>();
  const readDisk = (directory: string) =>
    Effect.promise(async () => {
      if (pending.has(directory)) return null;
      pending.add(directory);
      try {
        const stats = await NodeFSP.statfs(directory);
        return stats.blocks > 0
          ? { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize }
          : null;
      } catch {
        return null;
      } finally {
        pending.delete(directory);
      }
    }).pipe(Effect.timeoutOption("1 second"), Effect.map(Option.getOrNull));

  const darwinMemory = yield* Cache.make({
    capacity: 1,
    timeToLive: "30 seconds",
    lookup: (_key: "available") =>
      spawner
        .string(ChildProcess.make("/usr/bin/vm_stat", [], { stdin: "ignore", stderr: "ignore" }))
        .pipe(
          Effect.timeout("1 second"),
          Effect.orElseSucceed(() => ""),
          Effect.map(darwinAvailableMemory),
        ),
  });

  const readFile = (path: string) => fs.readFileString(path).pipe(Effect.orElseSucceed(() => ""));

  const sample = Effect.fn("HostResources.sample")(function* () {
    // cgroup v2 only; limits of the server's own cgroup, which is `/` inside a container.
    const cgroupPath =
      platform === "linux"
        ? /^0::(\/.*)$/m.exec(yield* readFile("/proc/self/cgroup"))?.[1]
        : undefined;
    const cgroup =
      cgroupPath === undefined ? null : `/sys/fs/cgroup${cgroupPath.replace(/\/$/, "")}`;
    const cpuMax = cgroup
      ? /^(\d+) (\d+)$/.exec((yield* readFile(`${cgroup}/cpu.max`)).trim())
      : null;
    const readCpuUsage = () =>
      cpuMax
        ? Effect.map(readFile(`${cgroup}/cpu.stat`), (stat) =>
            cgroupNumber(stat, /^usage_usec (\d+)$/m),
          )
        : Effect.succeed(null);
    // Affinity (cpuset) pins the server to some CPUs; idle CPUs outside it are of no use.
    const allowedCpus =
      platform === "linux"
        ? parseCpuList(
            /^Cpus_allowed_list:\s*(\S+)$/m.exec(yield* readFile("/proc/self/status"))?.[1] ?? "",
          )
        : null;

    const sampleCpu = () =>
      allowedCpus
        ? Effect.map(readFile("/proc/stat"), (stat) => pinnedCpu(stat, allowedCpus) ?? readCpu())
        : Effect.sync(readCpu);

    const previousCpu = yield* sampleCpu();
    const previousUsage = yield* readCpuUsage();
    const startedAt = yield* Clock.currentTimeMillis;
    yield* Effect.sleep("200 millis");
    const cpu = yield* sampleCpu();
    const usage = yield* readCpuUsage();
    const elapsedMicros = ((yield* Clock.currentTimeMillis) - startedAt) * 1000;
    const totalDelta = cpu.total - previousCpu.total;
    const idleDelta = cpu.idle - previousCpu.idle;
    let cpuCount = cpu.count;
    const hostUtilization =
      previousCpu.count === cpu.count && totalDelta > 0 && idleDelta >= 0
        ? Math.min(1, Math.max(0, 1 - idleDelta / totalDelta))
        : null;
    let cpuUtilization = hostUtilization;
    if (cpuMax) {
      const capacity = Math.min(Number(cpuMax[1]) / Number(cpuMax[2]), cpu.count);
      cpuCount = Math.max(1, Math.floor(capacity));
      const cgroupIdle =
        previousUsage !== null && usage !== null && elapsedMicros > 0
          ? capacity - (usage - previousUsage) / elapsedMicros
          : null;
      // Agents can run in sibling cgroups (agentScope.ts), so a busy host still counts.
      const hostIdle = hostUtilization === null ? null : cpu.count * (1 - hostUtilization);
      const idle =
        cgroupIdle === null || hostIdle === null
          ? (cgroupIdle ?? hostIdle)
          : Math.min(cgroupIdle, hostIdle);
      cpuUtilization = idle === null ? null : Math.min(1, Math.max(0, 1 - idle / capacity));
    }

    let totalMemoryBytes = NodeOS.totalmem();
    // On Windows libuv returns GlobalMemoryStatusEx.ullAvailPhys, including standby memory.
    let availableMemoryBytes = NodeOS.freemem();
    if (platform === "linux") {
      const meminfo = yield* readFile("/proc/meminfo");
      const available = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo)?.[1];
      if (available) availableMemoryBytes = Number(available) * 1024;
    } else if (platform === "darwin") {
      availableMemoryBytes = (yield* Cache.get(darwinMemory, "available")) ?? availableMemoryBytes;
    }
    const memoryMax = cgroup
      ? cgroupNumber(yield* readFile(`${cgroup}/memory.max`), /^(\d+)$/m)
      : null;
    const memoryCurrent =
      memoryMax === null
        ? null
        : cgroupNumber(yield* readFile(`${cgroup}/memory.current`), /^(\d+)$/m);
    // Without usage, a capped total would read as a near-empty cgroup; keep host values instead.
    if (memoryMax !== null && memoryCurrent !== null) {
      totalMemoryBytes = Math.min(totalMemoryBytes, memoryMax);
      // inactive_file is page cache the kernel reclaims before hitting memory.max.
      const stat = yield* readFile(`${cgroup}/memory.stat`);
      const reclaimable = cgroupNumber(stat, /^inactive_file (\d+)$/m) ?? 0;
      availableMemoryBytes = Math.min(
        availableMemoryBytes,
        memoryMax - (memoryCurrent - reclaimable),
      );
    }
    availableMemoryBytes = Math.min(totalMemoryBytes, Math.max(0, availableMemoryBytes));
    const previous = yield* Ref.get(levels);
    const psi =
      platform === "linux"
        ? yield* Effect.all(
            [
              readFile("/proc/pressure/cpu"),
              cgroup ? readFile(`${cgroup}/cpu.pressure`) : Effect.succeed(""),
            ],
            { concurrency: "unbounded" },
          )
        : [];
    const waiting = psi.map(cpuWait).filter((value) => value !== null);
    // Node's Windows load average is always zero and the sampler has no run-queue counter.
    const cpuLevel =
      platform === "win32"
        ? "none"
        : waiting.length > 0
          ? cpuPressure(previous.cpu, cpuUtilization, Math.max(...waiting), 25, 60)
          : cpuPressure(
              previous.cpu,
              cpuUtilization,
              (NodeOS.loadavg()[0] ?? 0) / Math.max(1, cpuCount),
              1.5,
              3,
            );
    const memory = shortage(
      previous.memory,
      availableMemoryBytes,
      Math.min(GiB, totalMemoryBytes * 0.1),
      Math.min(256 * 1024 ** 2, totalMemoryBytes * 0.05),
    );
    const volumes = yield* Effect.forEach([...new Set([stateDir, worktreesDir])], readDisk, {
      concurrency: "unbounded",
    });
    let disk = null;
    let diskPressure: HostPressureLevel = "none";
    for (const volume of volumes) {
      if (volume === null) continue;
      const pressure = shortage(
        previous.disk,
        volume.freeBytes,
        Math.min(20 * GiB, volume.totalBytes * 0.15),
        Math.min(5 * GiB, volume.totalBytes * 0.05),
      );
      if (
        disk === null ||
        rank[pressure] > rank[diskPressure] ||
        (pressure === diskPressure && volume.freeBytes < disk.freeBytes)
      ) {
        disk = volume;
        diskPressure = pressure;
      }
    }
    const pressure = { cpu: cpuLevel, memory, disk: diskPressure };
    yield* Ref.set(levels, pressure);
    return {
      sampledAt: DateTime.toEpochMillis(yield* DateTime.now),
      cpuUtilization,
      cpuCount,
      availableMemoryBytes,
      totalMemoryBytes,
      diskFreeBytes: disk?.freeBytes ?? null,
      diskTotalBytes: disk?.totalBytes ?? null,
      pressure,
    };
  });

  const cache = yield* Cache.make({
    capacity: 1,
    lookup: (_key: "host") => sample(),
    timeToLive: "5 seconds",
  });
  const read = Cache.get(cache, "host");
  const pressure = yield* Stream.fromEffectSchedule(read, Schedule.spaced("10 seconds")).pipe(
    Stream.map((snapshot) => snapshot.pressure),
    Stream.changesWith((a, b) => a.cpu === b.cpu && a.memory === b.memory && a.disk === b.disk),
    Stream.share({ capacity: 1, strategy: "sliding", replay: 1 }),
  );
  return HostResources.of({ read, pressure });
});

export const layer = Layer.effect(HostResources, make());
