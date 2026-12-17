import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { isOverride } from "@weave/client-runtime/decisions";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  type Decision,
  type DecisionHistoryPage,
  type DecisionList,
  type DecisionOverview,
  decisionScopeLabel,
  type DecisionSourceThread,
  type ScopedThreadRef,
  type ThreadRecordEntry,
  withoutInvisibleCharacters,
} from "@weave/contracts";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadOpenLink } from "../ThreadOpenLink";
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
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AddOverrideForm, EditDecisionForm, RescopeDecisionForm } from "./DecisionEditors";
import { AwaitingDecisionCard } from "./DecisionTimelineRow";
import { useUserTurnAges } from "../../state/userTurnAges";
import { turnAgeOf } from "../../state/userTurnAges.logic";
import { TurnAgeLabel } from "../waiting/TurnAgeLabel";
import {
  RecordHistory,
  RecordInForceRow,
  RecordProposalCard,
  WithdrawnRecordRow,
} from "./RecordEntryRows";
import { OverrideActivityHistory } from "../threadRecord/OverrideReceipts";
import { useThreadRecordTab } from "../threadRecord/ThreadRecordTab";
import { threadRecordAdd } from "../threadRecord/threadRecordState";
import {
  clearDecisionFocusRequest,
  clearOverrideHistoryRequest,
  clearRecordEntryFocusRequest,
  type DecisionFocusRequest,
  useDecisionFocusRequest,
  useOverrideHistoryRequest,
  useRecordEntryFocusRequest,
} from "./decisionReveal";
import {
  decisionsHistory,
  decisionsHistoryPage,
  decisionsList,
  decisionsOverview,
  decisionsCorrect,
  decisionsRescope,
  decisionsRestore,
  decisionsWithdraw,
} from "./decisionState";
import {
  type DecisionReachGroup,
  type DecisionsViewTab,
  type LocalDecisionChange,
  formatDecisionExactTime,
  formatDecisionTime,
  formatDecisionUntil,
  groupByReach,
  historyBadge,
  newThreadLeftOut,
  newThreadSize,
  overridesHeadline,
  overridesSummary,
  reconcileInForce,
  restoreOffer,
  retireChanges,
  splitByDuration,
  withdrawHelp,
  withdrawnNote,
} from "./decisionsView.logic";

const READ_ONLY_HELP = "This connection can’t change decisions.";

/** A form open on a decision in force: its scope or its wording. */
interface DecisionChange {
  readonly id: string;
  readonly form: "scope" | "edit";
}

/** A change made here, with the source thread a received row named when it was made. */
interface ViewChange extends LocalDecisionChange {
  readonly source: DecisionSourceThread | undefined;
}

function failureToast(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Success") return;
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: formatEnvironmentQueryError(result.cause),
    }),
  );
}

/**
 * A thread's decisions in three views: what applies from its next turn, grouped by reach; its
 * history, newest first; and the decisions block a new thread in its project would start with.
 * `takesReveals` marks the side panel's visible view, the one that shows and releases what another
 * surface asked the panel to show.
 */
