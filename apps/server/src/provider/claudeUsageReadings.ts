/**
 * Claude Code reads plan limits from claude.ai, which rate limits that endpoint. One reading per
 * login directory serves every instance on this server, at most every few minutes and with backoff
 * after failures, and the last good reading survives failures and restarts.
 */
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import type { ClaudeCapabilitiesProbe } from "./ClaudeProvider.ts";
import { isIncompleteClaudeUsageResponse } from "./claudeUsageLimits.ts";

const MIN_READ_INTERVAL_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 5 * 60_000;
const BACKOFF_MAX_MS = 30 * 60_000;
const READINGS_FILE = "claude-usage-readings.json";
const FAILED_READ_MESSAGE =
  "Claude's usage service did not answer, usually because it is rate limiting reads";

type ClaudeUsage = NonNullable<ClaudeCapabilitiesProbe["usage"]>;

const Reading = Schema.Struct({
  checkedAt: Schema.String,
  account: Schema.optional(Schema.String),
  usage: Schema.Struct({
    rate_limits_available: Schema.Boolean,
    rate_limits: Schema.optional(Schema.Unknown),
  }),
});
const Entry = Schema.Struct({
  reading: Schema.optional(Reading),
  failures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  retryAt: Schema.Number,
});
type Entry = typeof Entry.Type;
const decodeEntries = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Entry)),
);

interface ReadingsState {
  readonly entries: ReadonlyMap<string, Entry>;
  readonly asking: ReadonlySet<string>;
}

export class ClaudeUsageReadings extends Context.Reference<{
  /**
   * Runs a capabilities probe for the login at `key`, letting it ask for usage only when no other
   * probe for that login is asking and its backoff has passed. A probe without a fresh reading
   * returns the last good one, with `usageRefreshFailure` saying why and when the next ask is due.
   */
  readonly probe: <E, R>(
    key: string,
    run: (askUsage: boolean) => Effect.Effect<ClaudeCapabilitiesProbe, E, R>,
  ) => Effect.Effect<ClaudeCapabilitiesProbe, E, R>;
  /** Fills a probe that carries no usage with the last good reading for the same account. */
  readonly fill: (
    key: string,
    capabilities: ClaudeCapabilitiesProbe,
  ) => Effect.Effect<ClaudeCapabilitiesProbe>;
}>("weave/provider/ClaudeUsageReadings", {
  // Without the server's layer every probe asks, so harnesses that build one driver behave as before.
  defaultValue: () => ({
    probe: (_key, run) => run(true),
    fill: (_key, capabilities) => Effect.succeed(capabilities),
  }),
}) {}

const isComplete = (usage: ClaudeUsage | undefined): usage is ClaudeUsage =>
  usage !== undefined && !isIncompleteClaudeUsageResponse(usage);

