import {
  contextTurnHistory,
  type ContextTurnHistoryRow,
  formatContextTurnSummary,
  measuredContextSegments,
} from "@weave/client-runtime/state/context-window";
import {
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
  type ProviderTurnContextBreakdown,
} from "@weave/contracts";
import { formatContextWindowTokens, formatCount } from "@weave/shared/usageFormat";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";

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
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";

const approx = (tokens: number) => `~${formatContextWindowTokens(tokens)}`;
const TURN_WIDTH_PX = 72;
const TURN_VIEWPORT_MAX_WIDTH_PX = 384;
const TURN_WINDOW_THRESHOLD = 20;
const TURN_WINDOW_OVERSCAN = 6;

/** Reads the existing default context preview only while its inspector tab is open. */
export function ComposerContextSources({
  threadRef,
  usedTokens,
  section,
  measured = null,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly usedTokens: number;
  readonly section: "sources" | "history" | "overview";
  readonly measured?: ProviderTurnContextBreakdown | null;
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
  const preview = query.data;
  const startingPromptTokens =
    preview?.startingContext != null &&
    preview.startingContext.providerThreadId === activeProviderThreadId
      ? preview.startingContext.promptTokens
      : null;
  const turns =
    preview?.turnContext != null && preview.turnContext.providerThreadId === activeProviderThreadId
      ? preview.turnContext.turns
      : null;
  if (section === "overview") {
    const estimate =
      measured === null && canRead && preview !== null
        ? usedContextSources(preview, usedTokens, activeProviderThreadId)
        : null;
    const largestSources =
      measured !== null
        ? measuredContextSegments(measured)
            .toSorted((a, b) => b.tokens - a.tokens)
            .slice(0, 2)
        : estimate?.reconciles
          ? estimate.sources
              .filter((source) => source.key !== "rest" && source.tokens > 0)
              .slice(0, 2)
          : [];
    const latest = canRead ? turns?.at(-1) : undefined;
    const previous = canRead ? turns?.at(-2) : undefined;
    return (
      <div className="mt-2 space-y-2 text-xs">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
          <dt className="text-muted-foreground">Recent settled change</dt>
          <dd className="text-right tabular-nums">
            {latest && previous
              ? signedTokenChange(latest.usedTokens - previous.usedTokens)
              : canRead && query.isPending
                ? "Loading…"
                : "Unavailable"}
          </dd>
          {latest && previous ? (
            <dd className="col-span-2 text-muted-foreground">
              Turn {previous.ordinal} to {latest.ordinal}, in tokens
            </dd>
          ) : null}
        </dl>
        {largestSources.length > 0 ? (
          <section aria-label="Largest context sources" className="border-t pt-2">
            <h3 className="font-medium">Largest sources</h3>
            <p className="text-muted-foreground">
              {measured === null ? "Estimated" : "Measured by Claude"}
            </p>
            <dl className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5">
              {largestSources.map((source) => (
                <div key={source.key} className="contents">
                  <dt className="break-words">{source.label}</dt>
                  <dd className="text-right tabular-nums">
                    {measured === null
                      ? approx(source.tokens)
                      : formatContextWindowTokens(source.tokens)}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}
      </div>
    );
  }
  if (!canRead) {
    return (
      <p className="text-xs text-muted-foreground">
        Reading context details requires thread access.
      </p>
    );
  }
  if (query.error) {
    return <p className="text-xs text-muted-foreground">Could not load context details.</p>;
  }
  if (preview == null) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        Loading context details…
      </p>
    );
  }
  if (section === "history") {
    const turnRows =
      turns === null
        ? []
        : contextTurnHistory(turns, turns[0]?.ordinal === 1 ? startingPromptTokens : null);
    return turnRows.length > 0 ? (
      <TurnContextList key={activeProviderThreadId} rows={turnRows} />
    ) : (
      <p className="text-xs text-muted-foreground">
        No finished turns with usage reports in this provider session.
      </p>
    );
  }
  const breakdown = usedContextSources(preview, usedTokens, activeProviderThreadId);
  if (breakdown === null && startingPromptTokens === null) {
    return (
      <p className="text-xs text-muted-foreground">
        Source estimates are unavailable for this provider.
      </p>
    );
  }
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
  const [scrollLeft, setScrollLeft] = useState(0);
  const [selectedOrdinal, setSelectedOrdinal] = useState(() => rows[0]?.ordinal ?? null);
  const scroller = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(
    0,
    rows.findIndex((row) => row.ordinal === selectedOrdinal),
  );
  const selectedRow = rows[selectedIndex]!;
  const window = turnListWindow(
    rows.length,
    scrollLeft,
    TURN_WIDTH_PX,
    TURN_VIEWPORT_MAX_WIDTH_PX,
    TURN_WINDOW_OVERSCAN,
    TURN_WINDOW_THRESHOLD,
  );

  function select(index: number) {
    const row = rows[index];
    const strip = scroller.current;
    if (!row || !strip) return;
    setSelectedOrdinal(row.ordinal);
    const left = index * TURN_WIDTH_PX;
    const right = left + TURN_WIDTH_PX;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = right - strip.clientWidth;
    }
  }

  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">
        Reported usage from finished turns in this provider session.
      </p>
      <div className="flex min-w-0 items-center gap-1">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Newer turn"
          aria-disabled={selectedIndex === 0}
          onClick={() => select(selectedIndex - 1)}
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
        <TooltipScrollDismissArea className="min-w-0 flex-1">
          <div
            ref={scroller}
            role="region"
            aria-label="Context by turn"
            tabIndex={0}
            className="overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            onScroll={(event) => setScrollLeft(event.currentTarget.scrollLeft)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                select(selectedIndex + (event.key === "ArrowLeft" ? -1 : 1));
              }
            }}
            data-turn-context-scroll=""
          >
            <ul
              className="flex w-max tabular-nums"
              aria-label="Context by turn"
              style={{ paddingLeft: window.beforePx, paddingRight: window.afterPx }}
            >
              {rows.slice(window.start, window.end).map((row, index) => (
                <li
                  key={row.ordinal}
                  aria-posinset={window.start + index + 1}
                  aria-setsize={rows.length}
                  className="shrink-0 px-0.5"
                  style={{ width: TURN_WIDTH_PX }}
                >
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={`Turn ${row.ordinal}`}
                          aria-pressed={selectedRow.ordinal === row.ordinal}
                          onClick={() => select(window.start + index)}
                          className="flex min-h-10 w-full flex-col items-center justify-center rounded-sm hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent"
                        />
                      }
                    >
                      <span className="text-muted-foreground">#{row.ordinal}</span>
                      <span>{formatContextWindowTokens(row.usedTokens)}</span>
                    </TooltipTrigger>
                    <TooltipPopup side="top">{formatContextTurnSummary(row)}</TooltipPopup>
                  </Tooltip>
                </li>
              ))}
            </ul>
          </div>
        </TooltipScrollDismissArea>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Older turn"
          aria-disabled={selectedIndex === rows.length - 1}
          onClick={() => select(selectedIndex + 1)}
        >
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="border-t pt-2" aria-live="polite" data-turn-context-detail="">
        <h3 className="mb-1 font-medium">Turn {selectedRow.ordinal}</h3>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 tabular-nums">
          <dt className="text-muted-foreground">Context</dt>
          <dd className="text-right">{formatCount(selectedRow.usedTokens)} tokens</dd>
          <dt className="text-muted-foreground">
            {selectedRow.ordinal === rows.at(-1)?.ordinal
              ? selectedRow.deltaTokens === null
                ? "Context change"
                : "Change since start"
              : `Change vs. turn ${selectedRow.previousOrdinal ?? selectedRow.ordinal - 1}`}
          </dt>
          <dd className="text-right">
            {selectedRow.deltaTokens === null
              ? "Unreported"
              : signedTokenChange(selectedRow.deltaTokens)}
          </dd>
          <dt className="text-muted-foreground">Input cached</dt>
          <dd className="text-right">
            {selectedRow.cacheHitPercent === null
              ? "Unreported"
              : `${selectedRow.cacheHitPercent}%`}
          </dd>
          {selectedRow.cachedInputTokens !== null && selectedRow.inputTokens !== null ? (
            <dd className="col-span-2 text-right text-muted-foreground">
              {formatCount(selectedRow.cachedInputTokens)} of {formatCount(selectedRow.inputTokens)}{" "}
              tokens
            </dd>
          ) : null}
        </dl>
      </div>
    </div>
  );
}

function signedTokenChange(tokens: number): string {
  return `${tokens > 0 ? "+" : ""}${formatCount(tokens)}`;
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