export function DecisionsView({
  threadRef,
  takesReveals,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly takesReveals: boolean;
}) {
  const { environmentId, threadId } = threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWithdraw = useAtomValue(decisionsWithdraw.permissionAtom(environmentId));
  const canRestore = useAtomValue(decisionsRestore.permissionAtom(environmentId));
  const canAuthor = useAtomValue(threadRecordAdd.permissionAtom(environmentId));
  const canRescope = useAtomValue(decisionsRescope.permissionAtom(environmentId));
  const canEdit = useAtomValue(decisionsCorrect.permissionAtom(environmentId));
  const withdraw = useAtomCommand(decisionsWithdraw);
  const restore = useAtomCommand(decisionsRestore);
  const query = useEnvironmentQuery(
    canRead ? decisionsOverview({ environmentId, input: { threadId } }) : null,
  );
  const awaitingIds = query.data?.awaiting ?? [];
  const list = useEnvironmentQuery(
    canRead && awaitingIds.length > 0
      ? decisionsList({ environmentId, input: { threadId } })
      : null,
  );
  const awaiting = (list.data?.decisions ?? []).filter(
    ({ id, state }) => state === "awaiting" && awaitingIds.includes(id),
  );
  const [tab, setTab] = useState<DecisionsViewTab>("in-force");
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<DecisionChange | null>(null);
  const revealRequest = useDecisionFocusRequest(threadRef, takesReveals);
  // History's Review stays in this view, so another view on the thread keeps its own place.
  const [review, setReview] = useState<DecisionFocusRequest | null>(null);
  const focusRequest =
    review !== null && (revealRequest === null || review.at >= revealRequest.at)
      ? review
      : revealRequest;
  const clearFocusRequest = () => {
    if (focusRequest === review) setReview(null);
    else clearDecisionFocusRequest(threadRef);
  };
  const focusId =
    focusRequest !== null && awaiting.some(({ id }) => id === focusRequest.id)
      ? focusRequest.id
      : null;
  if ((focusId !== null || focusRequest?.id === null) && tab !== "in-force") setTab("in-force");
  const entryFocusId = useRecordEntryFocusRequest(threadRef, takesReveals);
  const recordOverview = query.data?.record;
  // An entry in force or awaiting shows in In force; any other entry, or one from a server
  // without record entries in its overview, shows in the Thread record tab.
  const entryTab =
    entryFocusId === null || query.data === null
      ? null
      : recordOverview !== undefined &&
          [...recordOverview.inForce, ...recordOverview.proposed].some(
            ({ id }) => id === entryFocusId,
          )
        ? "in-force"
        : "record";
  if (entryTab !== null && tab !== entryTab) setTab(entryTab);
  const historyRequested = useOverrideHistoryRequest(threadRef, takesReveals);
  if (historyRequested && focusId === null && entryTab === null && tab !== "history")
    setTab("history");
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the request lives in a store the composer's Overrides block shares, so this view releases it once it shows History
  useEffect(() => {
    if (historyRequested) clearOverrideHistoryRequest(threadRef);
  }, [historyRequested, threadRef]);
  const record = useThreadRecordTab({
    threadRef,
    focusEntryId: entryTab === "record" ? entryFocusId : null,
    onFocused: () => clearRecordEntryFocusRequest(threadRef),
    onChanged: query.refresh,
  });
  // Record entries withdrawn here keep their row, with Undo, until the panel closes.
  const [recordWithdrawn, setRecordWithdrawn] = useState<
    Readonly<Record<string, ThreadRecordEntry>>
  >({});
  const refreshRecord = () => {
    query.refresh();
    record.refresh();
  };
  const recordRestored = (entry: ThreadRecordEntry) => {
    setRecordWithdrawn((current) => {
      const next = { ...current };
      delete next[entry.id];
      return next;
    });
    refreshRecord();
  };
  const recordDrafts = useThreadShell(threadRef)?.recordDraftCount ?? 0;
  const overviewData = query.data;
  const overviewRead = { at: query.dataUpdatedAt, busy: query.isPending || query.error !== null };
  const listRead = { at: list.dataUpdatedAt, busy: list.isPending || list.error !== null };
  const refreshOverview = query.refresh;
  const refreshList = list.refresh;
  // Data read before the request is re-read; data read after it that does not list the decision
  // as awaiting settles it, so it never lingers to grab focus later.
  const focusStale =
    focusRequest !== null && overviewData !== null && overviewRead.at < focusRequest.at;
  const listStale =
    focusRequest !== null &&
    focusRequest.id !== null &&
    overviewData?.awaiting.includes(focusRequest.id) === true &&
    listRead.at < focusRequest.at;
  const focusSettled =
    focusRequest !== null && focusId === null && overviewData !== null && !focusStale && !listStale;
  if (focusSettled && focusRequest === review) setReview(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the request lives in a store other surfaces share, so stale data is re-read and a settled request released there
  useEffect(() => {
    if (focusId !== null) return;
    if (focusStale && !overviewRead.busy) refreshOverview();
    else if (!focusStale && listStale && !listRead.busy) refreshList();
    else if (focusSettled && focusRequest === revealRequest) clearDecisionFocusRequest(threadRef);
  }, [
    focusId,
    focusStale,
    listStale,
    focusSettled,
    focusRequest,
    revealRequest,
    overviewRead.busy,
    listRead.busy,
    refreshOverview,
    refreshList,
    threadRef,
  ]);
  const [changes, setChanges] = useState<Readonly<Record<string, ViewChange>>>({});
  const [expanded, setExpanded] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const copy = useSideToolCopy();
  const overview = query.data;
  const [seen, setSeen] = useState({ overview, at: query.dataUpdatedAt });
  if (overview && (overview !== seen.overview || query.dataUpdatedAt !== seen.at)) {
    setSeen({ overview, at: query.dataUpdatedAt });
    const live = retireChanges(overview.inForce, query.dataUpdatedAt, changes);
    if (live !== changes) setChanges(live);
    const restored = overview.record?.inForce.filter((entry) => {
      const withdrawn = recordWithdrawn[entry.id];
      return withdrawn && entry.revision > withdrawn.revision;
    });
    if (restored?.length) {
      const next = { ...recordWithdrawn };
      for (const entry of restored) delete next[entry.id];
      setRecordWithdrawn(next);
    }
  }

  async function withdrawDecision(decision: Decision) {
    if (busy !== null || !canWithdraw) return;
    setBusy(decision.id);
    const source = sources.find(({ threadId: id }) => id === decision.source.threadId);
    const result = await withdraw({ environmentId, input: { id: decision.id } });
    setBusy(null);
    if (result._tag === "Success" && changing?.id === decision.id) setChanging(null);
    failureToast(`Could not ${isOverride(decision) ? "end" : "withdraw"} ${decision.id}`, result);
    if (result._tag === "Success")
      setChanges((current) => ({
        ...current,
        [decision.id]: { decision: result.value, withdrawn: true, at: Date.now(), source },
      }));
    query.refresh();
  }

  async function undoWithdraw(decision: Decision) {
    if (busy !== null || !canRestore) return;
    setBusy(decision.id);
    const result = await restore({ environmentId, input: { id: decision.id } });
    setBusy(null);
    failureToast(`Could not put ${decision.id} back in force`, result);
    if (result._tag === "Success") {
      const source = changes[decision.id]?.source;
      setChanges((current) => ({
        ...current,
        [decision.id]: { decision: result.value, withdrawn: false, at: Date.now(), source },
      }));
      setExpanded((ids) => ids.filter((id) => id !== decision.id));
    }
    query.refresh();
  }

  const reconciled = overview
    ? reconcileInForce(overview.inForce, changes)
    : { rows: [], withdrawn: new Set<string>() };
  const split = splitByDuration(
    reconciled.rows,
    overview
      ? [
          ...(overview.record?.inForce ?? []),
          ...Object.values(recordWithdrawn).filter(
            ({ id }) => !overview.record?.inForce.some((entry) => entry.id === id),
          ),
        ]
      : [],
  );
  const overrideGroups = overview
    ? groupByReach(split.overrides.rows, overview.scopes, split.overrides.records)
    : [];
  const permanentGroups = overview
    ? groupByReach(split.permanent.rows, overview.scopes, split.permanent.records)
    : [];
  const applying = reconciled.rows.filter(({ id }) => !reconciled.withdrawn.has(id));
  const sources = [
    ...(overview?.sources ?? []),
    ...Object.values(changes).flatMap(({ source }) => (source ? [source] : [])),
  ];
  const previewText = overview?.newThread.text ?? "";
  // A tab the user picks wins over a request to show a card.
  const chooseTab = (value: DecisionsViewTab) => {
    setTab(value);
    setReview(null);
    if (!takesReveals) return;
    clearDecisionFocusRequest(threadRef);
    clearRecordEntryFocusRequest(threadRef);
  };
  const startAdding = () => {
    setTab("in-force");
    setAdding(true);
  };
  const settled = (title: string) => {
    toastManager.add(stackedThreadToast({ type: "success", title }));
    query.refresh();
  };
  const copyPreview = () => {
    if (previewText !== "") void copy.copy(previewText, "preview");
  };

  return (
    <Tabs.Root value={tab} onValueChange={chooseTab} className="@container/side-tool min-w-0">
      <SideToolStrip
        name="Overrides"
        wideActions
        restoreOverflowFocus={!adding}
        views={
          <SideToolTabs
            label="Overrides views"
            value={tab}
            onChange={(value) => chooseTab(value as DecisionsViewTab)}
            tabs={[
              {
                value: "in-force",
                label: "In force",
                count: applying.length + (overview?.record?.inForce.length ?? 0),
              },
              { value: "history", label: "History" },
              { value: "record", label: "Thread record", count: record.count },
              { value: "new-thread", label: "New thread" },
            ]}
          />
        }
        search={tab === "record" ? record.search : null}
        filter={tab === "record" ? record.filter : null}
        actions={
          tab === "in-force" ? (
            <HelpButton
              help={
                canAuthor
                  ? "Make a temporary exception with a scope and an end date. It applies from each thread’s next turn, or at once to running agents if you choose, and stops on its own."
                  : READ_ONLY_HELP
              }
              variant="ghost-muted"
              disabled={!canAuthor || adding}
              onClick={startAdding}
            >
              <PlusIcon />
              Add override
            </HelpButton>
          ) : tab === "record" ? (
            record.actions
          ) : tab === "new-thread" ? (
            <SideToolCopyButton
              label="Copy what a new thread receives"
              copied={copy.isCopied("preview")}
              disabled={previewText === ""}
              onCopy={copyPreview}
            />
          ) : null
        }
        overflowActions={
          tab === "in-force" ? (
            <MenuItem disabled={!canAuthor || adding} onClick={startAdding}>
              Add override
            </MenuItem>
          ) : tab === "record" ? (
            record.overflowActions
          ) : tab === "new-thread" ? (
            <MenuItem disabled={previewText === ""} onClick={copyPreview}>
              {copy.isCopied("preview") ? "Copied" : "Copy what a new thread receives"}
            </MenuItem>
          ) : null
        }
      />
      {tab === "record" ? (
        // The record has its own store, so it shows even when decisions can't be read.
        <Tabs.Panel value="record">{record.body}</Tabs.Panel>
      ) : tab === "history" && !overview ? (
        // Agents' override changes come from the record too, so they show before decisions load.
        <Tabs.Panel value="history">
          <OverrideActivityHistory threadRef={threadRef} onChanged={refreshRecord} />
        </Tabs.Panel>
      ) : !canRead ? (
        <SideToolEmpty>This connection can’t read decisions.</SideToolEmpty>
      ) : !overview ? (
        query.error ? (
          <SideToolEmpty>
            {query.error}{" "}
            <Button size="xs" variant="ghost" onClick={query.refresh}>
              Retry
            </Button>
          </SideToolEmpty>
        ) : (
          <SideToolEmpty>Loading decisions…</SideToolEmpty>
        )
      ) : (
        <>
          {query.error ? (
            <p
              role="status"
              className="flex items-center gap-2 border-b px-2.5 py-1 text-xs text-muted-foreground"
            >
              <span className="min-w-0 flex-1">Couldn’t refresh: {query.error}</span>
              <Button size="xs" variant="ghost" onClick={query.refresh}>
                Retry
              </Button>
            </p>
          ) : null}
          <Tabs.Panel value="in-force">
            <InForce
              overview={overview}
              threadRef={threadRef}
              leading={
                <>
                  {adding ? (
                    <AddOverrideForm
                      threadRef={threadRef}
                      scopes={overview.scopes}
                      onAdded={(entry, reported) => {
                        refreshRecord();
                        if (!reported)
                          toastManager.add(
                            stackedThreadToast({
                              type: "success",
                              title: `Added ${withoutInvisibleCharacters(entry.label)}`,
                            }),
                          );
                      }}
                      onReachChanged={query.refresh}
                      onClose={() => setAdding(false)}
                    />
                  ) : null}
                  {overview.record !== undefined || recordDrafts === 0 ? null : (
                    <p className="flex items-center gap-2 border-b px-2.5 py-1.5 text-muted-foreground">
                      <span className="min-w-0 flex-1">
                        {recordDrafts === 1
                          ? "1 proposed thread record entry"
                          : `${recordDrafts} proposed thread record entries`}
                      </span>
                      <Button size="xs" variant="outline" onClick={() => chooseTab("record")}>
                        Review
                      </Button>
                    </p>
                  )}
                </>
              }
              trailing={
                (awaiting.length === 0 || !list.data) &&
                (overview.record?.proposed.length ?? 0) === 0 ? null : (
                  <AwaitingSection
                    decisions={list.data ? awaiting : []}
                    proposals={overview.record?.proposed ?? []}
                    focusId={focusId}
                    onFocused={clearFocusRequest}
                    entryFocusId={entryTab === "in-force" ? entryFocusId : null}
                    onEntryFocused={() => clearRecordEntryFocusRequest(threadRef)}
                    scopes={list.data?.scopes ?? overview.scopes}
                    replaced={list.data?.replaced ?? []}
                    threadRef={threadRef}
                    onChanged={() => {
                      list.refresh();
                      refreshRecord();
                    }}
                  />
                )
              }
              overrideGroups={overrideGroups}
              permanentGroups={permanentGroups}
              applying={applying}
              withdrawn={reconciled.withdrawn}
              sources={sources}
              expanded={expanded}
              busy={busy}
              canWithdraw={canWithdraw}
              canRestore={canRestore}
              canRescope={canRescope}
              canEdit={canEdit}
              changing={changing}
              onChange={setChanging}
              onReachChanged={query.refresh}
              onRescoped={(from, to) => {
                setChanging(null);
                settled(`${from.id} now applies to ${decisionScopeLabel(to.scope)}, as ${to.id}`);
              }}
              onEdited={(from, to) => {
                setChanging(null);
                settled(`${from.id} now reads as you wrote it, as ${to.id}`);
              }}
              onWithdraw={(decision) => void withdrawDecision(decision)}
              onUndo={(decision) => void undoWithdraw(decision)}
              onToggle={(id) =>
                setExpanded((ids) =>
                  ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id],
                )
              }
              entryFocusId={entryTab === "in-force" ? entryFocusId : null}
              onEntryFocused={() => clearRecordEntryFocusRequest(threadRef)}
              onRecordChanged={refreshRecord}
              onRecordWithdrawn={(entry) =>
                setRecordWithdrawn((current) => ({ ...current, [entry.id]: entry }))
              }
              onRecordRestored={recordRestored}
            />
          </Tabs.Panel>
          <Tabs.Panel value="history">
            <OverrideActivityHistory threadRef={threadRef} onChanged={refreshRecord} />
            <History
              threadRef={threadRef}
              onRestored={query.refresh}
              onReview={(decision) => {
                setTab("in-force");
                setReview({ id: decision.id, at: Date.now() });
              }}
            />
            <RecordHistory
              threadRef={threadRef}
              onRestored={recordRestored}
              onShowAll={() => chooseTab("record")}
            />
          </Tabs.Panel>
          <Tabs.Panel value="new-thread">
            <NewThread overview={overview} />
          </Tabs.Panel>
        </>
      )}
    </Tabs.Root>
  );
}

