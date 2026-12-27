import type { OrchestrationV2ProviderTurn, TurnTokenUsage } from "@weave/contracts";
import { NonNegativeInt } from "@weave/contracts";
import * as Schema from "effect/Schema";

import { LONG_PROMPT_TOKENS } from "../provider/CodexTurnTokenUsage.ts";

type UsageReport = NonNullable<OrchestrationV2ProviderTurn["tokenUsage"]>;

const RequestSum = Schema.Struct({
  input: NonNegativeInt,
  cached: NonNegativeInt,
  output: NonNegativeInt,
});

/** One model request, as a usage report states it while its turn runs. */
const RequestUsage = Schema.Struct({
  ...RequestSum.fields,
  /** Set from the start of a Claude request, so its later reports carry the same one. */
  startedBy: Schema.optional(Schema.String),
});
export type RequestUsage = typeof RequestUsage.Type;

/** The request a report is about, or null for one that only states the context's size. */
export const reportedRequest = (report: UsageReport | undefined): RequestUsage | null =>
  report?.inputTokens === undefined
    ? null
    : {
        startedBy: report.promptCacheExpiresAt,
        input: report.inputTokens,
        cached: report.cachedInputTokens ?? 0,
        output: report.outputTokens ?? 0,
      };

/**
 * Whether a report updates the turn's last request. A Claude request is known by its start, even
 * when a later report corrects its input. Codex reports each request once, though at times twice
 * with equal figures; the others report again as the output grows.
 */
export const updatesRequest = (
  last: RequestUsage,
  next: RequestUsage,
  driver: string | undefined,
) => {
  if (last.startedBy !== undefined && next.startedBy !== undefined)
    return last.startedBy === next.startedBy;
  if (last.input !== next.input) return false;
  return driver !== "codex" || (last.cached === next.cached && last.output === next.output);
};

/**
 * A running turn's requests before its last one, whose own figures are in the turn's `tokenUsage`.
 * It starts empty with the turn, so a row without it holds an unknown part of the turn. Only the
 * stored row holds this: no event, projection or client does.
 */
export const EarlierRequests = Schema.Struct({
  all: RequestSum,
  /** The part from requests with a longer prompt than `LONG_PROMPT_TOKENS`. */
  long: RequestSum,
  /** The last request while `tokenUsage` states only the context's size, as after a compaction. */
  last: Schema.optional(RequestUsage),
});
export type EarlierRequests = typeof EarlierRequests.Type;

/** The providers that report every request of a turn while it runs. */
const reportsRequests = (driver: string | undefined) =>
  driver === "codex" || driver === "claudeAgent";

const NONE = { input: 0, cached: 0, output: 0 };
const add = (sum: typeof RequestSum.Type, request: RequestUsage) => ({
  input: sum.input + request.input,
  cached: sum.cached + request.cached,
  output: sum.output + request.output,
});

const withRequest = ({ all, long }: EarlierRequests, request: RequestUsage): EarlierRequests => ({
  all: add(all, request),
  long: request.input > LONG_PROMPT_TOKENS ? add(long, request) : long,
});

/** The sum to store with an update of a turn; undefined once the turn ended or has totals. */
export function earlierRequestsAfter(
  stored:
    | (Pick<OrchestrationV2ProviderTurn, "tokenUsage"> & {
        readonly earlierRequests?: EarlierRequests | undefined;
      })
    | undefined,
  update: Pick<
    OrchestrationV2ProviderTurn,
    "nativeTurnRef" | "status" | "tokenUsage" | "turnTokenUsage"
  >,
): EarlierRequests | undefined {
  const driver = update.nativeTurnRef?.driver;
  if (
    update.status !== "running" ||
    update.turnTokenUsage !== undefined ||
    !reportsRequests(driver)
  )
    return undefined;
  if (stored === undefined) return { all: NONE, long: NONE };
  const earlier = stored.earlierRequests;
  const last = reportedRequest(stored.tokenUsage) ?? earlier?.last ?? null;
  if (earlier === undefined || update.tokenUsage === undefined || last === null) return earlier;
  const next = reportedRequest(update.tokenUsage);
  const { all, long } = earlier;
  if (next === null) return { all, long, last };
  return updatesRequest(last, next, driver) ? { all, long } : withRequest(earlier, last);
}

/** The totals of a turn that a restart or crash cut off, or none if some requests are unknown. */
export function cutOffTurnUsage(
  turn: Pick<OrchestrationV2ProviderTurn, "nativeTurnRef" | "tokenUsage">,
  earlier: EarlierRequests | undefined,
  observed: { readonly model: string | undefined; readonly hasSubagents: boolean },
): TurnTokenUsage | undefined {
  const driver = turn.nativeTurnRef?.driver;
  const last = reportedRequest(turn.tokenUsage) ?? earlier?.last;
  if (!reportsRequests(driver) || earlier === undefined || last === undefined) return undefined;
  const sum = withRequest(earlier, last);
  return {
    usageStatus: "partial",
    usageScope: "main_agent",
    inputTokens: sum.all.input,
    cachedInputTokens: Math.min(sum.all.input, sum.all.cached),
    outputTokens: sum.all.output,
    hasSubagents: observed.hasSubagents,
    ...(observed.model === undefined ? {} : { models: [observed.model] }),
    ...(driver === "codex"
      ? {
          longPrompts: {
            thresholdTokens: LONG_PROMPT_TOKENS,
            inputTokens: sum.long.input,
            cachedInputTokens: Math.min(sum.long.input, sum.long.cached),
            cacheCreationTokens: 0,
            outputTokens: sum.long.output,
          },
        }
      : {}),
  };
}
