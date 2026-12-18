import type {
  OrchestrationV2CacheOutcome,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

type Turn = Pick<OrchestrationV2ProviderTurn, "tokenUsage" | "startedAt" | "completedAt" | "model">;

/** Scores the first request using the prior turn's timing and cache metadata. */
export function deriveCacheOutcome(input: {
  readonly runId: RunId;
  readonly provider: string;
  readonly turn: Turn;
  readonly model: string;
  readonly previous: Turn | undefined;
  readonly previousModel: string | null;
  readonly compacted: boolean;
}): OrchestrationV2CacheOutcome | undefined {
  const { provider, turn, previous } = input;
  if (provider !== "claudeAgent" && provider !== "codex" && provider !== "antigravity") {
    return undefined;
  }
  const total = turn.tokenUsage?.firstInputTokens;
  const cached = turn.tokenUsage?.firstCachedInputTokens;
  if (total === undefined || cached === undefined || turn.startedAt === null) return undefined;
  const cachedShare = Math.min(1, cached / total);

  const started = DateTime.toEpochMillis(turn.startedAt);
  const priorUsage = previous?.tokenUsage;
  const explicitExpiry = Date.parse(priorUsage?.promptCacheExpiresAt ?? "");
  const expiry = Number.isFinite(explicitExpiry)
    ? explicitExpiry
    : priorUsage?.promptCacheTtlMs === undefined
      ? NaN
      : Date.parse(priorUsage.updatedAt) + priorUsage.promptCacheTtlMs;
  const msBeforeExpiry = Number.isFinite(expiry) ? expiry - started : undefined;
  const switched =
    previous?.model !== undefined && turn.model !== undefined
      ? turn.model !== previous.model
      : input.previousModel !== null && input.model !== input.previousModel;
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
    firstTurn: previous === undefined,
    idleMs:
      previous?.completedAt == null
        ? null
        : Math.max(0, started - DateTime.toEpochMillis(previous.completedAt)),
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
    turn: current.turn,
    model: run.modelSelection.model,
    previous: previous?.turn,
    previousModel:
      projection.runs.find((candidate) => candidate.id === previous?.attempt.runId)?.modelSelection
        .model ?? null,
    compacted:
      previous !== undefined &&
      projection.turnItems.some((item) => {
        if (item.type !== "compaction" || item.status !== "completed") return false;
        const at = DateTime.toEpochMillis(item.updatedAt);
        return at >= previous.started && at <= current.started;
      }),
  });
}
