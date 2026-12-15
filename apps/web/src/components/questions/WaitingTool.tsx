import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadQuestionHasDraft,
  threadQuestionReplaced,
  withQuestionsRefreshRequest,
} from "@weave/client-runtime/state/thread-questions";
import {
  threadDesignGroup,
  type ScopedThreadRef,
  type ThreadQuestion,
  type ThreadQuestionSentNote,
  userTurnAgeLabel,
} from "@weave/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon, ListFilterIcon, ScaleIcon } from "lucide-react";
import { memo, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  scopedThreadRef,
  usePanelThreadScopes,
} from "../../panelThreadScope";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isEditableFocused } from "~/lib/editableFocus";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { useProjects, useThreadShell } from "../../state/entities";
import {
  threadQuestionDraft,
  threadQuestionUpdate,
  useSaveQuestionDraft,
  useThreadQuestionsWorkspace,
  waitingCardsKnownOffAtom,
} from "../../state/threadQuestions";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUserTurnAges } from "../../state/userTurnAges";
import { turnAgeOf } from "../../state/userTurnAges.logic";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { TrackedAnswerBody } from "../answers/ThreadAnswerCard";
import { useUpdateTrackedAsk } from "../answers/trackedAnswers-web-state";
import { focusDecision } from "../decisions/decisionReveal";
import { DecisionsView } from "../decisions/DecisionsView";
import { CheckedLabel } from "../ToolFilterMenuTrigger";
import { SideToolEmpty, SideToolStrip, SideToolTabs } from "../SideToolFrame";
import { ThreadTaskCard } from "../tasks/ThreadTaskCard";
import { ThreadTitle } from "../ThreadTitle";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useWaitingMachines } from "../waiting/threadList/waitingOnYou";
import { TurnAgeLabel } from "../waiting/TurnAgeLabel";
import { WaitingAnswerIcon, WAITING_KIND_ICON } from "../waiting/waitingKindIcon";
import { decisionCountLabel, proposalCountLabel } from "../waiting/waitingStrip.logic";
import { keepWaitingOpenOn } from "./openThreadQuestions";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "./questionComposer";
import { questionDraftWriter } from "./questionDraftWriter";
import { QuestionSnoozeLabel } from "./QuestionSnoozeLabel";
import { revealAnswerInChat, revealQuestionInChat, revealTaskInChat } from "./questionReveal";
import { CardAge } from "./ThreadCardShell";
import { DesignGroupCard } from "./DesignGroupCard";
import { ThreadQuestionCard } from "./ThreadQuestionCard";
import { QUESTION_PANEL_KEY_SHORTCUTS, questionPanelKeyAction } from "./questionKeys.logic";
import {
  chooseWaitingScope,
  useSnoozedThreadsSplit,
  useWaitingToolStore,
  waitingToolListsAtom,
} from "./waitingToolState";
import {
  filterWaitingLists,
  WAITING_TABS,
  waitingTabCount,
  waitingFilterThreads,
  type WaitingDecisionThread,
  type WaitingRowTab,
  type WaitingTab,
  type WaitingToolRow,
} from "./waitingTool.logic";

const TAB_LABELS: Record<WaitingTab, string> = {
  questions: "Questions",
  answers: "Answers",
  tasks: "Tasks",
  decisions: "Decisions",
};

const EMPTY: Record<WaitingTab, { title: string; hint: string }> = {
  questions: {
    title: "No questions are waiting on you",
    hint: "Questions agents ask in any thread appear here.",
  },
  answers: {
    title: "No answers to read",
    hint: "When an agent answers a message you tracked, its answer appears here.",
  },
  tasks: {
    title: "No tasks are waiting on you",
    hint: "Work an agent asks only you to do appears here.",
  },
  decisions: {
    title: "No decisions are waiting on you",
    hint: "Decisions and standing instructions agents propose in any thread appear here.",
  },
};

// Menu values that cannot collide with a thread key, which always holds a colon.
const THIS_VALUE = "this";
const ALL_VALUE = "all";

function selectWaitingTab(tab: WaitingTab) {
  useWaitingToolStore.setState({ tab, openKey: null, openChoice: null, focusThreadKey: null });
}

const setShowSnoozed = (showSnoozed: boolean) =>
  useWaitingToolStore.setState({ showSnoozed, openKey: null, openChoice: null });

