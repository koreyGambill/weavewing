import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  type Decision,
  type DecisionOverview,
  type DecisionSourceThread,
  type ScopedThreadRef,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import { Link } from "@tanstack/react-router";
import { CheckCircle2Icon, ChevronDownIcon, ChevronRightIcon, Undo2Icon } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { msUntilRelativeTimeChange } from "../../timestampFormat";
import { revealQuestionInChat } from "../questions/questionReveal";
import { HelpButton } from "../questions/ThreadCardShell";
import {
  SideToolCopyButton,
  SideToolEmpty,
  SideToolStrip,
  SideToolTabs,
  useSideToolCopy,
  useSideToolPreferences,
} from "../SideToolFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MenuItem } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { decisionsOverview, decisionsRestore, decisionsWithdraw } from "./decisionState";
import {
  type DecisionReachGroup,
  type DecisionsViewTab,
  formatDecisionExactTime,
  formatDecisionTime,
  formatDecisionUntil,
  groupByReach,
  historyBadge,
  inForceSummary,
  newThreadLeftOut,
  newThreadSize,
  withdrawHelp,
  withdrawnNote,
} from "./decisionsView.logic";

/** A row this view keeps in place until it reopens, whatever the server lists meanwhile. */
interface KeptRow {
  readonly decision: Decision;
  readonly withdrawn: boolean;
}

const READ_ONLY_HELP = "This connection can’t change decisions.";

/**
 * A thread's decisions in three views: what applies from its next turn, grouped by reach; its
 * history, newest first; and the exact decisions block a new thread in its project starts with.
 */
export function DecisionsView({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWithdraw = useAtomValue(decisionsWithdraw.permissionAtom(environmentId));
  const canRestore = useAtomValue(decisionsRestore.permissionAtom(environmentId));
  const withdraw = useAtomCommand(decisionsWithdraw);
  const restore = useAtomCommand(decisionsRestore);
  const query = useEnvironmentQuery(
    canRead ? decisionsOverview({ environmentId, input: { threadId } }) : null,
  );
  const [tab, setTab] = useState<DecisionsViewTab>("in-force");
  const [kept, setKept] = useState<Readonly<Record<string, KeptRow>>>({});
  const [expanded, setExpanded] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const copy = useSideToolCopy();
  const overview = query.data;

  async function withdrawDecision(decision: Decision) {
    if (busy !== null || !canWithdraw) return;
    setBusy(decision.id);
    const result = await withdraw({ environmentId, input: { id: decision.id } });
    setBusy(null);
    if (result._tag === "Success")
      setKept((rows) => ({ ...rows, [decision.id]: { decision, withdrawn: true } }));
    query.refresh();
  }

  async function undoWithdraw(decision: Decision) {
    if (busy !== null || !canRestore) return;
    setBusy(decision.id);
    const result = await restore({ environmentId, input: { id: decision.id } });
    setBusy(null);
    if (result._tag === "Success") {
      setKept((rows) => ({ ...rows, [decision.id]: { decision, withdrawn: false } }));
      setExpanded((ids) => ids.filter((id) => id !== decision.id));
    }
    query.refresh();
  }

  const groups = overview
    ? groupByReach(
        overview,
        Object.values(kept).map(({ decision }) => decision),
      )
    : [];
  const inForceCount = groups
    .flatMap(({ decisions }) => decisions)
    .filter(({ id }) => kept[id]?.withdrawn !== true).length;
  const previewText = overview?.newThread.text ?? "";
  const copyPreview = () => {
    if (previewText !== "") void copy.copy(previewText, "preview");
  };

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value: DecisionsViewTab) => setTab(value)}
      className="@container/side-tool min-w-0"
    >
      <SideToolStrip
        name="Decisions"
        views={
          <SideToolTabs
            label="Decisions views"
            value={tab}
            onChange={(value) => setTab(value as DecisionsViewTab)}
            tabs={[
              { value: "in-force", label: "In force", count: inForceCount },
              { value: "history", label: "History", count: overview?.history.length ?? 0 },
              { value: "new-thread", label: "New thread" },
            ]}
          />
        }
        search={null}
        filter={null}
        actions={
          tab === "new-thread" ? (
            <SideToolCopyButton
              label="Copy what a new thread receives"
              copied={copy.isCopied("preview")}
              disabled={previewText === ""}
              onCopy={copyPreview}
            />
          ) : null
        }
        overflowActions={
          tab === "new-thread" ? (
            <MenuItem disabled={previewText === ""} onClick={copyPreview}>
              {copy.isCopied("preview") ? "Copied" : "Copy what a new thread receives"}
            </MenuItem>
          ) : null
        }
      />
      {!canRead ? (
        <SideToolEmpty>This connection can’t read decisions.</SideToolEmpty>
      ) : query.error ? (
        <SideToolEmpty>
          {query.error}{" "}
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        </SideToolEmpty>
      ) : !overview ? (
        <SideToolEmpty>Loading decisions…</SideToolEmpty>
      ) : (
        <>
          <Tabs.Panel value="in-force">
            <InForce
              overview={overview}
              threadRef={threadRef}
              groups={groups}
              kept={kept}
              expanded={expanded}
              busy={busy}
              canWithdraw={canWithdraw}
              canRestore={canRestore}
              onWithdraw={(decision) => void withdrawDecision(decision)}
              onUndo={(decision) => void undoWithdraw(decision)}
              onToggle={(id) =>
                setExpanded((ids) =>
                  ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id],
                )
              }
            />
          </Tabs.Panel>
          <Tabs.Panel value="history">
            <History overview={overview} threadRef={threadRef} />
          </Tabs.Panel>
          <Tabs.Panel value="new-thread">
            <NewThread overview={overview} threadRef={threadRef} />
          </Tabs.Panel>
        </>
      )}
    </Tabs.Root>
  );
}

