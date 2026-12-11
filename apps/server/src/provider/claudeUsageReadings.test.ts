import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import type { ClaudeCapabilitiesProbe } from "./ClaudeProvider.ts";
import * as ClaudeUsageReadings from "./claudeUsageReadings.ts";

const KEY = "/claude-home";

type ClaudeUsage = NonNullable<ClaudeCapabilitiesProbe["usage"]>;

const fullUsage = (utilization: number) =>
  ({
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization, resets_at: null } },
  }) as ClaudeUsage;
// Claude Code's answer when its own usage request was refused.
const refusedUsage: ClaudeUsage = { rate_limits_available: true, rate_limits: null };

const capabilities = (
  usage: ClaudeUsage | undefined,
  checkedAt?: string,
): ClaudeCapabilitiesProbe => ({
  email: "user@example.com",
  subscriptionType: "max",
  tokenSource: undefined,
  apiKeySource: undefined,
  apiProvider: undefined,
  slashCommands: [],
  ...(usage ? { usage } : {}),
  ...(checkedAt ? { usageCheckedAt: checkedAt } : {}),
});

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/** A probe that answers with `usage` when asked and records each ask. */
const probeAnswering = (asks: Ref.Ref<number>, usage: ClaudeUsage) =>
  Effect.fn(function* (askUsage: boolean) {
    if (!askUsage) return capabilities(undefined);
    yield* Ref.update(asks, (count) => count + 1);
    return capabilities(usage, yield* nowIso);
  });

const readingsAt = (stateDir: string) =>
  ClaudeUsageReadings.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), stateDir)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const withTempStateDir = <A, E, R>(use: (stateDir: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
      fileSystem.makeTempDirectoryScoped({ prefix: "claude-usage-readings-" }),
    ).pipe(Effect.flatMap(use)),
  ).pipe(Effect.provide(NodeServices.layer));