const toggleRow = (key: string) =>
  useWaitingToolStore.setState((state) => ({
    openKey: state.openKey === key ? null : key,
    openChoice: null,
    focusThreadKey: null,
  }));

/** Hands an open question's 1–9 and N keys to its card, which holds the full question. */
type DetailKeys = (key: string) => boolean;

/**
 * What waits on you: questions, tracked answers, tasks and decisions, opening on `threadRef` or
 * every thread. A question's answer goes into its thread's composer. Decisions acts only on the
 * one thread the filter names, so a change never lands on the wrong thread; once every
 * environment's settings say waiting cards are off, it is the only tab.
 */
export function WaitingTool({
  threadRef,
  active,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef | null;
  /** Its tab is the one shown, so the tool takes keyboard focus. */
  readonly active: boolean;
  readonly onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const detailKeysRef = useRef<DetailKeys | null>(null);
  const detailKeys = useStableCallback((keys: DetailKeys | null) => {
    detailKeysRef.current = keys;
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves keyboard focus into the tool as its tab is shown, so its keys never reach a hidden composer
  useEffect(() => {
    const root = rootRef.current;
    if (active && root && !root.contains(document.activeElement))
      root.focus({ preventScroll: true });
  }, [active]);
  // Until every environment's settings load, waiting cards may be on, so every tab stays.
  const questionsOff = useAtomValue(waitingCardsKnownOffAtom);
  const lists = useAtomValue(waitingToolListsAtom);
  const { awake, snoozed } = useSnoozedThreadsSplit(lists);
  const showSnoozed = useWaitingToolStore((state) => state.showSnoozed);
  const storedTab = useWaitingToolStore((state) => state.tab);
  const shownTabs: ReadonlyArray<WaitingTab> = questionsOff ? ["decisions"] : WAITING_TABS;
  const tab = shownTabs.includes(storedTab) ? storedTab : "decisions";
  const revealDecisions = useToolSidebarStore(
    (state) => state.revealSection === "questions:decisions",
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a side area restored from a build with a Decisions view asks for this tab once, then releases the request
  useEffect(() => {
    if (!revealDecisions) return;
    selectWaitingTab("decisions");
    useToolSidebarStore.getState().consumeRevealSection("questions:decisions");
  }, [revealDecisions]);
  const scope = usePanelThreadScopes((state) => state.questions);
  const currentKey = threadRef === null ? null : scopedThreadKey(threadRef);
  const scopedRef = scopedThreadRef(scope, threadRef);
  const threadKey = scopedRef === null ? null : scopedThreadKey(scopedRef);
  const showsThisThread = threadKey !== null && threadKey === currentKey;
  const storedOpenKey = useWaitingToolStore((state) => state.openKey);
  const focusThreadKey = useWaitingToolStore((state) => state.focusThreadKey);
  // Every-thread lists leave snoozed threads out unless asked; one named thread shows all it holds.
  const everyThread = showSnoozed ? lists : awake;
  const shown = threadKey === null ? everyThread : filterWaitingLists(lists, threadKey);
  const hiddenSnoozed = threadKey === null && !showSnoozed ? waitingTabCount(snoozed, tab) : 0;
  const rows = tab === "decisions" ? [] : shown[tab];
  // A row the list no longer shows, after a thread switch say, is not open.
  const listed = tab === "questions" ? [...rows, ...shown.deferred] : rows;
  const openKey =
    storedOpenKey !== null && listed.some((row) => row.key === storedOpenKey)
      ? storedOpenKey
      : tab !== "questions" || focusThreadKey === null
        ? null
        : (shown.questions.find((row) => row.threadKey === focusThreadKey)?.key ?? null);
  const threads = waitingFilterThreads(everyThread);
  const onScreenKey = useRouteThreadKey();
  const footerThread = scopedRef ?? threadRef;
  const scopedTitle = useThreadShell(scopedRef)?.title ?? null;
  const places = usePlaces();
  const [deferredOpen, setDeferredOpen] = useState(false);
  const turnAges = useUserTurnAges(
    [...shown.questions, ...shown.deferred, ...shown.answers, ...shown.tasks].map((row) => ({
      thread: row.thread,
      at: row.since,
    })),
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Decisions' own editors take every key, Escape included.
    if (tab === "decisions" && isEditableFocused(event.target)) return;
    if (event.key !== "Escape" && isEditableFocused(event.target)) return;
    const lower = event.key.toLowerCase();
    if (event.key === "Escape") {
      event.preventDefault();
      if (openKey !== null)
        useWaitingToolStore.setState({ openKey: null, openChoice: null, focusThreadKey: null });
      else onClose();
      return;
    }
    if (lower === "j" || lower === "k") {
      const order = tab === "questions" && deferredOpen ? [...rows, ...shown.deferred] : rows;
      const index = order.findIndex((row) => row.key === openKey);
      const next = order[index === -1 ? 0 : index + (lower === "j" ? 1 : -1)];
      if (next === undefined) return;
      event.preventDefault();
      useWaitingToolStore.setState({ openKey: next.key, openChoice: null, focusThreadKey: null });
      rootRef.current
        ?.querySelector(`[data-waiting-row="${CSS.escape(next.key)}"]`)
        ?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (detailKeysRef.current?.(event.key)) event.preventDefault();
  };

  const tabs = shownTabs.map((value) => ({
    value,
    label: TAB_LABELS[value],
    count: waitingTabCount(shown, value),
  }));
  const chosenTitle = showsThisThread ? "This thread" : (scopedTitle ?? "Chosen thread");
  // A chosen thread that is not on screen: the footer's actions land in its composer, so they open it.
  const footerKey = footerThread === null ? null : scopedThreadKey(footerThread);
  const elsewhereTitle =
    footerKey === null || footerKey === onScreenKey
      ? null
      : (waitingFilterThreads(lists).find((entry) => entry.key === footerKey)?.title ??
        "its thread");

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 min-w-0 flex-col outline-none"
      tabIndex={-1}
      aria-label="Collaboration"
      aria-keyshortcuts={QUESTION_PANEL_KEY_SHORTCUTS}
      onKeyDown={onKeyDown}
    >
      <Tabs.Root
        value={tab}
        onValueChange={selectWaitingTab}
        className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <SideToolStrip
          name="Collaboration"
          views={
            <SideToolTabs
              label="Collaboration tabs"
              tabs={tabs}
              value={tab}
              onChange={(value) => selectWaitingTab(value as WaitingTab)}
            />
          }
          search={null}
          filter={
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant={threadKey === null ? "ghost" : "secondary"}
                    size="xs"
                    aria-label={`Show threads: ${threadKey === null ? "All threads" : chosenTitle}`}
                    className="ml-auto min-w-0 max-w-48 shrink"
                  />
                }
              >
                {/* Narrow hosts keep only the icon, so the tab selector keeps its room. */}
                <ListFilterIcon className="@min-[400px]/side-tool:hidden" />
                <ThreadTitle
                  thread={scopedRef}
                  className="hidden @min-[400px]/side-tool:inline-flex"
                >
                  {threadKey === null ? "All threads" : chosenTitle}
                </ThreadTitle>
                <ChevronDownIcon className="hidden @min-[400px]/side-tool:block" />
              </MenuTrigger>
              <MenuPopup align="end" className="max-w-80">
                <MenuRadioGroup
                  value={threadKey === null ? ALL_VALUE : showsThisThread ? THIS_VALUE : threadKey}
                  onValueChange={(value) => {
                    const picked = threads.find((entry) => entry.key === value);
                    chooseWaitingScope(
                      value === ALL_VALUE
                        ? ALL_THREADS_SCOPE
                        : value === THIS_VALUE || picked === undefined
                          ? CURRENT_THREAD_SCOPE
                          : { kind: "thread", thread: picked.ref },
                    );
                  }}
                >
                  {currentKey === null ? null : (
                    <MenuRadioItem value={THIS_VALUE} closeOnClick>
                      <CheckedLabel>
                        <ThreadTitle thread={threadRef}>This thread</ThreadTitle>
                      </CheckedLabel>
                    </MenuRadioItem>
                  )}
                  <MenuRadioItem value={ALL_VALUE} closeOnClick>
                    <CheckedLabel>All threads</CheckedLabel>
                  </MenuRadioItem>
                  {threads
                    .filter((entry) => entry.key !== currentKey)
                    .map((entry) => (
                      <MenuRadioItem key={entry.key} value={entry.key} closeOnClick>
                        <CheckedLabel>
                          <ThreadTitle thread={entry.ref}>{entry.title}</ThreadTitle>
                        </CheckedLabel>
                      </MenuRadioItem>
                    ))}
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuCheckboxItem checked={showSnoozed} onCheckedChange={setShowSnoozed}>
                  Show snoozed threads
                </MenuCheckboxItem>
              </MenuPopup>
            </Menu>
          }
          actions={
            tab === "questions" && footerThread !== null ? (
              <RefreshQuestionsButton threadRef={footerThread} elsewhereTitle={elsewhereTitle} />
            ) : null
          }
          overflowActions={
            tab === "questions" && footerThread !== null ? (
              <RefreshQuestionsButton
                threadRef={footerThread}
                elsewhereTitle={elsewhereTitle}
                asMenuItem
              />
            ) : null
          }
        />
        <Tabs.Panel value={tab} className="min-h-0 flex-1 overflow-y-auto">
          {tab === "decisions" ? (
            scopedRef !== null ? (
              <DecisionsView key={threadKey} threadRef={scopedRef} />
            ) : (
              <DecisionThreads
                rows={shown.decisions}
                currentKey={currentKey}
                places={places}
                questionsOff={questionsOff}
                hiddenSnoozed={hiddenSnoozed}
              />
            )
          ) : rows.length === 0 ? (
            <SideToolEmpty>
              <span className="block font-medium text-foreground">{EMPTY[tab].title}</span>
              {hiddenSnoozed > 0 ? (
                <ShowSnoozedButton count={hiddenSnoozed} />
              ) : threadKey === null ? (
                EMPTY[tab].hint
              ) : (
                <Button
                  size="xs"
                  variant="link"
                  onClick={() => chooseWaitingScope(ALL_THREADS_SCOPE)}
                >
                  Show all threads
                </Button>
              )}
            </SideToolEmpty>
          ) : (
            <WaitingRows
              rows={rows}
              openKey={openKey}
              places={places}
              turnAges={turnAges}
              detailKeys={detailKeys}
            />
          )}
          {tab === "questions" && shown.deferred.length > 0 ? (
            <DeferredRows
              expanded={deferredOpen}
              onExpandedChange={setDeferredOpen}
              rows={shown.deferred}
              openKey={openKey}
              places={places}
              turnAges={turnAges}
              detailKeys={detailKeys}
            />
          ) : null}
        </Tabs.Panel>
        {tab === "questions" && footerThread !== null ? (
          <AnswerFooter
            threadRef={footerThread}
            elsewhereTitle={elsewhereTitle}
            threadTitle={
              threadKey === null || showsThisThread ? "the thread on screen" : chosenTitle
            }
          />
        ) : null}
      </Tabs.Root>
    </div>
  );
}

/**
 * Every thread with decisions or record proposals awaiting you, from the counts its summary
 * streams. Choosing one names it in the filter, which shows its decisions to act on.
 */
function DecisionThreads({
  rows,
  currentKey,
  places,
  questionsOff,
  hiddenSnoozed,
}: {
  readonly rows: ReadonlyArray<WaitingDecisionThread>;
  readonly currentKey: string | null;
  readonly places: (row: Pick<WaitingToolRow, "thread" | "projectId">) => string;
  /** No environment has waiting cards on, so this tab is all Waiting shows. */
  readonly questionsOff: boolean;
  /** Decisions and proposals of snoozed threads left out of `rows`. */
  readonly hiddenSnoozed: number;
}) {
  return (
    <>
      {rows.length === 0 ? (
        <SideToolEmpty>
          <span className="block font-medium text-foreground">{EMPTY.decisions.title}</span>
          {hiddenSnoozed > 0 ? <ShowSnoozedButton count={hiddenSnoozed} /> : EMPTY.decisions.hint}
          {currentKey === null ? null : (
            <Button
              size="xs"
              variant="link"
              className="block"
              onClick={() => chooseWaitingScope(CURRENT_THREAD_SCOPE)}
            >
              Show this thread’s decisions
            </Button>
          )}
        </SideToolEmpty>
      ) : (
        <ul className="divide-y divide-border border-b border-border">
          {rows.map((row) => {
            const counts = [
              row.decisions > 0 ? decisionCountLabel(row.decisions) : null,
              row.proposals > 0 ? proposalCountLabel(row.proposals) : null,
            ].filter((part) => part !== null);
            const place = places(row);
            return (
              <li key={row.threadKey}>
                <button
                  type="button"
                  aria-label={`${row.threadTitle}: ${counts.join(", ")}`}
                  onClick={() => {
                    focusDecision(row.thread, null);
                    chooseWaitingScope(
                      row.threadKey === currentKey
                        ? CURRENT_THREAD_SCOPE
                        : { kind: "thread", thread: row.thread },
                    );
                  }}
                  className="flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="flex w-full min-w-0 items-baseline gap-1.5">
                    <ScaleIcon
                      aria-hidden
                      className="size-3.5 shrink-0 self-center text-muted-foreground"
                    />
                    <ThreadTitle thread={row.thread} className="min-w-0 flex-1 self-center">
                      {row.threadTitle}
                    </ThreadTitle>
                  </span>
                  <span className="min-w-0 truncate ps-5 text-xs text-muted-foreground">
                    {[...counts, place].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {questionsOff ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          Turn on agent questions for an environment in Settings to see questions, answers and tasks
          here too.
        </p>
      ) : null}
    </>
  );
}

/** Brings back the rows of snoozed threads an every-thread list left out. */
function ShowSnoozedButton({ count }: { readonly count: number }) {
  return (
    <Button size="xs" variant="link" className="block" onClick={() => setShowSnoozed(true)}>
      Show {count} in snoozed threads
    </Button>
  );
}

/** Each row's project, and its machine while more than one is connected, by thread key. */
function usePlaces() {
  const projects = useProjects();
  const machines = useWaitingMachines();
  return (row: Pick<WaitingToolRow, "thread" | "projectId">) => {
    const project = projects.find(
      (entry) => entry.environmentId === row.thread.environmentId && entry.id === row.projectId,
    );
    const machine = machines?.get(row.thread.environmentId);
    return [project?.title, machine].filter(Boolean).join(" · ");
  };
}

function WaitingRows({
  rows,
  openKey,
  places,
  turnAges,
  detailKeys,
  setAside = false,
}: {
  readonly rows: ReadonlyArray<WaitingToolRow>;
  readonly openKey: string | null;
  readonly places: (row: WaitingToolRow) => string;
  /** From `useUserTurnAges`, for each row's `since`. */
  readonly turnAges: ReadonlyMap<string, number>;
  readonly detailKeys: (keys: DetailKeys | null) => void;
  /** The rows are set-aside questions, which say how each comes back. */
  readonly setAside?: boolean;
}) {
  return (
    <ul className="divide-y divide-border border-b border-border">
      {rows.map((row) => (
        <li key={row.key}>
          <WaitingRowLine
            row={row}
            open={row.key === openKey}
            place={places(row)}
            turns={turnAgeOf(turnAges, row.thread, row.since)}
            setAside={setAside}
          />
          {row.key === openKey ? <WaitingRowDetail row={row} detailKeys={detailKeys} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Questions you set aside, folded under the list so they can be reopened. */
function DeferredRows({
  expanded,
  onExpandedChange,
  ...props
}: Parameters<typeof WaitingRows>[0] & {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}) {
  return (
    <section aria-label="Set aside" className="border-b border-border">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => onExpandedChange(!expanded)}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {expanded ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        Set aside <span className="tabular-nums">{props.rows.length}</span>
      </button>
      {expanded ? <WaitingRows {...props} setAside /> : null}
    </section>
  );
}

const TAB_ICON: Record<WaitingRowTab, typeof WaitingAnswerIcon> = {
  questions: WAITING_KIND_ICON.question,
  answers: WaitingAnswerIcon,
  tasks: WAITING_KIND_ICON.task,
};

/** One row's line. Its props are plain values, so a change in another row never re-renders it. */
const WaitingRowLine = memo(function WaitingRowLine({
  row,
  open,
  place,
  turns,
  setAside,
}: {
  readonly row: WaitingToolRow;
  readonly open: boolean;
  readonly place: string;
  /** How many of the user's turns ago `since` was, or null while unknown. */
  readonly turns: number | null;
  readonly setAside: boolean;
}) {
  const Icon = TAB_ICON[row.tab];
  const turnLabel = userTurnAgeLabel(turns);
  return (
    <button
      type="button"
      data-waiting-row={row.key}
      aria-expanded={open}
      aria-label={`${row.ref}${row.groupChoices ? ` (${row.groupChoices})` : ""} ${row.title}, in ${row.threadTitle}${turnLabel === null ? "" : `, ${turnLabel.toLowerCase()}`}${row.blocksThread ? ", blocks its thread" : ""}`}
      onClick={() => toggleRow(row.key)}
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        open && "bg-accent/40",
      )}
    >
      <span className="flex w-full min-w-0 items-baseline gap-1.5">
        <Icon aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground" />
        <span className="shrink-0 font-semibold tabular-nums text-info-foreground">{row.ref}</span>
        {row.groupChoices ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {row.groupChoices}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{row.title}</span>
        {row.since ? (
          <CardAge
            since={row.since}
            verb={row.tab === "answers" ? "Answered" : "Asked"}
            compact
            turns={turns}
          />
        ) : null}
        <TurnAgeLabel
          turns={turns}
          separated={row.since !== null}
          className="hidden @min-[400px]/side-tool:inline"
        />
        {row.blocksThread ? (
          <Badge variant="warning" size="sm" className="shrink-0">
            Blocks thread
          </Badge>
        ) : null}
      </span>
      <span className="flex w-full min-w-0 items-baseline gap-1.5 ps-5 text-xs text-muted-foreground">
        <ThreadTitle thread={row.thread} className="self-center">
          {row.threadTitle}
        </ThreadTitle>
        {place ? <span className="min-w-0 truncate">· {place}</span> : null}
        {setAside ? (
          <span className="shrink-0 truncate">
            · <QuestionSnoozeLabel wake={row.snooze} />
          </span>
        ) : null}
        <TurnAgeLabel
          turns={turns}
          className="ml-auto text-2xs leading-4 @min-[400px]/side-tool:hidden"
        />
      </span>
    </button>
  );
});

/** Opens a thread, keeping Waiting open beside it on the same tab and row. */
function useGoToThread() {
  const navigate = useNavigate();
  return (ref: ScopedThreadRef) => {
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    keepWaitingOpenOn(ref);
  };
}

/** Opens the row's thread on its card in the chat, keeping Waiting open beside it. */
function useOpenInThread() {
  const goTo = useGoToThread();
  return (row: WaitingToolRow, reveal: () => void) => {
    goTo(row.thread);
    reveal();
  };
}

function WaitingRowDetail({
  row,
  detailKeys,
}: {
  readonly row: WaitingToolRow;
  readonly detailKeys: (keys: DetailKeys | null) => void;
}) {
  const { workspace, sentNotes, error } = useThreadQuestionsWorkspace(row.thread, true);
  const openChoice = useWaitingToolStore((state) =>
    state.openChoice?.rowKey === row.key ? state.openChoice : null,
  );
  const onScreen = useRouteThreadKey() === row.threadKey;
  const openInThread = useOpenInThread();
  const key = scopedThreadKey(row.thread);
  const frame = (children: ReactNode) => (
    <div className="bg-accent/20 px-3 pt-1 pb-3" data-waiting-detail={row.key}>
      {children}
    </div>
  );
  if (workspace == null)
    return frame(
      <p role="status" className="text-xs text-muted-foreground">
        {error ?? "Loading…"}
      </p>,
    );
  const openButton = (reveal: () => void) => (
    <Button size="xs" variant="contrast-outline" onClick={() => openInThread(row, reveal)}>
      Open in thread
    </Button>
  );
  switch (row.tab) {
    case "questions": {
      const queued = (title: string, announced = false) => {
        // The composer that holds it is that thread's, so show it there.
        if (!onScreen) {
          openInThread(row, () => {});
          if (!announced)
            toastManager.add({
              type: "success",
              title: `${title} in ${row.threadTitle}'s composer`,
              description: "It goes with your next message there.",
            });
        }
      };
      const design = row.group === undefined ? undefined : threadDesignGroup(workspace, row.group);
      if (design !== undefined && design.questions.length > 0)
        return frame(
          <DesignGroupCard
            key={row.key}
            threadRef={row.thread}
            workspace={workspace}
            group={design.group}
            questions={design.questions}
            focusRequest={openChoice}
            sentNotes={sentNotes}
            elsewhereTitle={onScreen ? null : row.threadTitle}
            onQueued={(announced) => queued(`${design.group.id}'s answers are`, announced)}
            actions={openButton(() => revealQuestionInChat(key, row.itemKey))}
          />,
        );
      const question = workspace.questions.find((entry) => entry.id === row.itemKey);
      if (question === undefined)
        return frame(<p className="text-xs text-muted-foreground">This question has closed.</p>);
      return frame(
        <QuestionDetail
          row={row}
          question={question}
          allQuestions={workspace.questions}
          sentNotes={sentNotes.filter((entry) => entry.questionId === question.id)}
          detailKeys={detailKeys}
          onQueued={() => queued(`${question.id}'s answer is`)}
          actions={openButton(() => revealQuestionInChat(key, question.id))}
        />,
      );
    }
    case "tasks": {
      const task = workspace.items.find((entry) => entry.id === row.itemKey);
      if (task === undefined || task.ref === undefined)
        return frame(<p className="text-xs text-muted-foreground">This task has closed.</p>);
      const ref = task.ref;
      return frame(
        <div className="space-y-2">
          <WaitedFor since={task.createdAt} verb="Asked" />
          <ThreadTaskCard
            threadRef={row.thread}
            task={{ ...task, ref }}
            revision={workspace.revision}
          />
          <div className="flex justify-end">
            {openButton(() => revealTaskInChat(key, ref, () => {}))}
          </div>
        </div>,
      );
    }
    case "answers": {
      const ask = (workspace.asks ?? []).find((entry) => entry.id === row.itemKey);
      const answer = ask?.answers.at(-1);
      if (ask === undefined || answer === undefined)
        return frame(<p className="text-xs text-muted-foreground">This answer has closed.</p>);
      return frame(
        <AnswerDetail
          row={row}
          answeredAt={answer.answeredAt}
          body={<TrackedAnswerBody answer={answer} threadRef={row.thread} />}
          openButton={openButton(() => revealAnswerInChat(key, ask.id, answer.n))}
        />,
      );
    }
  }
}

function WaitedFor({ since, verb }: { readonly since: string; readonly verb: string }) {
  const label = formatRelativeTimeLabel(since);
  if (!label) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<time dateTime={since} className="block text-xs text-muted-foreground" />}
      >
        {verb} {label}
      </TooltipTrigger>
      <TooltipPopup>{new Date(since).toLocaleString()}</TooltipPopup>
    </Tooltip>
  );
}

function QuestionDetail({
  row,
  question,
  allQuestions,
  sentNotes,
  detailKeys,
  onQueued,
  actions,
}: {
  readonly row: WaitingToolRow;
  readonly question: ThreadQuestion;
  readonly allQuestions: ReadonlyArray<ThreadQuestion>;
  readonly sentNotes: ReadonlyArray<ThreadQuestionSentNote>;
  readonly detailKeys: (keys: DetailKeys | null) => void;
  readonly onQueued: () => void;
  readonly actions: ReactNode;
}) {
  const saveDraft = useSaveQuestionDraft(row.thread);
  const writer = questionDraftWriter(scopedThreadKey(row.thread));
  const update = useAtomCommand(threadQuestionUpdate);
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(row.thread.environmentId));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- registers this card's 1–9 and N keys with the tool's key handler while it is open
  useEffect(() => {
    detailKeys((key) => {
      // The card's buttons are disabled here, so its keys do nothing either.
      if (!canAct) return false;
      const action = questionPanelKeyAction({ key, order: [question], selectedId: question.id });
      if (action?.type === "choose") {
        void writer.edit(
          question.id,
          {
            chosenOptionIds: question.answer?.chosenOptionIds ?? [],
            notes: question.answer?.notes ?? "",
          },
          { chosenOptionIds: action.chosenOptionIds },
          saveDraft,
        );
        return true;
      }
      if (action?.type === "defer") {
        void update({
          environmentId: row.thread.environmentId,
          input: { threadId: row.thread.threadId, id: question.id, state: "deferred" },
        });
        return true;
      }
      return false;
    });
    return () => detailKeys(null);
  });
  return (
    <ThreadQuestionCard
      question={question}
      threadRef={row.thread}
      replaces={threadQuestionReplaced(allQuestions, question.id)}
      sentNotes={sentNotes}
      onQueued={onQueued}
      actions={actions}
    />
  );
}

function AnswerDetail({
  row,
  answeredAt,
  body,
  openButton,
}: {
  readonly row: WaitingToolRow;
  readonly answeredAt: string;
  readonly body: ReactNode;
  readonly openButton: ReactNode;
}) {
  const { canUpdate, submit } = useUpdateTrackedAsk(row.thread);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2">
      <WaitedFor since={answeredAt} verb="Answered" />
      {body}
      <div className="flex flex-wrap justify-end gap-1.5">
        {openButton}
        <Button
          size="xs"
          disabled={!canUpdate || busy}
          onClick={async () => {
            setBusy(true);
            await submit({ threadId: row.thread.threadId, id: row.itemKey, action: "close" });
            setBusy(false);
          }}
        >
          Got it
        </Button>
      </div>
    </div>
  );
}

function RefreshQuestionsButton({
  threadRef,
  elsewhereTitle,
  asMenuItem = false,
}: {
  readonly threadRef: ScopedThreadRef;
  /** The chosen thread's title when it is not on screen, so the request opens it. */
  readonly elsewhereTitle: string | null;
  readonly asMenuItem?: boolean;
}) {
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const goTo = useGoToThread();
  const requestRefresh = () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(
      threadRef,
      withQuestionsRefreshRequest(store.getComposerDraft(threadRef)?.prompt ?? ""),
    );
    if (elsewhereTitle === null) requestWorkspaceFocus({ area: "composer" });
    else goTo(threadRef);
    toastManager.add({
      type: "success",
      title:
        elsewhereTitle === null
          ? "Refresh request in the composer"
          : `Refresh request in ${elsewhereTitle}'s composer`,
      description: "Send it when you are ready.",
    });
  };
  if (asMenuItem)
    return (
      <MenuItem disabled={!canAct} onClick={requestRefresh}>
        Refresh questions
      </MenuItem>
    );
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Button size="xs" variant="ghost" disabled={!canAct} onClick={requestRefresh}>
          Refresh questions
        </Button>
      </TooltipTrigger>
      <TooltipPopup side="bottom" className="max-w-72">
        Ask the thread's agent to withdraw stale questions and replace outdated ones. It goes in
        your composer; nothing is sent until you send it.
      </TooltipPopup>
    </Tooltip>
  );
}

/** Queues every drafted answer of one thread in its composer, as the per-thread panel did. */
function AnswerFooter({
  threadRef,
  elsewhereTitle,
  threadTitle,
}: {
  readonly threadRef: ScopedThreadRef;
  /** The chosen thread's title when it is not on screen, so queued answers open it. */
  readonly elsewhereTitle: string | null;
  readonly threadTitle: string;
}) {
  const goTo = useGoToThread();
  const { workspace } = useThreadQuestionsWorkspace(threadRef, true);
  const [adding, setAdding] = useState(false);
  const canAct = useAtomValue(threadQuestionDraft.permissionAtom(threadRef.environmentId));
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const toAdd = (workspace?.questions ?? []).filter(
    (question) => threadQuestionHasDraft(question) && !inComposer.has(question.id),
  ).length;
  const addDrafted = async () => {
    setAdding(true);
    const added = await addDraftedAnswersToComposer({
      threadRef,
      workspace: workspace ?? null,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
      elsewhereTitle,
    });
    setAdding(false);
    if (added && elsewhereTitle !== null) goTo(threadRef);
  };
  return (
    <footer className="flex shrink-0 items-center gap-3 border-t border-border p-3 pe-9">
      {/* One line that gives way to Answer N, so the button never moves. */}
      <p className="hidden min-w-0 flex-1 items-center gap-1 overflow-hidden text-xs whitespace-nowrap text-muted-foreground @min-[400px]/side-tool:flex">
        <Kbd>J</Kbd>
        <Kbd>K</Kbd> move · <Kbd>1</Kbd>–<Kbd>9</Kbd> choose · <Kbd>N</Kbd> defer
      </p>
      <Tooltip>
        <TooltipTrigger render={<span className="ms-auto inline-flex" />}>
          <Button
            size="sm"
            variant={canAct && toAdd > 0 ? "default" : "contrast-outline"}
            disabled={!canAct || toAdd === 0 || adding}
            onClick={() => void addDrafted()}
          >
            Answer {toAdd}
          </Button>
        </TooltipTrigger>
        <TooltipPopup side="top" className="max-w-72">
          {toAdd === 0
            ? `Choose an option or add a note to a question in ${threadTitle} first.`
            : `Queue every draft in ${threadTitle} to go with your next message there. A pick answers its question; a note alone keeps it open to discuss.`}
        </TooltipPopup>
      </Tooltip>
    </footer>
  );
}

/** The thread on screen, whose composer an answer lands in without leaving it. */
function useRouteThreadKey(): string | null {
  return useRouterState({
    select: (state) => {
      const ref = resolveThreadRouteRef(state.matches.at(-1)?.params ?? {});
      return ref === null ? null : scopedThreadKey(ref);
    },
  });
}
