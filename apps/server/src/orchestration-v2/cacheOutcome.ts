import type {
  OrchestrationV2CacheOutcome,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

/** Scores the first request using the prior turn's timing and cache metadata. */
export function deriveCacheOutcome(input: {
  readonly runId: RunId;
  readonly provider: string;
  readonly startedAt: number;
  readonly firstInputTokens: number | null;
  readonly firstCachedInputTokens: number | null;
  readonly reportedModel: string | null;
  readonly selectedModel: string | null;
  readonly previous: {
    readonly completedAt: number;
    readonly sameProviderThread: boolean;
    readonly reportedModel: string | null;
    readonly selectedModel: string | null;
    readonly expiresAt: string | null;
    readonly ttlMs: number | null;
    readonly usageUpdatedAt: string | null;
  } | null;
  readonly compacted: boolean;
}): OrchestrationV2CacheOutcome | undefined {
  const { provider, previous, firstInputTokens, firstCachedInputTokens } = input;
  if (provider !== "claudeAgent" && provider !== "codex" && provider !== "antigravity") {
    return undefined;
  }
  if (firstInputTokens === null || firstInputTokens <= 0 || firstCachedInputTokens === null) {
    return undefined;
  }
  const cachedShare = Math.min(1, firstCachedInputTokens / firstInputTokens);
  const providerThreadChanged = previous?.sameProviderThread === false;
  const previousCache = previous?.sameProviderThread === true ? previous : null;
  const explicitExpiry = Date.parse(previousCache?.expiresAt ?? "");
  const expiry = Number.isFinite(explicitExpiry)
    ? explicitExpiry
    : previousCache?.ttlMs == null
      ? NaN
      : Date.parse(previousCache.usageUpdatedAt ?? "") + previousCache.ttlMs;
  const msBeforeExpiry = Number.isFinite(expiry) ? expiry - input.startedAt : undefined;
  const switched =
    providerThreadChanged ||
    (previous?.reportedModel != null && input.reportedModel !== null
      ? input.reportedModel !== previous.reportedModel
      : previous?.selectedModel != null &&
        input.selectedModel !== null &&
        input.selectedModel !== previous.selectedModel);
  const missReason =
    cachedShare >= 0.5
      ? undefined
      : msBeforeExpiry !== undefined && msBeforeExpiry < 0
        ? "expired"
        : switched
          ? "model_switched"
          : input.compacted
            ? "compacted"
            : undefined;

  return {
    runId: input.runId,
    provider,
    cachedShare,
    firstTurn: previous === null,
    idleMs: previous === null ? null : Math.max(0, input.startedAt - previous.completedAt),
    ...(providerThreadChanged ? { providerThreadChanged: true } : {}),
    ...(missReason === undefined ? {} : { missReason }),
    ...(msBeforeExpiry === undefined ? {} : { msBeforeExpiry }),
  };
}

/** Finds the same cache evidence in an in-memory projection as the SQL shell read. */
export function cacheOutcomeFromProjection(
  projection: OrchestrationV2ThreadProjection,
  run: OrchestrationV2ThreadProjection["runs"][number] | null,
) {
  if (run === null) return undefined;
  const attempts = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const turns = projection.providerTurns.flatMap((turn) => {
    const attempt = turn.runAttemptId === null ? undefined : attempts.get(turn.runAttemptId);
    return attempt === undefined || turn.startedAt === null
      ? []
      : [{ turn, attempt, started: DateTime.toEpochMillis(turn.startedAt) }];
  });
  const current = turns
    .filter(({ attempt }) => attempt.runId === run.id)
    .toSorted(
      (left, right) =>
        left.attempt.attemptOrdinal - right.attempt.attemptOrdinal ||
        left.turn.ordinal - right.turn.ordinal,
    )[0];
  if (current === undefined) return undefined;
  const provider = projection.providerThreads.find(
    (thread) => thread.id === current.turn.providerThreadId,
  );
  if (!provider) return undefined;

  const previous = turns
    .flatMap(({ turn, attempt, started }) => {
      if (attempt.runId === run.id || turn.completedAt === null) return [];
      const completed = DateTime.toEpochMillis(turn.completedAt);
      return completed <= current.started ? [{ turn, attempt, started, completed }] : [];
    })
    .toSorted(
      (left, right) =>
        right.completed - left.completed ||
        right.started - left.started ||
        right.turn.id.localeCompare(left.turn.id),
    )[0];
  return deriveCacheOutcome({
    runId: run.id,
    provider: provider.driver,
    startedAt: current.started,
    firstInputTokens: current.turn.tokenUsage?.firstInputTokens ?? null,
    firstCachedInputTokens: current.turn.tokenUsage?.firstCachedInputTokens ?? null,
    reportedModel: current.turn.model ?? null,
    selectedModel: run.modelSelection.model,
    previous:
      previous === undefined
        ? null
        : {
            completedAt: previous.completed,
            sameProviderThread: previous.turn.providerThreadId === current.turn.providerThreadId,
            reportedModel: previous.turn.model ?? null,
            selectedModel:
              projection.runs.find((candidate) => candidate.id === previous.attempt.runId)
                ?.modelSelection.model ?? null,
            expiresAt: previous.turn.tokenUsage?.promptCacheExpiresAt ?? null,
            ttlMs: previous.turn.tokenUsage?.promptCacheTtlMs ?? null,
            usageUpdatedAt: previous.turn.tokenUsage?.updatedAt ?? null,
          },
    compacted:
      previous !== undefined &&
      projection.turnItems.some((item) => {
        if (item.type !== "compaction" || item.status !== "completed") return false;
        const at = DateTime.toEpochMillis(item.updatedAt);
        return at >= previous.started && at <= current.started;
      }),
  });
}