function InForce({
  overview,
  threadRef,
  groups,
  kept,
  expanded,
  busy,
  canWithdraw,
  canRestore,
  onWithdraw,
  onUndo,
  onToggle,
}: {
  readonly overview: DecisionOverview;
  readonly threadRef: ScopedThreadRef;
  readonly groups: ReadonlyArray<DecisionReachGroup>;
  readonly kept: Readonly<Record<string, KeptRow>>;
  readonly expanded: ReadonlyArray<string>;
  readonly busy: string | null;
  readonly canWithdraw: boolean;
  readonly canRestore: boolean;
  readonly onWithdraw: (decision: Decision) => void;
  readonly onUndo: (decision: Decision) => void;
  readonly onToggle: (id: string) => void;
}) {
  if (groups.length === 0)
    return (
      <SideToolEmpty>
        No decisions apply to this thread yet. A decision applies once you confirm it, here or for
        this thread’s project.
      </SideToolEmpty>
    );
  const applying = groups
    .flatMap(({ decisions }) => decisions)
    .filter(({ id }) => kept[id]?.withdrawn !== true);
  const summary = inForceSummary({ ...overview, inForce: applying }, threadRef.threadId);
  return (
    <div className="text-xs">
      <p className="border-b px-2.5 py-1.5 text-muted-foreground">
        <span className="font-medium text-foreground">
          {summary.total} {summary.total === 1 ? "decision applies" : "decisions apply"}
        </span>{" "}
        from this thread’s next turn
        {summary.fromOtherThreads > 0 ? ` · ${summary.fromOtherThreads} from other threads` : ""}
        {summary.awaiting > 0 ? ` · ${summary.awaiting} awaiting you` : ""}
      </p>
      {groups.map((group) => (
        <section key={group.kind} aria-label={group.label}>
          <h3 className="flex items-center gap-2 border-b bg-muted/50 px-2.5 py-1 font-medium text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              {group.label}{" "}
              <span className="tabular-nums opacity-75">{group.decisions.length}</span>
            </span>
            <span className="shrink-0 font-normal">{group.reach}</span>
          </h3>
          <ul>
            {group.decisions.map((decision) =>
              kept[decision.id]?.withdrawn ? (
                <WithdrawnRow
                  key={decision.id}
                  decision={decision}
                  group={group}
                  threadRef={threadRef}
                  sources={overview.sources}
                  expanded={expanded.includes(decision.id)}
                  disabled={busy !== null}
                  canRestore={canRestore}
                  onUndo={() => onUndo(decision)}
                  onToggle={() => onToggle(decision.id)}
                />
              ) : (
                <li key={decision.id} className="border-b px-2.5 py-2">
                  <DecisionBody
                    decision={decision}
                    threadRef={threadRef}
                    sources={overview.sources}
                    trailing={
                      <HelpButton
                        help={canWithdraw ? withdrawHelp(group) : READ_ONLY_HELP}
                        variant="ghost-muted"
                        disabled={!canWithdraw || busy !== null}
                        onClick={() => onWithdraw(decision)}
                      >
                        Withdraw
                      </HelpButton>
                    }
                  />
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** A full decision row: its text, condition, source and how long it applies. */
function DecisionBody({
  decision,
  threadRef,
  sources,
  muted = false,
  trailing,
}: {
  readonly decision: Decision;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
  readonly muted?: boolean;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", muted && "text-muted-foreground")}>
      <div className="flex min-w-0 items-start gap-2">
        <CheckCircle2Icon
          aria-hidden
          className={cn("mt-0.5 size-3.5 shrink-0", muted ? "opacity-60" : "text-success")}
        />
        <span className="shrink-0 font-medium text-muted-foreground tabular-nums">
          {decision.id}
        </span>
        <p className="min-w-0 flex-1 text-sm wrap-anywhere whitespace-pre-wrap">
          {withoutInvisibleCharacters(decision.text)}
        </p>
        <DecisionTime iso={decision.createdAt} verb="Decided" />
      </div>
      {decision.condition === undefined ? null : (
        <blockquote className="ml-5.5 border-l-2 border-border pl-2 text-muted-foreground wrap-anywhere">
          Your condition: “{withoutInvisibleCharacters(decision.condition)}”
        </blockquote>
      )}
      <div className="ml-5.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        <span className="min-w-0 flex-1">
          <DecisionSource decision={decision} threadRef={threadRef} sources={sources} /> ·{" "}
          <DecisionUntil decision={decision} />
        </span>
        {trailing}
      </div>
    </div>
  );
}

/** A row withdrawn here: one muted line with Undo, which expands back to the full row. */
function WithdrawnRow({
  decision,
  group,
  threadRef,
  sources,
  expanded,
  disabled,
  canRestore,
  onUndo,
  onToggle,
}: {
  readonly decision: Decision;
  readonly group: DecisionReachGroup;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
  readonly expanded: boolean;
  readonly disabled: boolean;
  readonly canRestore: boolean;
  readonly onUndo: () => void;
  readonly onToggle: () => void;
}) {
  const text = withoutInvisibleCharacters(decision.text);
  return (
    <li
      aria-label={`${decision.id}, withdrawn`}
      className="border-b px-2.5 py-1 text-muted-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost-muted"
          size="icon-micro"
          aria-expanded={expanded}
          aria-label={expanded ? `Collapse ${decision.id}` : `Expand ${decision.id}`}
          onClick={onToggle}
        >
          {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </Button>
        <span className="shrink-0 font-medium tabular-nums">{decision.id}</span>
        <span className="min-w-0 flex-1 truncate">{text}</span>
        <Badge variant="outline" size="sm">
          Withdrawn
        </Badge>
        <HelpButton
          help={canRestore ? "Put it back in force, as it was." : READ_ONLY_HELP}
          variant="outline"
          disabled={!canRestore || disabled}
          onClick={onUndo}
        >
          <Undo2Icon />
          Undo
        </HelpButton>
      </div>
      {expanded ? (
        <div className="mt-1 mb-1 flex flex-col gap-1 pl-7">
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">{text}</p>
          {decision.condition === undefined ? null : (
            <blockquote className="border-l-2 border-border pl-2 wrap-anywhere">
              Your condition: “{withoutInvisibleCharacters(decision.condition)}”
            </blockquote>
          )}
          <p>{withdrawnNote(group)}</p>
          <p>
            <DecisionSource decision={decision} threadRef={threadRef} sources={sources} />
          </p>
        </div>
      ) : null}
    </li>
  );
}

/** Where a decision came from: the user's answer here, or another thread, archived or not. */
function DecisionSource({
  decision,
  threadRef,
  sources,
}: {
  readonly decision: Decision;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
}) {
  const { threadId, questionId } = decision.source;
  if (threadId !== threadRef.threadId) {
    const source = sources.find((entry) => entry.threadId === threadId);
    return (
      <>
        From another thread:{" "}
        <Button
          variant="link"
          size="micro"
          render={
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(scopeThreadRef(threadRef.environmentId, threadId))}
            />
          }
        >
          {source?.title ?? "a thread"}
        </Button>
        {source?.archived ? " (archived)" : ""}
      </>
    );
  }
  if (questionId === undefined) return <>Recorded in this thread</>;
  return (
    <>
      From{" "}
      <Button
        variant="link"
        size="micro"
        onClick={() => revealQuestionInChat(scopedThreadKey(threadRef), questionId)}
      >
        your answer to {questionId}
      </Button>
    </>
  );
}

function DecisionUntil({ decision }: { readonly decision: Decision }) {
  const utc = useSideToolPreferences((state) => state.utc);
  const { expiry } = decision;
  const label = formatDecisionUntil(expiry, decision.createdAt);
  if (expiry.kind === "replaced") return <span>{label}</span>;
  return (
    <Tooltip>
      <TooltipTrigger render={<time dateTime={expiry.at} />}>{label}</TooltipTrigger>
      <TooltipPopup side="top">Until {formatDecisionExactTime(expiry.at, utc)}</TooltipPopup>
    </Tooltip>
  );
}

/** A relative time that ticks on its own, with the exact time on hover. */
function DecisionTime({ iso, verb }: { readonly iso: string; readonly verb: string }) {
  const utc = useSideToolPreferences((state) => state.utc);
  const subscribe = (onChange: () => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delayMs = msUntilRelativeTimeChange(iso);
      if (delayMs === null) return;
      timer = setTimeout(() => {
        onChange();
        schedule();
      }, delayMs);
    };
    schedule();
    return () => clearTimeout(timer);
  };
  const snapshot = () => formatDecisionTime(iso, Date.now());
  const label = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!label) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time
            dateTime={iso}
            className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          />
        }
      >
        {label}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {verb} {formatDecisionExactTime(iso, utc)}
      </TooltipPopup>
    </Tooltip>
  );
}

const reachLabel = (decision: Decision) => {
  switch (decision.scope.kind) {
    case "thread":
      return "this thread";
    case "project":
      return `project ${decision.scope.label}`;
    case "everywhere":
      return "everywhere";
  }
};

function History({
  overview,
  threadRef,
}: {
  readonly overview: DecisionOverview;
  readonly threadRef: ScopedThreadRef;
}) {
  if (overview.history.length === 0)
    return (
      <SideToolEmpty>
        No decisions yet. When an agent records one from your answer, or another thread’s decision
        reaches this one, it shows up here.
      </SideToolEmpty>
    );
  return (
    <div className="text-xs">
      <p className="border-b px-2.5 py-1.5 text-muted-foreground">
        {overview.history.length} {overview.history.length === 1 ? "entry" : "entries"} · newest
        first, in every state
      </p>
      <ul>
        {overview.history.map((decision) => {
          const badge = historyBadge(decision);
          return (
            <li
              key={decision.id}
              aria-label={`${decision.id}, ${badge.label}`}
              className={cn("border-b px-2.5 py-2", !badge.inForce && "text-muted-foreground")}
            >
              <div className="flex min-w-0 items-start gap-2">
                <span className="shrink-0 font-medium tabular-nums">{decision.id}</span>
                <p
                  className={cn(
                    "min-w-0 flex-1 text-sm wrap-anywhere whitespace-pre-wrap",
                    badge.inForce && "text-foreground",
                  )}
                >
                  {withoutInvisibleCharacters(decision.text)}
                </p>
                <Badge variant={badge.inForce ? "success-outline" : "outline"} size="sm">
                  {badge.label}
                </Badge>
                <DecisionTime iso={decision.createdAt} verb="Recorded" />
              </div>
              <p className="mt-0.5 text-muted-foreground">
                Decision · {reachLabel(decision)} ·{" "}
                <DecisionSource
                  decision={decision}
                  threadRef={threadRef}
                  sources={overview.sources}
                />
                <HistoryOutcome decision={decision} />
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Why a decision stopped applying, or what it replaced. */
function HistoryOutcome({ decision }: { readonly decision: Decision }) {
  switch (decision.state) {
    case "withdrawn":
      return (
        <>
          {" "}
          · withdrawn <DecisionTime iso={decision.updatedAt} verb="Withdrawn" />
        </>
      );
    case "replaced":
      return decision.replacedBy === undefined ? null : <> · replaced by {decision.replacedBy}</>;
    case "expired":
      return decision.expiry.kind === "date" ? (
        <>
          {" "}
          · expired <DecisionTime iso={decision.expiry.at} verb="Expired" />
        </>
      ) : null;
    default:
      return decision.replaces === undefined ? null : <> · replaces {decision.replaces}</>;
  }
}

function NewThread({
  overview,
  threadRef,
}: {
  readonly overview: DecisionOverview;
  readonly threadRef: ScopedThreadRef;
}) {
  const project = overview.scopes.find(({ scope }) => scope.kind === "project")?.scope;
  const projectName = project?.kind === "project" ? project.label : "this project";
  const preview = overview.newThread;
  const size = newThreadSize(preview);
  const leftOut = newThreadLeftOut(overview, threadRef.threadId);
  const reasons = [
    { ids: leftOut.threadOnly, why: "apply to this thread only." },
    { ids: leftOut.awaiting, why: "await your confirmation." },
    {
      ids: leftOut.overCap,
      why: "did not fit under the size cap; the text points the agent to the full list.",
    },
  ].filter(({ ids }) => ids.length > 0);
  return (
    <div className="flex flex-col gap-2 p-2.5 text-xs">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Started as</dt>
        <dd className="min-w-0 truncate">A new thread in {projectName}</dd>
        <dt className="text-muted-foreground">Size</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <div
            role="meter"
            aria-label="Size against the cap"
            aria-valuemin={0}
            aria-valuemax={preview.maxBytes}
            aria-valuenow={preview.bytes}
            className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"
          >
            <div className="h-full bg-primary" style={{ width: `${size.percent}%` }} />
          </div>
          <span>
            <span className="font-medium">{size.bytes}</span> · {size.tokens} · {size.decisions}
          </span>
        </dd>
      </dl>
      {preview.text === "" ? (
        <SideToolEmpty>
          A new thread in {projectName} starts with no decisions. Decisions confirmed for the
          project or everywhere are handed to new threads.
        </SideToolEmpty>
      ) : (
        <section aria-label="What a new thread receives" className="flex flex-col gap-1">
          <h3 className="font-medium text-muted-foreground">
            Exactly what its first turn is handed
          </h3>
          <pre className="rounded-md border bg-muted/40 p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
            {preview.text}
          </pre>
        </section>
      )}
      {reasons.length === 0 ? null : (
        <section aria-label="Left out" className="flex flex-col gap-1">
          <h3 className="font-medium text-muted-foreground">Left out</h3>
          <ul className="flex flex-col gap-0.5">
            {reasons.map(({ ids, why }) => (
              <li key={why}>
                <span className="font-medium tabular-nums">{ids.join(", ")}</span> {why}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
