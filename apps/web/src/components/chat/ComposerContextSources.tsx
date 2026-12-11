import {
  contextTurnHistory,
  type ContextTurnHistoryRow,
  formatContextTurnDelta,
  formatContextTurnSummary,
} from "@weave/client-runtime/state/context-window";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { formatContextWindowTokens, formatCount } from "@weave/shared/usageFormat";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadDefaultContextGet } from "../../state/threadInsights";
import {
  homeOf,
  shortenPath,
  turnListWindow,
  type UsedContextSource,
  usedContextSources,
} from "../insights/defaultContext.logic";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";

const approx = (tokens: number) => `~${formatContextWindowTokens(tokens)}`;
const TURN_ROW_HEIGHT_PX = 20;
const TURN_VIEWPORT_MAX_HEIGHT_PX = 160;
const TURN_WINDOW_THRESHOLD = 20;
const TURN_WINDOW_OVERSCAN = 6;

/**
 * What the used context is made of. Mounted only inside the open popup, so a closed ring sends
 * nothing; it reuses the Default context preview rather than measuring anything itself. When the
 * provider measured the context, its breakdown replaces Weave's estimate and only the turns remain.
 */
export function ComposerContextSources({
  threadRef,
  usedTokens,
  measured = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly usedTokens: number;
  readonly measured?: boolean;
}) {
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    canRead
      ? threadDefaultContextGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const activeProviderThreadId = useQuietThreadShell(threadRef)?.activeProviderThreadId ?? null;
  const [open, setOpen] = useState<string | null>(null);
  if (!canRead) return null;
  const preview = query.data;
  // The measured breakdown already says what's using it; the preview adds only the turns.
  if (measured && preview == null) return null;
  if (query.error)
    return (
      <p className="mt-3 text-muted-foreground text-xs">Could not estimate what's using it.</p>
    );
  if (preview == null)
    return <p className="mt-3 text-muted-foreground text-xs">Estimating what's using it…</p>;
  const breakdown = measured
    ? null
    : usedContextSources(preview, usedTokens, activeProviderThreadId);
  const startingPromptTokens =
    preview.startingContext != null &&
    preview.startingContext.providerThreadId === activeProviderThreadId
      ? preview.startingContext.promptTokens
      : null;
  const turnRows =
    preview.turnContext != null && preview.turnContext.providerThreadId === activeProviderThreadId
      ? contextTurnHistory(preview.turnContext.turns, startingPromptTokens)
      : [];
  if (breakdown === null && startingPromptTokens === null && turnRows.length === 0) return null;
  const home = homeOf([
    ...(preview.cwd ? [preview.cwd] : []),
    ...preview.items.map((item) => item.label),
  ]);
  const notVisible = preview.notVisible.map((entry) => entry.label);
  const breakdownMargin = startingPromptTokens !== null ? "mt-2" : "mt-3";
  return (
    <>
      {startingPromptTokens !== null ? (
        <StartedAtSummary
          key={`started-${activeProviderThreadId ?? ""}`}
          startingTokens={startingPromptTokens}
        />
      ) : null}
      {breakdown !== null && !breakdown.reconciles ? (
        <p className={cn(breakdownMargin, "text-muted-foreground text-xs")}>
          Weave's byte-based estimates of what it adds ({approx(breakdown.knownTokens)}) exceed the
          provider's count ({formatContextWindowTokens(breakdown.usedTokens)}), so they can't break
          it down. Default context in the Inspect panel lists them.
        </p>
      ) : null}
      {breakdown !== null && breakdown.reconciles ? (
        <>
          <p className={cn(breakdownMargin, "text-muted-foreground text-xs")}>
            What's using it, estimated
          </p>
          <ul className="mt-1 flex flex-col text-xs" aria-label="What's using the context">
            {breakdown.sources.map((source) => {
              const expanded = open === source.key;
              const detailsId = `composer-context-source-${source.key}`;
              return (
                <li key={source.key}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={detailsId}
                    onClick={() => setOpen(expanded ? null : source.key)}
                    className="-mx-1 flex w-[calc(100%+--spacing(2))] items-start gap-1 rounded-sm px-1 py-0.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <ChevronRightIcon
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 size-3 shrink-0 text-muted-foreground",
                        expanded && "rotate-90",
                      )}
                    />
                    <span className="min-w-0 flex-1">{source.label}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {approx(source.tokens)}
                    </span>
                  </button>
                  {expanded ? (
                    <div id={detailsId} className="mb-1 ml-4">
                      <SourceDetails
                        source={source}
                        home={home}
                        knownTokens={breakdown.knownTokens}
                        startingTokens={breakdown.startingTokens}
                        usedTokens={usedTokens}
                        notVisible={notVisible}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {turnRows.length > 0 ? (
        <TurnContextList key={`turns-${activeProviderThreadId ?? ""}`} rows={turnRows} />
      ) : null}
    </>
  );
}

function StartedAtSummary({ startingTokens }: { readonly startingTokens: number }) {
  const [expanded, setExpanded] = useState(false);
  const explanation = `Started at ${formatCount(startingTokens)} tokens: the first model request's prompt total before subtracting itemized items.`;
  const detailsId = "composer-context-started-at-details";
  return (
    <div className="mt-3 text-xs">
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded((value) => !value)}
              className="-mx-1 flex w-[calc(100%+--spacing(2))] items-baseline justify-between gap-3 rounded-sm px-1 py-0.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <span>Started at</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {formatContextWindowTokens(startingTokens)}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">{explanation}</TooltipPopup>
      </Tooltip>
      {expanded ? (
        <p id={detailsId} className="mt-1 text-muted-foreground">
          {explanation}
        </p>
      ) : null}
    </div>
  );
}

function TurnContextList({ rows }: { readonly rows: ReadonlyArray<ContextTurnHistoryRow> }) {
  const [scrollTop, setScrollTop] = useState(0);
  const [selectedOrdinal, setSelectedOrdinal] = useState<number | null>(null);
  const window = turnListWindow(
    rows.length,
    scrollTop,
    TURN_ROW_HEIGHT_PX,
    TURN_VIEWPORT_MAX_HEIGHT_PX,
    TURN_WINDOW_OVERSCAN,
    TURN_WINDOW_THRESHOLD,
  );
  const visibleRows = rows.slice(window.start, window.end);
  const selectedRow =
    selectedOrdinal === null ? null : (rows.find((row) => row.ordinal === selectedOrdinal) ?? null);
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between gap-2 text-muted-foreground text-xs">
        <span>By turn</span>
        {rows.length > 1 ? <span className="tabular-nums">{rows.length} turns</span> : null}
      </div>
      <div
        className="mt-1 grid grid-cols-[minmax(2.5rem,auto)_1fr_1fr_minmax(2.75rem,auto)] gap-x-2 text-muted-foreground text-xs"
        aria-hidden="true"
      >
        <span>Turn</span>
        <span className="text-right">Context</span>
        <span className="text-right">Change</span>
        <span className="text-right">Cache</span>
      </div>
      <TooltipScrollDismissArea>
        <div
          role="region"
          aria-label="Context by turn"
          tabIndex={0}
          className="mt-0.5 max-h-40 overflow-y-auto rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          data-turn-context-scroll=""
        >
          <div
            style={
              window.topSpacerPx > 0 || window.bottomSpacerPx > 0
                ? { paddingTop: window.topSpacerPx, paddingBottom: window.bottomSpacerPx }
                : undefined
            }
          >
            <ul className="text-xs tabular-nums" aria-label="Context by turn">
              {visibleRows.map((row, index) => {
                const summary = formatContextTurnSummary(row);
                const selected = selectedOrdinal === row.ordinal;
                return (
                  <li
                    key={row.ordinal}
                    aria-posinset={window.start + index + 1}
                    aria-setsize={rows.length}
                    className="h-5"
                  >
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={summary}
                            aria-pressed={selected}
                            onClick={() =>
                              setSelectedOrdinal((current) =>
                                current === row.ordinal ? null : row.ordinal,
                              )
                            }
                            className={cn(
                              "grid h-5 w-full grid-cols-[minmax(2.5rem,auto)_1fr_1fr_minmax(2.75rem,auto)] items-center gap-x-2 rounded-sm text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                              selected && "bg-accent",
                            )}
                          />
                        }
                      >
                        <span className="truncate text-muted-foreground">#{row.ordinal}</span>
                        <span className="truncate text-right">
                          {formatContextWindowTokens(row.usedTokens)}
                        </span>
                        <span className="truncate text-right text-muted-foreground">
                          {formatContextTurnDelta(row.deltaTokens)}
                        </span>
                        <span className="truncate text-right text-muted-foreground">
                          {row.cacheHitPercent === null ? "-" : `${row.cacheHitPercent}%`}
                        </span>
                      </TooltipTrigger>
                      <TooltipPopup side="top">{summary}</TooltipPopup>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </TooltipScrollDismissArea>
      {selectedRow ? (
        <p className="mt-1 text-muted-foreground text-xs" data-turn-context-detail="">
          {formatContextTurnSummary(selectedRow)}
        </p>
      ) : null}
    </div>
  );
}

function SourceDetails({
  source,
  home,
  knownTokens,
  startingTokens,
  usedTokens,
  notVisible,
}: {
  readonly source: UsedContextSource;
  readonly home: string | null;
  readonly knownTokens: number;
  readonly startingTokens: number | null;
  readonly usedTokens: number;
  readonly notVisible: ReadonlyArray<string>;
}) {
  if (source.items.length > 0)
    return (
      <ul className="max-h-32 overflow-y-auto text-muted-foreground">
        {source.items.map((item) => (
          <li key={item.id} className="flex items-baseline gap-2">
            <MiddleTruncate
              className="min-w-0 flex-1"
              value={item.category === "files" ? shortenPath(item.label, home) : item.label}
            />
            <span className="shrink-0 tabular-nums">{approx(item.estimatedTokens)}</span>
          </li>
        ))}
      </ul>
    );
  const explanation =
    source.key === "conversation"
      ? `Estimated: the latest report (${formatContextWindowTokens(usedTokens)}) minus the starting context (${formatContextWindowTokens(startingTokens)}). It covers messages, tool calls and their output, including what the first turn read. After compaction it is only the net growth since the start, so it can understate the conversation.`
      : source.key === "harness"
        ? `Estimated: the first model request's prompt as the provider reported it (${formatContextWindowTokens(startingTokens)}) minus the parts Weave can itemize (${approx(knownTokens)}). It also holds your first message.`
        : `Estimated: the latest report (${formatContextWindowTokens(usedTokens)}) minus the parts Weave can itemize (${approx(knownTokens)}). The available counts can't separate the starting context from the conversation, so this includes it.`;
  return (
    <div className="text-muted-foreground">
      <p>{explanation}</p>
      {source.key !== "conversation" && notVisible.length > 0 ? (
        <ul className="mt-0.5 list-disc pl-4">
          {notVisible.map((label) => (
            <li key={label}>{label}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