/**
 * What this thread's agent proposed and awaits the user: its decisions, as the cards the chat
 * shows, and its thread record proposals.
 */
function AwaitingSection({
  decisions,
  proposals,
  focusId,
  onFocused,
  entryFocusId,
  onEntryFocused,
  scopes,
  replaced,
  threadRef,
  onChanged,
}: {
  readonly decisions: ReadonlyArray<Decision>;
  readonly proposals: ReadonlyArray<ThreadRecordEntry>;
  /** The card another surface asked to show: it is scrolled to and focused once, on mount. */
  readonly focusId: string | null;
  readonly onFocused: () => void;
  readonly entryFocusId: string | null;
  readonly onEntryFocused: () => void;
  readonly scopes: DecisionList["scopes"];
  readonly replaced: DecisionList["replaced"];
  readonly threadRef: ScopedThreadRef;
  readonly onChanged: () => void;
}) {
  const turnAges = useUserTurnAges([
    ...decisions.map((decision) => ({ thread: threadRef, at: decision.createdAt })),
    ...proposals.map((entry) => ({ thread: threadRef, at: entry.writtenAt })),
  ]);
  return (
    <section aria-label="Proposed">
      <h3 className="flex items-center gap-2 border-b bg-muted/50 px-2.5 py-1 font-medium text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          Proposed{" "}
          <span className="tabular-nums opacity-75">{decisions.length + proposals.length}</span>
        </span>
        <span className="shrink-0 font-normal">applies once confirmed</span>
      </h3>
      <div className="flex flex-col gap-2 border-b p-2">
        {decisions.map((decision) => (
          <div
            key={`${decision.id}:${decision.updatedAt}`}
            tabIndex={-1}
            className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            ref={
              decision.id === focusId
                ? (node) => {
                    if (node === null) return;
                    node.scrollIntoView({ block: "nearest" });
                    node.focus({ preventScroll: true });
                    onFocused();
                  }
                : undefined
            }
          >
            <TurnAgeLabel
              turns={turnAgeOf(turnAges, threadRef, decision.createdAt)}
              verb="Proposed"
              className="block px-1"
            />
            <AwaitingDecisionCard
              elementId={`decisions-panel-${decision.id}`}
              decision={decision}
              scopes={scopes}
              replaces={replaced.find(({ id }) => id === decision.replaces)}
              threadRef={threadRef}
              onChanged={onChanged}
            />
          </div>
        ))}
        {proposals.map((entry) => (
          <div key={`${entry.id}:${entry.revision}`}>
            <TurnAgeLabel
              turns={turnAgeOf(turnAges, threadRef, entry.writtenAt)}
              verb="Proposed"
              className="block px-1"
            />
            <RecordProposalCard
              entry={entry}
              threadRef={threadRef}
              focused={entry.id === entryFocusId}
              onFocused={onEntryFocused}
              onChanged={onChanged}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function InForce({
  overview,
  threadRef,
  leading,
  trailing,
  overrideGroups,
  permanentGroups,
  applying,
  withdrawn,
  sources,
  expanded,
  busy,
  canWithdraw,
  canRestore,
  canRescope,
  canEdit,
  changing,
  onChange,
  onRescoped,
  onEdited,
  onReachChanged,
  onWithdraw,
  onUndo,
  onToggle,
  entryFocusId,
  onEntryFocused,
  onRecordChanged,
  onRecordWithdrawn,
  onRecordRestored,
}: {
  readonly overview: DecisionOverview;
  readonly threadRef: ScopedThreadRef;
  /** The add forms, above what applies. */
  readonly leading: ReactNode;
  /** What the agent proposed and awaits the user, below what applies, so it never crowds it. */
  readonly trailing: ReactNode;
  /** Temporary exceptions, the view's subject. */
  readonly overrideGroups: ReadonlyArray<DecisionReachGroup>;
  /** Guidance with no end, kept reachable to move to its source and withdraw. */
  readonly permanentGroups: ReadonlyArray<DecisionReachGroup>;
  readonly applying: ReadonlyArray<Decision>;
  readonly withdrawn: ReadonlySet<string>;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
  readonly expanded: ReadonlyArray<string>;
  readonly busy: string | null;
  readonly canWithdraw: boolean;
  readonly canRestore: boolean;
  readonly canRescope: boolean;
  readonly canEdit: boolean;
  /** The decision in force whose scope or wording form is open. */
  readonly changing: DecisionChange | null;
  readonly onChange: (change: DecisionChange | null) => void;
  readonly onRescoped: (from: Decision, to: Decision) => void;
  readonly onEdited: (from: Decision, to: Decision) => void;
  readonly onReachChanged: () => void;
  readonly onWithdraw: (decision: Decision) => void;
  readonly onUndo: (decision: Decision) => void;
  readonly onToggle: (id: string) => void;
  /** The record entry another surface asked to show. */
  readonly entryFocusId: string | null;
  readonly onEntryFocused: () => void;
  readonly onRecordChanged: () => void;
  readonly onRecordWithdrawn: (entry: ThreadRecordEntry) => void;
  readonly onRecordRestored: (entry: ThreadRecordEntry) => void;
}) {
  const summary = overridesSummary(applying, overview, threadRef.threadId);
  const isChanging = (decision: Decision, form: DecisionChange["form"]) =>
    changing?.id === decision.id && changing.form === form;
  const toggle = (decision: Decision, form: DecisionChange["form"]) =>
    onChange(isChanging(decision, form) ? null : { id: decision.id, form });
  const shownCount = (group: DecisionReachGroup) =>
    group.decisions.filter(({ id }) => !withdrawn.has(id)).length +
    group.entries.filter(({ state }) => state !== "retired").length;
  const reachGroups = (groups: ReadonlyArray<DecisionReachGroup>) =>
    groups.map((group) => (
      <section key={group.kind} aria-label={group.label}>
        <h4 className="flex items-center gap-2 border-b bg-muted/50 px-2.5 py-1 font-medium text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {group.label} <span className="tabular-nums opacity-75">{shownCount(group)}</span>
          </span>
          <span className="shrink-0 font-normal">{group.reach}</span>
        </h4>
        <ul>
          {group.decisions.map((decision) =>
            withdrawn.has(decision.id) ? (
              <WithdrawnRow
                key={decision.id}
                decision={decision}
                group={group}
                threadRef={threadRef}
                sources={sources}
                expanded={expanded.includes(decision.id)}
                disabled={busy !== null}
                canRestore={canRestore}
                onUndo={() => onUndo(decision)}
                onToggle={() => onToggle(decision.id)}
              />
            ) : (
              <li
                key={decision.id}
                aria-label={`${decision.id}, in force`}
                className="border-b px-2.5 py-2"
              >
                <DecisionBody
                  decision={decision}
                  threadRef={threadRef}
                  sources={sources}
                  trailing={
                    <span className="flex flex-wrap items-center gap-1">
                      {decision.source.threadId === threadRef.threadId ? (
                        <>
                          <HelpButton
                            help={
                              canRescope
                                ? "Choose another scope and see who it reaches before saving."
                                : READ_ONLY_HELP
                            }
                            variant="ghost-muted"
                            aria-pressed={isChanging(decision, "scope")}
                            disabled={!canRescope || busy !== null}
                            onClick={() => toggle(decision, "scope")}
                          >
                            Change scope
                          </HelpButton>
                          <HelpButton
                            help={
                              canEdit
                                ? "Reword it; your wording replaces it at the same scope and end date."
                                : READ_ONLY_HELP
                            }
                            variant="ghost-muted"
                            aria-label={`Edit ${decision.id}`}
                            aria-pressed={isChanging(decision, "edit")}
                            disabled={!canEdit || busy !== null}
                            onClick={() => toggle(decision, "edit")}
                          >
                            Edit
                          </HelpButton>
                        </>
                      ) : null}
                      <HelpButton
                        help={
                          canWithdraw
                            ? `${isOverride(decision) ? "End it early. " : ""}${withdrawHelp(group)}`
                            : READ_ONLY_HELP
                        }
                        variant="ghost-muted"
                        disabled={!canWithdraw || busy !== null}
                        onClick={() => onWithdraw(decision)}
                      >
                        {isOverride(decision) ? "End now" : "Withdraw"}
                      </HelpButton>
                    </span>
                  }
                />
                {isChanging(decision, "scope") ? (
                  <RescopeDecisionForm
                    decision={decision}
                    scopes={overview.scopes}
                    threadRef={threadRef}
                    onChanged={(next) => onRescoped(decision, next)}
                    onReachChanged={onReachChanged}
                    onCancel={() => onChange(null)}
                  />
                ) : null}
                {isChanging(decision, "edit") ? (
                  <EditDecisionForm
                    decision={decision}
                    threadRef={threadRef}
                    onChanged={(next) => onEdited(decision, next)}
                    onStale={onReachChanged}
                    onCancel={() => onChange(null)}
                  />
                ) : null}
              </li>
            ),
          )}
          {group.entries.map((entry) =>
            entry.state === "retired" ? (
              <WithdrawnRecordRow
                key={`${entry.id}:${entry.revision}`}
                entry={entry}
                threadRef={threadRef}
                onRestored={onRecordRestored}
              />
            ) : (
              <RecordInForceRow
                key={`${entry.id}:${entry.revision}`}
                entry={entry}
                threadRef={threadRef}
                scopes={overview.scopes}
                sources={sources}
                focused={entry.id === entryFocusId}
                onFocused={onEntryFocused}
                onChanged={onRecordChanged}
                onWithdrawn={onRecordWithdrawn}
                onReachChanged={onReachChanged}
              />
            ),
          )}
        </ul>
      </section>
    ));
  const permanentCount = permanentGroups.reduce((total, group) => total + shownCount(group), 0);
  return (
    <div className="text-xs">
      {leading}
      <section aria-label="Overrides">
        {overrideGroups.length === 0 ? (
          <SideToolEmpty>
            No overrides apply to this thread. An override is a rare, temporary exception to how
            agents normally work here, with a scope and an end date.
          </SideToolEmpty>
        ) : (
          <>
            <p className="border-b px-2.5 py-1.5 text-muted-foreground">
              <span className="font-medium text-foreground">{overridesHeadline(summary)}</span> from
              this thread’s next turn
              {summary.fromOtherThreads > 0
                ? ` · ${summary.fromOtherThreads} from other threads`
                : ""}
              {summary.awaiting > 0 ? ` · ${summary.awaiting} proposed` : ""}
            </p>
            {reachGroups(overrideGroups)}
          </>
        )}
      </section>
      {permanentGroups.length === 0 ? null : (
        <section aria-label="Permanent guidance">
          <h3 className="flex items-center gap-2 border-b px-2.5 pt-3 pb-1 font-medium text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              Permanent guidance <span className="tabular-nums opacity-75">{permanentCount}</span>
            </span>
            <span className="shrink-0 font-normal">no end date</span>
          </h3>
          <p className="border-b px-2.5 py-1.5 text-muted-foreground">
            Recorded before overrides and still applied. Move what still matters to where it
            belongs, such as project instructions or a ticket, then withdraw it here.
          </p>
          {reachGroups(permanentGroups)}
        </section>
      )}
      {trailing}
    </div>
  );
}

/** A full decision row: its text, condition, source and how long it applies. */
function DecisionBody({
  decision,
  threadRef,
  sources,
  trailing,
}: {
  readonly decision: Decision;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-start gap-2">
        <CheckCircle2Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />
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
        <span className="flex min-w-0 flex-1 basis-48 flex-wrap items-baseline gap-x-1">
          <DecisionSource decision={decision} threadRef={threadRef} sources={sources} />
          <span aria-hidden>·</span>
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
  const ended = isOverride(decision);
  return (
    <li
      aria-label={`${decision.id}, ${ended ? "ended" : "withdrawn"}`}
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
          {ended ? "Ended" : "Withdrawn"}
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
        <div className="mt-1 mb-1 flex min-w-0 flex-col gap-1 pl-7">
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">{text}</p>
          {decision.condition === undefined ? null : (
            <blockquote className="border-l-2 border-border pl-2 wrap-anywhere">
              Your condition: “{withoutInvisibleCharacters(decision.condition)}”
            </blockquote>
          )}
          <p>{withdrawnNote(group, ended)}</p>
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-1">
            <DecisionSource decision={decision} threadRef={threadRef} sources={sources} />
          </p>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Where a decision came from: the user's answer to a question, here or in another thread, which
 * is named, marked when archived, and truncated to fit.
 */
function DecisionSource({
  decision,
  threadRef,
  sources,
}: {
  readonly decision: Decision;
  readonly threadRef: ScopedThreadRef;
  readonly sources: ReadonlyArray<DecisionSourceThread>;
}) {
  const { threadId } = decision.source;
  const questionId = withoutInvisibleCharacters(decision.source.questionId ?? "") || undefined;
  if (threadId !== threadRef.threadId) {
    const source = sources.find((entry) => entry.threadId === threadId);
    const title = source ? withoutInvisibleCharacters(source.title) : "";
    return (
      <span className="flex min-w-0 max-w-full items-baseline gap-x-1">
        <span className="shrink-0">
          {questionId === undefined ? "From" : `From your answer to ${questionId} in`}
        </span>
        <span className="flex min-w-0 [&>*]:max-w-full [&>*]:min-w-0">
          <Button
            variant="link"
            size="micro"
            render={<ThreadOpenLink thread={scopeThreadRef(threadRef.environmentId, threadId)} />}
          >
            <span className="truncate">{title === "" ? "another thread" : title}</span>
          </Button>
        </span>
        {source?.archived ? <span className="shrink-0">(archived)</span> : null}
      </span>
    );
  }
  if (questionId === undefined) return <span>Recorded in this thread</span>;
  return (
    <span className="flex min-w-0 items-baseline gap-x-1">
      From
      <Button
        variant="link"
        size="micro"
        onClick={() =>
          revealQuestionInChat(scopedThreadKey(threadRef), decision.source.questionId!)
        }
      >
        your answer to {questionId}
      </Button>
    </span>
  );
}

function DecisionUntil({ decision }: { readonly decision: Decision }) {
  const timeZone = useSideToolPreferences((state) => (state.utc ? "UTC" : undefined));
  const { expiry } = decision;
  const label = formatDecisionUntil(expiry, decision.createdAt, timeZone);
  if (expiry.kind === "replaced") return <span className="shrink-0">{label}</span>;
  return (
    <Tooltip>
      <TooltipTrigger render={<time dateTime={expiry.at} className="shrink-0" />}>
        {label}
      </TooltipTrigger>
      <TooltipPopup side="top">Until {formatDecisionExactTime(expiry.at, timeZone)}</TooltipPopup>
    </Tooltip>
  );
}

/** A relative time that ticks on its own, with the exact time on hover. */
function DecisionTime({ iso, verb }: { readonly iso: string; readonly verb: string }) {
  const timeZone = useSideToolPreferences((state) => (state.utc ? "UTC" : undefined));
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
  const snapshot = () => formatDecisionTime(iso, Date.now(), timeZone);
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
        {verb} {formatDecisionExactTime(iso, timeZone)}
      </TooltipPopup>
    </Tooltip>
  );
}

const reachLabel = (decision: Decision) => {
  switch (decision.scope.kind) {
    case "thread":
      return "this thread";
    case "project":
      return `project ${withoutInvisibleCharacters(decision.scope.label)}`;
    case "everywhere":
      return "everywhere";
  }
};

/**
 * History. The newest page refreshes on its own until the user shows older pages; then the
 * newest page is kept as it was and each older page is read once, from the boundary it was
 * opened at, so nothing shifts under the reader. Refresh goes back to the live newest page.
 */
function History({
  threadRef,
  onRestored,
  onReview,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onRestored: () => void;
  readonly onReview: (decision: Decision) => void;
}) {
  const { environmentId } = threadRef;
  const canRestore = useAtomValue(decisionsRestore.permissionAtom(environmentId));
  const restore = useAtomCommand(decisionsRestore);
  const [frozen, setFrozen] = useState<{
    readonly first: DecisionHistoryPage;
    readonly older: ReadonlyArray<number>;
  } | null>(null);
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, RestoreOutcome>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // Restore's end-date check reads the time History opened; the server checks again on Restore.
  const [openedAt] = useState(() => Date.now());

  async function restoreDecision(decision: Decision) {
    if (busy !== null || !canRestore) return;
    setBusy(decision.id);
    const result = await restore({ environmentId, input: { id: decision.id } });
    setBusy(null);
    setOutcomes((current) => ({
      ...current,
      [decision.id]:
        result._tag === "Success"
          ? { decision: result.value }
          : { refusal: formatEnvironmentQueryError(result.cause) },
    }));
    if (result._tag === "Success") onRestored();
  }

  const actions: HistoryActions = {
    threadId: threadRef.threadId,
    openedAt,
    outcomes,
    busy,
    canRestore,
    onRestore: (decision) => void restoreDecision(decision),
    onReview,
  };
  return (
    <div className="text-xs">
      {frozen === null ? (
        <HistoryPage
          threadRef={threadRef}
          family={decisionsHistory}
          before={undefined}
          last
          actions={actions}
          onShowOlder={(first) => setFrozen({ first, older: [first.next!] })}
        />
      ) : (
        <>
          <HistoryIntro onRefresh={() => setFrozen(null)} />
          <HistoryRows threadRef={threadRef} page={frozen.first} actions={actions} />
          {frozen.older.map((before, index) => (
            <HistoryPage
              key={before}
              threadRef={threadRef}
              family={decisionsHistoryPage}
              before={before}
              last={index === frozen.older.length - 1}
              actions={actions}
              onShowOlder={(page) => setFrozen({ ...frozen, older: [...frozen.older, page.next!] })}
            />
          ))}
        </>
      )}
    </div>
  );
}

function HistoryIntro({ onRefresh }: { readonly onRefresh?: () => void }) {
  return (
    <p className="flex items-center gap-2 border-b px-2.5 py-1.5 text-muted-foreground">
      <span className="min-w-0 flex-1">
        Newest first: every decision that reaches this thread, in every state
      </span>
      {onRefresh ? (
        <Button size="xs" variant="ghost" onClick={onRefresh}>
          Refresh
        </Button>
      ) : null}
    </p>
  );
}

function HistoryPage({
  threadRef,
  family,
  before,
  last,
  actions,
  onShowOlder,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly family: typeof decisionsHistory;
  readonly before: number | undefined;
  readonly last: boolean;
  readonly actions: HistoryActions;
  readonly onShowOlder: (page: DecisionHistoryPage) => void;
}) {
  const first = before === undefined;
  const { environmentId, threadId } = threadRef;
  const query = useEnvironmentQuery(
    family({
      environmentId,
      input: before === undefined ? { threadId } : { threadId, before },
    }),
  );
  const page = query.data;
  if (!page)
    return query.error ? (
      <SideToolEmpty>
        {query.error}{" "}
        <Button size="xs" variant="ghost" onClick={query.refresh}>
          Retry
        </Button>
      </SideToolEmpty>
    ) : (
      <SideToolEmpty>Loading history…</SideToolEmpty>
    );
  if (first && page.decisions.length === 0)
    return (
      <SideToolEmpty>
        No decisions yet. When an agent records one from your answer, or another thread’s decision
        reaches this one, it shows up here.
      </SideToolEmpty>
    );
  return (
    <>
      {first ? <HistoryIntro /> : null}
      <HistoryRows threadRef={threadRef} page={page} actions={actions} />
      {last && page.next !== null ? (
        <div className="flex p-2">
          <Button size="xs" variant="outline" onClick={() => onShowOlder(page)}>
            Show older
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** What a Restore from History returned: the decision back in force, or why the server refused. */
type RestoreOutcome = { readonly decision: Decision } | { readonly refusal: string };

interface HistoryActions {
  readonly threadId: ScopedThreadRef["threadId"];
  readonly openedAt: number;
  readonly outcomes: Readonly<Record<string, RestoreOutcome>>;
  readonly busy: string | null;
  readonly canRestore: boolean;
  readonly onRestore: (decision: Decision) => void;
  readonly onReview: (decision: Decision) => void;
}

function HistoryRows({
  threadRef,
  page,
  actions,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly page: DecisionHistoryPage;
  readonly actions: HistoryActions;
}) {
  return (
    <ul>
      {page.decisions.map((listed) => {
        const outcome = actions.outcomes[listed.id];
        // A restore made here shows until the page itself lists a newer copy.
        const decision =
          outcome !== undefined &&
          "decision" in outcome &&
          Date.parse(outcome.decision.updatedAt) > Date.parse(listed.updatedAt)
            ? outcome.decision
            : listed;
        const refusal =
          outcome !== undefined && "refusal" in outcome && decision.state === "withdrawn"
            ? outcome.refusal
            : null;
        const badge = historyBadge(decision);
        return (
          <li
            key={decision.id}
            aria-label={`${decision.id}, ${badge.label}`}
            className={cn("border-b px-2.5 py-2", !badge.inForce && "text-muted-foreground")}
          >
            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5">
              <span className="shrink-0 font-medium tabular-nums">{decision.id}</span>
              <p
                className={cn(
                  "min-w-0 flex-1 basis-40 text-sm wrap-anywhere whitespace-pre-wrap",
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
            {decision.condition === undefined ? null : (
              <blockquote className="mt-0.5 border-l-2 border-border pl-2 text-muted-foreground wrap-anywhere">
                Your condition: “{withoutInvisibleCharacters(decision.condition)}”
              </blockquote>
            )}
            <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1 text-muted-foreground">
              <span className="min-w-0 wrap-anywhere">Decision · {reachLabel(decision)} ·</span>
              <DecisionSource decision={decision} threadRef={threadRef} sources={page.sources} />
              <span aria-hidden>·</span>
              <DecisionUntil decision={decision} />
              <HistoryOutcome decision={decision} listed={page.decisions} />
            </p>
            <HistoryRowAction decision={decision} refusal={refusal} actions={actions} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A History row's action: Restore on a withdrawn decision, or why it can't be restored, and
 * Review on one of this thread's decisions awaiting the user.
 */
function HistoryRowAction({
  decision,
  refusal,
  actions,
}: {
  readonly decision: Decision;
  readonly refusal: string | null;
  readonly actions: HistoryActions;
}) {
  if (decision.state === "awaiting" && decision.source.threadId === actions.threadId)
    return (
      <div className="mt-1 flex">
        <HelpButton
          help="Open In force to confirm, edit or discard this decision and set its scope and end date."
          variant="outline"
          onClick={() => actions.onReview(decision)}
        >
          Review
        </HelpButton>
      </div>
    );
  const offer = restoreOffer(decision, actions.openedAt);
  if (offer.kind === "none") return null;
  if (offer.kind === "blocked") return <p className="mt-1">{offer.reason}</p>;
  return (
    <div className="mt-1 flex min-w-0 flex-col items-start gap-1">
      <HelpButton
        help={actions.canRestore ? offer.help : READ_ONLY_HELP}
        variant="outline"
        disabled={!actions.canRestore || actions.busy !== null}
        onClick={() => actions.onRestore(decision)}
      >
        <Undo2Icon />
        Restore
      </HelpButton>
      {refusal === null ? null : (
        <p role="alert" className="text-destructive-foreground wrap-anywhere">
          {refusal}
        </p>
      )}
    </div>
  );
}

/** A replacement with the same wording and condition is a scope change, not a new decision. */
const isScopeChange = (a: Decision, b: Decision) =>
  a.text === b.text && a.condition === b.condition && a.scope.kind !== b.scope.kind;

/** Why a decision stopped applying, or what it replaced. */
function HistoryOutcome({
  decision,
  listed,
}: {
  readonly decision: Decision;
  readonly listed: ReadonlyArray<Decision>;
}) {
  const other = listed.find(({ id }) => id === (decision.replacedBy ?? decision.replaces));
  const moved = other !== undefined && isScopeChange(decision, other) ? other : undefined;
  return (
    <>
      {moved === undefined ? null : decision.replacedBy === moved.id ? (
        <span className="shrink-0">
          · moved to {reachLabel(moved)} as {moved.id}
        </span>
      ) : (
        <span className="shrink-0">
          · moved from {reachLabel(moved)}, replaces {moved.id}
        </span>
      )}
      <HistoryState decision={decision} moved={moved !== undefined} />
    </>
  );
}

/** How a decision left force, or what it replaces; a move already names its pair. */
function HistoryState({
  decision,
  moved,
}: {
  readonly decision: Decision;
  readonly moved: boolean;
}) {
  switch (decision.state) {
    case "withdrawn":
      return (
        <span className="shrink-0">
          · withdrawn <DecisionTime iso={decision.updatedAt} verb="Withdrawn" />
        </span>
      );
    case "replaced":
      return moved || decision.replacedBy === undefined ? null : (
        <span className="shrink-0">· replaced by {decision.replacedBy}</span>
      );
    case "expired":
      return decision.expiry.kind === "date" ? (
        <span className="shrink-0">
          · expired <DecisionTime iso={decision.expiry.at} verb="Expired" />
        </span>
      ) : null;
    default:
      return moved || decision.replaces === undefined ? null : (
        <span className="shrink-0">· replaces {decision.replaces}</span>
      );
  }
}

function NewThread({ overview }: { readonly overview: DecisionOverview }) {
  const project = overview.scopes.find(({ scope }) => scope.kind === "project")?.scope;
  const projectName =
    project?.kind === "project" ? withoutInvisibleCharacters(project.label) : "this project";
  const preview = overview.newThread;
  const size = newThreadSize(preview);
  const leftOut = newThreadLeftOut(overview);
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
            What a new thread started now receives
          </h3>
          <pre className="rounded-md border bg-muted/40 p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
            {preview.text}
          </pre>
        </section>
      )}
      {leftOut.length === 0 ? null : (
        <section aria-label="Left out" className="flex flex-col gap-1">
          <h3 className="font-medium text-muted-foreground">Left out</h3>
          <ul className="flex flex-col gap-0.5">
            {leftOut.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