describe("ClaudeUsageReadings", () => {
  it.effect("asks Claude Code for usage once however many probes run at the same time", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const readings = yield* ClaudeUsageReadings.ClaudeUsageReadings;
        const asks = yield* Ref.make(0);
        const answer = yield* Deferred.make<void>();
        const run = (askUsage: boolean) =>
          (askUsage ? Deferred.await(answer) : Effect.void).pipe(
            Effect.andThen(probeAnswering(asks, fullUsage(40))(askUsage)),
          );
        const probes = Effect.forEach(
          Array.from({ length: 12 }, () => KEY),
          (key) => readings.probe(key, run),
          { concurrency: "unbounded" },
        );
        const started = yield* Effect.forkChild(probes);
        yield* Deferred.succeed(answer, undefined);
        yield* Fiber.join(started);
        assert.strictEqual(yield* Ref.get(asks), 1);
      }).pipe(Effect.provide(readingsAt(stateDir))),
    ),
  );

  it.effect("keeps the last reading after a refused read and waits before asking again", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const readings = yield* ClaudeUsageReadings.ClaudeUsageReadings;
        const asks = yield* Ref.make(0);
        const first = yield* readings.probe(KEY, probeAnswering(asks, fullUsage(40)));
        assert.deepStrictEqual(first.usage, fullUsage(40));

        // Inside the minimum interval the probe reuses the reading without asking.
        const throttled = yield* readings.probe(KEY, probeAnswering(asks, fullUsage(90)));
        assert.strictEqual(yield* Ref.get(asks), 1);
        assert.deepStrictEqual(throttled.usage, fullUsage(40));
        assert.isUndefined(throttled.usageRefreshFailure);

        yield* TestClock.adjust("5 minutes");
        const refusedAt = Date.parse(yield* nowIso);
        const refused = yield* readings.probe(KEY, probeAnswering(asks, refusedUsage));
        assert.strictEqual(yield* Ref.get(asks), 2);
        assert.deepStrictEqual(refused.usage, fullUsage(40));
        assert.strictEqual(refused.usageCheckedAt, first.usageCheckedAt);
        const retryAt = Date.parse(refused.usageRefreshFailure?.retryAt ?? "");
        assert.isAtLeast(retryAt - refusedAt, 5 * 60_000);
        assert.isAtMost(retryAt - refusedAt, 10 * 60_000);

        // Still backing off, so no ask until the retry time passes.
        yield* readings.probe(KEY, probeAnswering(asks, fullUsage(50)));
        assert.strictEqual(yield* Ref.get(asks), 2);
        yield* TestClock.adjust("10 minutes");
        const recovered = yield* readings.probe(KEY, probeAnswering(asks, fullUsage(50)));
        assert.strictEqual(yield* Ref.get(asks), 3);
        assert.deepStrictEqual(recovered.usage, fullUsage(50));
        assert.isUndefined(recovered.usageRefreshFailure);
      }).pipe(Effect.provide(readingsAt(stateDir))),
    ),
  );

  it.effect("serves the last reading after a restart while Claude keeps refusing", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const asks = yield* Ref.make(0);
        const first = yield* Effect.flatMap(ClaudeUsageReadings.ClaudeUsageReadings, (readings) =>
          readings.probe(KEY, probeAnswering(asks, fullUsage(40))),
        ).pipe(Effect.provide(readingsAt(stateDir)));

        yield* TestClock.adjust("6 minutes");
        const afterRestart = yield* Effect.flatMap(
          ClaudeUsageReadings.ClaudeUsageReadings,
          (readings) => readings.probe(KEY, probeAnswering(asks, refusedUsage)),
        ).pipe(Effect.provide(readingsAt(stateDir)));
        assert.strictEqual(yield* Ref.get(asks), 2);
        assert.deepStrictEqual(afterRestart.usage, fullUsage(40));
        assert.strictEqual(afterRestart.usageCheckedAt, first.usageCheckedAt);
        assert.isDefined(afterRestart.usageRefreshFailure);
      }),
    ),
  );

  it.effect("does not show one account's reading to another login in the same directory", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const readings = yield* ClaudeUsageReadings.ClaudeUsageReadings;
        const asks = yield* Ref.make(0);
        yield* readings.probe(KEY, probeAnswering(asks, fullUsage(40)));

        // Inside the minimum interval, another login in the same directory must not get the cached limits.
        const throttledOther = yield* readings.probe(KEY, (askUsage) =>
          probeAnswering(
            asks,
            fullUsage(90),
          )(askUsage).pipe(Effect.map((probe) => ({ ...probe, email: "other@example.com" }))),
        );
        assert.isUndefined(throttledOther.usage);

        yield* TestClock.adjust("6 minutes");
        const other = yield* readings.probe(KEY, (askUsage) =>
          probeAnswering(
            asks,
            refusedUsage,
          )(askUsage).pipe(Effect.map((probe) => ({ ...probe, email: "other@example.com" }))),
        );
        assert.deepStrictEqual(other.usage, refusedUsage);
      }).pipe(Effect.provide(readingsAt(stateDir))),
    ),
  );

  it.effect("persists hashed keys and account identifiers and ignores corrupt files", () =>
    withTempStateDir((baseDir) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
          Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        );
        const filePath = `${stateDir}/claude-usage-readings.json`;
        yield* fileSystem.makeDirectory(stateDir, { recursive: true });
        yield* fileSystem.writeFileString(filePath, "{not valid json");

        const asks = yield* Ref.make(0);
        yield* Effect.flatMap(ClaudeUsageReadings.ClaudeUsageReadings, (readings) =>
          readings.probe(KEY, probeAnswering(asks, fullUsage(40))),
        ).pipe(Effect.provide(readingsAt(baseDir)));
        assert.strictEqual(yield* Ref.get(asks), 1);

        const raw = yield* fileSystem.readFileString(filePath);
        assert.isFalse(raw.includes("user@example.com"));
        assert.isFalse(raw.includes(KEY));
        const parsed = JSON.parse(raw) as Record<string, { reading?: { account?: string } }>;
        const [storageKey, entry] = Object.entries(parsed)[0] ?? [];
        assert.match(storageKey ?? "", /^[0-9a-f]{64}$/);
        assert.match(entry?.reading?.account ?? "", /^[0-9a-f]{64}$/);
      }),
    ),
  );

  it.effect("backs off exponentially up to 30 minutes and resets after a successful read", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const readings = yield* ClaudeUsageReadings.ClaudeUsageReadings;
        const asks = yield* Ref.make(0);
        const failAndMeasure = Effect.gen(function* () {
          const startedAt = Date.parse(yield* nowIso);
          const result = yield* readings.probe(KEY, probeAnswering(asks, refusedUsage));
          const retryAt = Date.parse(result.usageRefreshFailure?.retryAt ?? "");
          return retryAt - startedAt;
        });

        const firstDelay = yield* failAndMeasure;
        assert.isAtLeast(firstDelay, 5 * 60_000);
        assert.isAtMost(firstDelay, 10 * 60_000);

        yield* TestClock.adjust("10 minutes");
        const secondDelay = yield* failAndMeasure;
        assert.isAtLeast(secondDelay, 10 * 60_000);
        assert.isAtMost(secondDelay, 20 * 60_000);

        yield* TestClock.adjust("20 minutes");
        const thirdDelay = yield* failAndMeasure;
        assert.isAtLeast(thirdDelay, 15 * 60_000);
        assert.isAtMost(thirdDelay, 30 * 60_000);

        yield* TestClock.adjust("30 minutes");
        const fourthDelay = yield* failAndMeasure;
        assert.isAtLeast(fourthDelay, 15 * 60_000);
        assert.isAtMost(fourthDelay, 30 * 60_000);

        // Recovery resets backoff so a later failure starts at 5-10 minutes again.
        yield* TestClock.adjust("30 minutes");
        const recovered = yield* readings.probe(KEY, probeAnswering(asks, fullUsage(35)));
        assert.isUndefined(recovered.usageRefreshFailure);

        yield* TestClock.adjust("5 minutes");
        const resetDelay = yield* failAndMeasure;
        assert.isAtLeast(resetDelay, 5 * 60_000);
        assert.isAtMost(resetDelay, 10 * 60_000);
      }).pipe(Effect.provide(readingsAt(stateDir))),
    ),
  );

  it.effect("releases the in-flight slot when a probe crashes or is interrupted", () =>
    withTempStateDir((stateDir) =>
      Effect.gen(function* () {
        const readings = yield* ClaudeUsageReadings.ClaudeUsageReadings;
        const asks = yield* Ref.make(0);

        const failed = yield* readings
          .probe(KEY, () => Effect.fail("probe crashed"))
          .pipe(Effect.result);
        assert.strictEqual(failed._tag, "Failure");

        const started = yield* Deferred.make<void>();
        const fiber = yield* readings
          .probe(KEY, () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)))
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);

        const next = yield* readings.probe(KEY, probeAnswering(asks, fullUsage(25)));
        assert.strictEqual(yield* Ref.get(asks), 1);
        assert.deepStrictEqual(next.usage, fullUsage(25));
      }).pipe(Effect.provide(readingsAt(stateDir))),
    ),
  );
});
