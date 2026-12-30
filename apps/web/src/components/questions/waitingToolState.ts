import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import { threadRuntimeIsActive } from "@weave/client-runtime/state/shell";
import {
  threadRequest,
  threadWaitingAttention,
  waitingListShell,
} from "@weave/client-runtime/waiting-attention";
import type { ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { create } from "zustand";

import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  openerThreadScope,
  provideOpeningScope,
  setPanelThreadScope,
  type PanelThreadScope,
} from "../../panelThreadScope";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { environmentThreadShells } from "../../state/threads";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import { composerHoldsQuestionResponse } from "./questionComposer";
import {
  filterWaitingLists,
  hasWaitingItems,
  sameWaitingLists,
  splitSnoozedThreads,
  WAITING_TABS,
  waitingTabCount,
  waitingToolLists,
  type WaitingRowTab,
  type WaitingTab,
  type WaitingToolLists,
} from "./waitingTool.logic";

/**
 * Every row of the Waiting tool, from the quiet shells the thread list already streams, so a
 * running agent's ticks never recompute it and no thread is fetched for it. It keeps its last
 * value while no row changed, so typing in a card, which changes no shell, re-renders nothing that
 * reads it.
 */
export const waitingToolListsAtom = Atom.make((get) => {
  const enabled = get(waitingCardsEnvironmentIdsAtom);
  const underParent = get(environmentThreadShells.delegatedUnderParentAtom);
  const next = waitingToolLists(
    get(environmentThreadShells.quietThreadShellsAtom)
      .map((shell) => waitingListShell(shell, underParent))
      .filter((shell) => hasWaitingItems(shell) || threadRequest(shell) !== null)
      .map((shell) => ({
        environmentId: shell.environmentId,
        id: shell.id,
        projectId: shell.projectId,
        title: shell.title,
        updatedAt: shell.updatedAt,
        archivedAt: shell.archivedAt,
        running: threadRuntimeIsActive(shell.runtime) || shell.hasQueuedRun === true,
        waiting: shell.waiting,
        waitingAnswers: shell.waitingAnswers,
        waitingFlags: shell.waitingFlags,
        request:
          threadWaitingAttention(shell, false).request === null ? null : threadRequest(shell),
        snoozedUntil: shell.snoozedUntil,
      })),
    enabled,
  );
  const previous = get.self<typeof next>();
  return previous._tag === "Some" && sameWaitingLists(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("web-waiting-tool-rows"));

/**
 * `lists` split at the moment by whether their thread is snoozed. The clock moves only when a
 * listed snooze ends, so a woken thread's rows return on time without a ticking clock.
 */
export function useSnoozedThreadsSplit(lists: WaitingToolLists) {
  const clockMs = useSnoozeWakeClock([
    ...lists.requests,
    ...lists.questions,
    ...lists.deferred,
    ...lists.answers,
    ...lists.tasks,
    ...lists.flags,
    ...lists.settledFlags,
  ]);
  return splitSnoozedThreads(lists, new Date(clockMs).toISOString());
}

interface WaitingToolState {
  readonly tab: WaitingTab;
  /** The row open under itself, by row key; one at a time. */
  readonly openKey: string | null;
  /** The question a caller named, which can be a choice in a design group's row or no longer wait. */
  readonly openChoice: {
    readonly rowKey: string;
    readonly questionId: string;
    readonly thread: ScopedThreadRef;
  } | null;
  /** A thread whose first question opens once the list has it, from an indicator elsewhere. */
  readonly focusThreadKey: string | null;
  /** The row, or the thread's open row, whose card takes the keyboard once its content is there. */
  readonly focusCardKey: string | null;
  /** The thread whose message box takes the keyboard once it is on screen, to send an answer. */
  readonly focusComposerKey: string | null;
  /** Every-thread lists include snoozed threads' rows; off, they wait until the thread wakes. */
  readonly showSnoozed: boolean;
  /** Lists the approvals already answered in place of what waits, until a tab is chosen. */
  readonly answeredApprovals: boolean;
}

/** Shared by every host of the tool, so the panel and a tile show the same tab and open row. */
export const useWaitingToolStore = create<WaitingToolState>(() => ({
  tab: "questions",
  openKey: null,
  openChoice: null,
  focusThreadKey: null,
  focusCardKey: null,
  focusComposerKey: null,
  showSnoozed: false,
  answeredApprovals: false,
}));

// The tool registers the thread of its open row while mounted, since only it knows its rows.
let openRowThread: (() => ScopedThreadRef | null) | null = null;

export function registerWaitingToolOpenRow(read: () => ScopedThreadRef | null): () => void {
  openRowThread = read;
  return () => {
    if (openRowThread === read) openRowThread = null;
  };
}

/**
 * Whether a click lands in a composer while an answer waits there to be sent: the open row's, or
 * with none open any of that composer's own thread.
 */
export function isSendingWaitingAnswer(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || openRowThread === null) return false;
  const composer = target.closest<HTMLElement>('[data-chat-composer-stack="true"]');
  if (composer === null) return false;
  const thread = openRowThread() ?? parseScopedThreadKey(composer.dataset.chatComposerThread ?? "");
  return thread !== null && composerHoldsQuestionResponse(thread);
}

/**
 * Lands the Waiting tool on `thread`'s first question, as an indicator for that thread asks, or on
 * `row` when the caller names one, or on `tab` with no row open. The tool lists that thread: as
 * `current` when it will be attached to it, else as a picked thread. A named question opens itself
 * or nothing: the tool says so when it no longer waits.
 */
export function focusWaitingThread(
  thread: ScopedThreadRef,
  attachedTo: ScopedThreadRef | null,
  target:
    | { readonly tab: WaitingRowTab; readonly key: string; readonly questionId?: string }
    | { readonly tab: WaitingRowTab; readonly key?: undefined } = { tab: "questions" },
) {
  setPanelThreadScope("questions", openerThreadScope(thread, attachedTo));
  const row = target.key === undefined ? null : target;
  useWaitingToolStore.setState({
    tab: target.tab,
    answeredApprovals: false,
    openKey: row?.key ?? null,
    openChoice:
      row?.questionId === undefined
        ? null
        : { rowKey: row.key, questionId: row.questionId, thread },
    // Only Questions opens a thread's first row by itself; another tab would hold it open unseen.
    focusThreadKey:
      target.tab === "questions" && row?.questionId === undefined ? scopedThreadKey(thread) : null,
  });
}

/** Gives the card that opens for `thread` the keyboard, until the user presses or clicks elsewhere. */
export function focusOpenQuestionCard(thread: ScopedThreadRef) {
  useWaitingToolStore.setState({ focusCardKey: scopedThreadKey(thread) });
}

/** Whether anything waits on the user in `lists`, whichever tab shows it. */
const somethingWaits = (lists: WaitingToolLists) =>
  WAITING_TABS.some((tab) => waitingTabCount(lists, tab) > 0);

// A thread with nothing waiting would open an empty list beside a badge that counts the others.
provideOpeningScope("questions", (attached) => {
  if (attached === null) return CURRENT_THREAD_SCOPE;
  const lists = appAtomRegistry.get(waitingToolListsAtom);
  if (somethingWaits(filterWaitingLists(lists, scopedThreadKey(attached))))
    return CURRENT_THREAD_SCOPE;
  const { awake } = splitSnoozedThreads(lists, new Date().toISOString());
  return somethingWaits(awake) ? ALL_THREADS_SCOPE : CURRENT_THREAD_SCOPE;
});

/** Changes which threads the tool lists, from its filter, and closes the open row with it. */
export function chooseWaitingScope(scope: PanelThreadScope) {
  setPanelThreadScope("questions", scope);
  useWaitingToolStore.setState({ openKey: null, openChoice: null, focusThreadKey: null });
}