/** Equal jitter keeps every retry at least half the ceiling away. */
function backoffMs(failures: number, random: number): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** failures);
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const filePath = path.join(stateDir, READINGS_FILE);

  const sha256 = (text: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(text))
      .pipe(Effect.map(Hex.encode), Effect.orDie);
  const storageKeyOf = (key: string) => sha256(`claude-config-dir\0${key}`);
  const accountOf = (capabilities: ClaudeCapabilitiesProbe) => {
    const email = capabilities.email?.trim().toLowerCase();
    return email ? sha256(`claude-account\0${email}`) : Effect.undefined;
  };

  // A missing or unreadable file starts empty; the next read rewrites it.
  const stored = yield* fileSystem.readFileString(filePath).pipe(
    Effect.map(decodeEntries),
    Effect.orElseSucceed(() => Option.none()),
  );
  const state = yield* Ref.make<ReadingsState>({
    entries: new Map(Option.isSome(stored) ? Object.entries(stored.value) : []),
    asking: new Set(),
  });

  const persist = Effect.flatMap(Ref.get(state), ({ entries }) =>
    writeFileStringAtomically({
      filePath,
      contents: JSON.stringify(Object.fromEntries(entries)),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.ignore({ log: true }),
    ),
  );

  // Check retryAt and claim the in-flight slot together so concurrent probes cannot both ask.
  const claim = Effect.fn("ClaudeUsageReadings.claim")(function* (storageKey: string) {
    const now = yield* Clock.currentTimeMillis;
    return yield* Ref.modify(state, (current) => {
      const due = (current.entries.get(storageKey)?.retryAt ?? 0) <= now;
      if (!due || current.asking.has(storageKey)) return [false, current];
      return [true, { ...current, asking: new Set([...current.asking, storageKey]) }];
    });
  });
  const release = (storageKey: string) =>
    Ref.update(state, (current) => ({
      ...current,
      asking: new Set([...current.asking].filter((asked) => asked !== storageKey)),
    }));

  const settle = Effect.fn("ClaudeUsageReadings.settle")(function* (
    storageKey: string,
    capabilities: ClaudeCapabilitiesProbe,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const previous = (yield* Ref.get(state)).entries.get(storageKey);
    let next: Entry;
    if (isComplete(capabilities.usage)) {
      const checkedAt = capabilities.usageCheckedAt ?? DateTime.formatIso(DateTime.makeUnsafe(now));
      const checkedAtMs = Date.parse(checkedAt);
      const account = yield* accountOf(capabilities);
      next = {
        reading: { checkedAt, usage: capabilities.usage, ...(account ? { account } : {}) },
        failures: 0,
        retryAt: (Number.isFinite(checkedAtMs) ? checkedAtMs : now) + MIN_READ_INTERVAL_MS,
      };
    } else {
      const failures = (previous?.failures ?? 0) + 1;
      next = {
        ...(previous?.reading ? { reading: previous.reading } : {}),
        failures,
        retryAt: now + backoffMs(failures, yield* Random.next),
      };
      yield* Effect.logInfo("Claude usage read failed; backing off.", {
        failures,
        retryInMs: next.retryAt - now,
      });
    }
    yield* Ref.update(state, (current) => ({
      ...current,
      entries: new Map([...current.entries, [storageKey, next]]),
    }));
    yield* persist;
  });

  const fillByStorageKey = Effect.fn("ClaudeUsageReadings.fill")(function* (
    storageKey: string,
    capabilities: ClaudeCapabilitiesProbe,
  ) {
    if (isComplete(capabilities.usage)) return capabilities;
    const entry = (yield* Ref.get(state)).entries.get(storageKey);
    if (entry === undefined) return capabilities;
    // Between successful reads the reading is current, so only a failed read earns the note.
    const retryAt = Option.map(DateTime.make(entry.retryAt), DateTime.formatIso);
    const failure =
      entry.failures > 0
        ? {
            usageRefreshFailure: {
              message: FAILED_READ_MESSAGE,
              ...(Option.isSome(retryAt) ? { retryAt: retryAt.value } : {}),
            },
          }
        : {};
    const reading = entry.reading;
    // A different login in the same directory must not inherit the previous account's limits.
    if (reading === undefined || reading.account !== (yield* accountOf(capabilities))) {
      return { ...capabilities, ...failure };
    }
    const { usageError: _usageError, ...rest } = capabilities;
    return {
      ...rest,
      usage: reading.usage as ClaudeUsage,
      usageCheckedAt: reading.checkedAt,
      ...failure,
    };
  });

  const fill = (key: string, capabilities: ClaudeCapabilitiesProbe) =>
    Effect.flatMap(storageKeyOf(key), (storageKey) => fillByStorageKey(storageKey, capabilities));

  const probe = Effect.fn("ClaudeUsageReadings.probe")(function* <E, R>(
    key: string,
    run: (askUsage: boolean) => Effect.Effect<ClaudeCapabilitiesProbe, E, R>,
  ) {
    const storageKey = yield* storageKeyOf(key);
    const capabilities = yield* Effect.uninterruptibleMask((restore) =>
      claim(storageKey).pipe(
        Effect.flatMap((askUsage) =>
          askUsage
            ? restore(run(true)).pipe(
                Effect.onExit((exit) =>
                  (Exit.isSuccess(exit) ? settle(storageKey, exit.value) : Effect.void).pipe(
                    Effect.ensuring(release(storageKey)),
                  ),
                ),
              )
            : restore(run(false)),
        ),
      ),
    );
    return yield* fillByStorageKey(storageKey, capabilities);
  });

  return { probe, fill } satisfies (typeof ClaudeUsageReadings)["Service"];
});

export const layer = Layer.effect(ClaudeUsageReadings, make);
