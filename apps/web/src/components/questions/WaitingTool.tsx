import { ExactTime } from "../ExactTime";
import { Tabs } from "@base-ui/react/tabs";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  questionCorrectionChains,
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
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  FlagIcon,
  ListFilterIcon,
  MessageCircleIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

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
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { useProjects, useThreadShell } from "../../state/entities";
import {
  threadQuestionDraft,
  threadQuestionUpdate,
  useSaveQuestionDraft,
  useThreadQuestionsWorkspace,
  waitingCardsEnvironmentIdsAtom,
  waitingCardsKnownOffAtom,
} from "../../state/threadQuestions";
import { AnswersSection } from "../answers/AnswersSection";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUserTurnAges } from "../../state/userTurnAges";
import { turnAgeOf } from "../../state/userTurnAges.logic";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { TrackedAnswerBody } from "../answers/ThreadAnswerCard";
import { EarlierFlags } from "../flags/EarlierFlags";
import { FlagDetail } from "../flags/FlagDetail";
import { goalFlagIndexAtom } from "../flags/threadFlags-web-state";
import { useUpdateTrackedAsk } from "../answers/trackedAnswers-web-state";
import { CheckedLabel } from "../ToolFilterMenuTrigger";
import { SideToolEmpty, SideToolStrip, SideToolTabs } from "../SideToolFrame";
import { ThreadTaskCard } from "../tasks/ThreadTaskCard";
import { ThreadSymbol, ThreadTitle } from "../ThreadTitle";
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
import { keepWaitingOpenOn } from "./openThreadQuestions";
import { AnsweredApprovals } from "./AnsweredApprovals";
import { addToMessageLabel, openQuestions, useDraftsToAdd } from "./draftsToAdd";
import { questionStatusLabel, QuestionStatusMark } from "./QuestionStatusBadge";
import { useRowAnswer } from "./useRowAnswer";
import { addDraftedAnswersToComposer, noticeQueuedAnswers } from "./questionComposer";
import { questionDraftWriter } from "./questionDraftWriter";
import { QuestionDismissedTimelineRow } from "./QuestionDismissedTimelineRow";
import { onAnswersSent } from "./sentAnswers";
import { UnsentAnswersFooter } from "./UnsentAnswersFooter";
import { QuestionSnoozeLabel } from "./QuestionSnoozeLabel";
import { revealAnswerInChat, revealQuestionInChat, revealTaskInChat } from "./questionReveal";
import { CardAge } from "./ThreadCardShell";
import { DesignGroupCard } from "./DesignGroupCard";
import { QuotableDetail } from "./QuotableDetail";
import { ThreadQuestionCard } from "./ThreadQuestionCard";
import { continuesWord, holdLetterForMessage, WORD_MS } from "./heldLetter";
import {
  placeInOrder,
  questionPanelKeyAction,
  questionPanelKeyShortcuts,
  type PanelPlace,
} from "./questionKeys.logic";
import {
  chooseWaitingScope,
  useSnoozedThreadsSplit,
  useWaitingToolStore,
  waitingToolListsAtom,
  registerWaitingToolOpenRow,
} from "./waitingToolState";
import {
  cappedFlagThreads,
  earlierFlagRows,
  filterWaitingLists,
  otherWaitingThreads,
  WAITING_TABS,
  waitingTabCount,
  waitingFilterThreads,
  type WaitingRowTab,
  type WaitingTab,
  type WaitingRequestRow,
  type WaitingToolRow,
  rowsAfter,
} from "./waitingTool.logic";

const TAB_LABELS: Record<WaitingTab, string> = {
  questions: "Questions",
  answers: "Answers",
  tasks: "Tasks",
  flags: "Flagged",
};

/**
 * `here` and `elsewhere` replace the title while one thread is shown and only others have rows, so
 * the panel does not deny what its badge counts.
 */
const EMPTY: Record<
  WaitingTab,
  { title: string; hint: string; here: string; elsewhere: (threads: number) => string }
> = {
  questions: {
    title: "No questions are waiting on you",
    here: "No questions in this thread",
    elsewhere: (threads) => `${otherThreads(threads, "is", "are")} waiting on you.`,
    hint: "Questions agents ask in any thread appear here.",
  },
  answers: {
    title: "No answers to read",
    here: "No answers in this thread",
    elsewhere: (threads) => `${otherThreads(threads, "has", "have")} answers to read.`,
    hint: "When an agent answers a message you tracked, its answer appears here.",
  },
  tasks: {
    title: "No tasks are waiting on you",
    here: "No tasks in this thread",
    elsewhere: (threads) => `${otherThreads(threads, "has", "have")} tasks for you.`,
    hint: "Work an agent asks only you to do appears here.",
  },
  flags: {
    title: "Nothing is flagged for you",
    here: "Nothing is flagged in this thread",
    elsewhere: (threads) => `${otherThreads(threads, "has", "have")} something flagged for you.`,
    hint: "Passages an agent flags for you to act on later, such as a reply to forward, appear here.",
  },
};

function otherThreads(count: number, one: string, many: string) {
  return count === 1 ? `1 other thread ${one}` : `${count} other threads ${many}`;
}

// Menu values that cannot collide with a thread key, which always holds a colon.
const THIS_VALUE = "this";
const ALL_VALUE = "all";

function selectWaitingTab(tab: WaitingTab) {
  useWaitingToolStore.setState({
    tab,
    openKey: null,
    openChoice: null,
    focusThreadKey: null,
    answeredApprovals: false,
  });
}

/** The answered approvals stand where the waiting ones do, in Questions. */
const setAnsweredApprovals = (answeredApprovals: boolean) => {
  selectWaitingTab("questions");
  useWaitingToolStore.setState({ answeredApprovals });
};

const setShowSnoozed = (showSnoozed: boolean) =>
  useWaitingToolStore.setState({ showSnoozed, openKey: null, openChoice: null });

const toggleRow = (key: string, open: boolean) =>
  useWaitingToolStore.setState({
    openKey: open ? null : key,
    openChoice: null,
    focusThreadKey: null,
  });

/** What an open question's 1–9 and N keys do, from its card, which holds the full question. */
type DetailKeys = (key: string) => (() => void) | null;

/** A small letter this soon after J or K makes the two a word: too soon to have read what they opened. */
const WORD_AFTER_MOVE_MS = 350;

/** A question's own options, never the "Keep open" box beside its note. */
const OPTIONS = ':is([role="radiogroup"], [role="group"]) :is([role="radio"], [role="checkbox"])';

/** Stands for a row that left the list, which no row's key equals. */
const GAP = "";

const NOTE_FIELD = "[data-waiting-detail] textarea:not(:disabled)";

const inDetail = (target: EventTarget) =>
  target instanceof Element && target.closest("[data-waiting-detail]") !== null;

/**
 * What waits on you: questions, tracked answers and tasks, opening on `threadRef` or every thread.
 * A question's answer goes into its thread's composer. Standing instructions and decisions live in
 * each thread's Context, not here.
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
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the side panel's heading sits outside this tree and takes the keyboard as the panel opens; there, this tool's keys would be typed into the message box
  useEffect(() => {
    const root = rootRef.current;
    const sideArea = root?.closest<HTMLElement>("[data-side-area]");
    if (!root || !sideArea) return;
    const take = () => {
      if (document.activeElement?.matches("h2[data-side-area-picker]"))
        root.focus({ preventScroll: true });
    };
    if (sideArea.contains(document.activeElement)) take();
    sideArea.addEventListener("focusin", take);
    return () => sideArea.removeEventListener("focusin", take);
  }, []);
  // Until every environment's settings load, waiting cards may be on, so every tab stays.
  const questionsOff = useAtomValue(waitingCardsKnownOffAtom);
  const lists = useAtomValue(waitingToolListsAtom);
  const { awake, snoozed } = useSnoozedThreadsSplit(lists);
  const showSnoozed = useWaitingToolStore((state) => state.showSnoozed);
  const storedTab = useWaitingToolStore((state) => state.tab);
  const tab = WAITING_TABS.includes(storedTab) ? storedTab : "questions";
  const answeredApprovals = useWaitingToolStore((state) => state.answeredApprovals);
  const [approvalQuery, setApprovalQuery] = useState("");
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
  const rows = shown[tab];
  const stopped = tab === "questions" ? shown.requests : [];
  // On every row the label would set none apart.
  const labelsBlocking =
    stopped.length + rows.length === 1 || rows.some(({ blocksThread }) => !blocksThread);
  const others = threadKey === null ? 0 : otherWaitingThreads(everyThread, tab, threadKey);
  const flagIndex = useAtomValue(goalFlagIndexAtom);
  // Threads whose shell is full may hold older flags, read only when the user asks.
  const capped =
    tab === "flags"
      ? cappedFlagThreads(
          shown,
          new Set(flagIndex.capped.map((shell) => `${shell.environmentId}:${shell.id}`)),
        )
      : [];
  // A row the list no longer shows, after a thread switch say, is not open.
  const listed =
    tab === "questions"
      ? [...rows, ...shown.deferred]
      : tab === "flags"
        ? [...rows, ...shown.settledFlags]
        : rows;
  const openChoice = useWaitingToolStore((state) => state.openChoice);
  // A link names one question. Once that waits no more, it shows by itself above those that do.
  const past =
    tab === "questions" &&
    openChoice !== null &&
    openChoice.rowKey === storedOpenKey &&
    !rows.some((row) => row.key === storedOpenKey)
      ? openChoice
      : null;
  const openKey =
    past === null &&
    storedOpenKey !== null &&
    (listed.some((row) => row.key === storedOpenKey) ||
      capped.some((row) => storedOpenKey.startsWith(`${row.threadKey}:flags:`)))
      ? storedOpenKey
      : tab !== "questions" || focusThreadKey === null
        ? null
        : (shown.questions.find((row) => row.threadKey === focusThreadKey)?.key ?? null);
  const threads = waitingFilterThreads(everyThread);
  const onScreenKey = useRouteThreadKey();
  const footerThread = scopedRef ?? threadRef;
  const scopedTitle = useThreadShell(scopedRef)?.title ?? null;
  const places = usePlaces();
  const goToThread = useGoToThread();
  const [deferredOpen, setDeferredOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  // A flag received or dismissed while open stays open under the fold, until the fold is closed.
  const settledFlagOpen = tab === "flags" && shown.settledFlags.some((row) => row.key === openKey);
  const turnAges = useUserTurnAges(
    [
      ...shown.questions,
      ...shown.deferred,
      ...shown.answers,
      ...shown.tasks,
      ...shown.flags,
      ...shown.settledFlags,
    ].map((row) => ({
      thread: row.thread,
      at: row.since,
    })),
  );

  const showRow = (row: Pick<WaitingToolRow, "key"> | undefined) => {
    // The card that held the keyboard closes, and the next may have nothing to give it to.
    if (row && inDetail(document.activeElement ?? document.body))
      rootRef.current?.focus({ preventScroll: true });
    flushSync(() =>
      useWaitingToolStore.setState({
        openKey: row?.key ?? null,
        openChoice: null,
        focusThreadKey: null,
        focusCardKey: row?.key ?? null,
      }),
    );
    const line =
      row && rootRef.current?.querySelector(`[data-waiting-row="${CSS.escape(row.key)}"]`);
    // A card whose content was there already has the keyboard; one still loading takes it later.
    if (!(line instanceof HTMLElement) || useWaitingToolStore.getState().focusCardKey === null)
      return;
    line.closest("li")?.scrollIntoView({ block: "nearest" });
    // Not the line itself, which a second quick Enter would close again.
    rootRef.current?.focus({ preventScroll: true });
  };
  // Where J and K go on from once the open row has closed or left the list.
  const placeRef = useRef<PanelPlace | null>(null);
  // The question dismissed or snoozed by key last here, and the row it stood above, so Undo shows in
  // its place.
  const [dismissed, setDismissed] = useState<Dismissal | null>(null);
  const noteDismissal = (row: DetailRow, questionId: string, snoozed = false) => {
    const at = rows.findIndex((entry) => entry.key === row.key);
    const beforeKey = at < 0 ? null : (rows[at + 1]?.key ?? null);
    // The button goes with its card. Without this the message box would take the keyboard, and a
    // second Enter would send what stands there.
    rootRef.current?.focus({ preventScroll: true });
    // The row can still be listed under Set aside, but J and K go on from the gap it left.
    const order = rows.map((entry) => (entry.key === row.key ? GAP : entry.key));
    return () => {
      setDismissed({ row, questionId, beforeKey, snoozed });
      if (!snoozed) return;
      placeRef.current = { key: GAP, order };
      if (useWaitingToolStore.getState().openKey === row.key)
        useWaitingToolStore.setState({ openKey: null, openChoice: null, focusThreadKey: null });
    };
  };
  const undoDismissal =
    dismissed !== null &&
    tab === "questions" &&
    (threadKey === null || threadKey === dismissed.row.threadKey) &&
    !(dismissed.snoozed ? rows : listed).some((row) => row.key === dismissed.row.key)
      ? {
          beforeKey: dismissed.beforeKey,
          line: (
            <div role="status" className="px-3 py-2">
              <QuestionDismissedTimelineRow
                key={dismissed.row.key}
                threadRef={dismissed.row.thread}
                questionId={dismissed.questionId}
                questionRef={dismissed.row.ref}
                title={dismissed.row.title}
                snoozed={dismissed.snoozed}
                onReopened={() => {
                  setDismissed(null);
                  showRow(dismissed.row);
                }}
              />
            </div>
          ),
        }
      : null;
  const readOpenRow = useStableCallback(
    () => shown.questions.find((row) => row.key === openKey) ?? null,
  );
  const showNextAfterSending = useStableCallback(
    (sentIn: ScopedThreadRef, questionIds: ReadonlySet<string>) => {
      const open = readOpenRow();
      const sentKey = scopedThreadKey(sentIn);
      const isSent = (row: WaitingToolRow) =>
        row.threadKey === sentKey && questionIds.has(row.itemKey);
      if (open === null || !isSent(open) || !rootRef.current?.checkVisibility()) return;
      // The rest of that thread moves to the end of the list, as its agent is at work again.
      const others = rowsAfter(rows, open.key).filter((row) => !isSent(row));
      const next = others.find((row) => row.threadKey !== sentKey) ?? others[0];
      // The composer takes the focus back as it empties, so this comes after it.
      requestAnimationFrame(() => showRow(next));
    },
  );
  const cardTakesFocus = useWaitingToolStore((state) => state.focusCardKey !== null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a card that loads late must not take the keyboard from a user who has gone on to type or click elsewhere
  useEffect(() => {
    if (!cardTakesFocus) return;
    const cancel = (event: Event) => {
      // The key that asked for the card can still be held.
      if (event instanceof KeyboardEvent && event.repeat) return;
      useWaitingToolStore.setState({ focusCardKey: null });
    };
    document.addEventListener("keydown", cancel, true);
    document.addEventListener("pointerdown", cancel, true);
    return () => {
      document.removeEventListener("keydown", cancel, true);
      document.removeEventListener("pointerdown", cancel, true);
    };
  }, [cardTakesFocus]);
  const focusComposerKey = useWaitingToolStore((state) => state.focusComposerKey);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the answer's composer takes the keyboard only once its own thread is on screen, so an early Enter never sends another thread's draft
  useEffect(() => {
    if (focusComposerKey === null || focusComposerKey !== onScreenKey) return;
    useWaitingToolStore.setState({ focusComposerKey: null });
    // Its text itself: the area alone would return to its last control, such as Attach.
    requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
  }, [focusComposerKey, onScreenKey]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the composer and the side area's outside-click listener sit outside this tree; both ask the mounted tool about its open row
  useEffect(() => {
    const stopSent = onAnswersSent(showNextAfterSending);
    const stopOpenRow = registerWaitingToolOpenRow(() => readOpenRow()?.thread ?? null);
    return () => {
      stopSent();
      stopOpenRow();
    };
  }, [showNextAfterSending, readOpenRow]);

  // J, K or N, pressed just now: a letter right after it takes it back and types both.
  const heldKeyRef = useRef<HeldKey | null>(null);
  const settleHeldKey = () => {
    const held = heldKeyRef.current;
    heldKeyRef.current = null;
    if (held === null) return;
    clearTimeout(held.timer);
    held.settle?.();
  };
  const holdKey = (key: Omit<HeldKey, "timer" | "over">) => {
    const timer = setTimeout(() => {
      if (key.settle) settleHeldKey();
      else held.over = true;
    }, key.ms);
    const held: HeldKey = { ...key, timer };
    heldKeyRef.current = held;
  };
  // A busy computer hands keys over late, so the time between the presses counts as well.
  const readHeldKey = (pressedAt: number) => {
    const held = heldKeyRef.current;
    return held?.over && pressedAt - held.pressedAt > held.ms ? null : held;
  };
  const wordGoesOn = (letter: string, pressedAt: number) => {
    const held = readHeldKey(pressedAt);
    return held !== null && (held.opened || continuesWord(letter));
  };
  const typeIntoOpenNote = (letter: string): boolean => {
    const held = heldKeyRef.current;
    heldKeyRef.current = null;
    if (held !== null) {
      clearTimeout(held.timer);
      held.takeBack?.();
    }
    const field = rootRef.current?.querySelector<HTMLTextAreaElement>(NOTE_FIELD);
    if (!field) return false;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    // The browser's own insertion, so the user can undo it.
    return document.execCommand("insertText", false, `${held?.text ?? ""}${letter}`);
  };

  // With questions listed and none open, a number or N opens one, as the message box would keep the
  // keyboard and take J, K and Enter after it.
  const answersOnOpen =
    !answeredApprovals && tab === "questions" && openKey === null && rows.length > 0;
  // A letter without a meaning goes to the open question's note, else to the message box.
  const typesIntoNote =
    !answeredApprovals && openKey !== null && (tab === "questions" || tab === "tasks");
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    holdLetterForMessage(null);
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (answeredApprovals) {
      if (/^[jk]$/.test(event.key)) holdLetterForMessage(event.nativeEvent);
      // What waits is not on screen, so none of its keys may act on it.
      if (event.key !== "Escape") return;
      event.preventDefault();
      setAnsweredApprovals(false);
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    const pressedAt = event.timeStamp;
    // A space presses what has the keyboard, except in "2 weeks" just begun with no question open.
    const letter =
      event.key.length === 1 &&
      (event.key !== " " || readHeldKey(pressedAt)?.opened) &&
      !event.nativeEvent.isComposing
        ? event.key
        : null;
    if (event.key !== "Escape" && isEditableFocused(event.target)) {
      // A key has just opened this field. What is typed in it stays, but "keep" belongs to the
      // question it was begun on.
      if (letter === null || !wordGoesOn(letter, pressedAt)) settleHeldKey();
      else if (typeIntoOpenNote(letter)) event.preventDefault();
      return;
    }
    const order = tab === "questions" && deferredOpen ? [...rows, ...shown.deferred] : rows;
    if (openKey !== null) placeRef.current = { key: openKey, order: order.map((row) => row.key) };
    if (event.key === "Escape") {
      event.preventDefault();
      settleHeldKey();
      if (openKey === null) return onClose();
      useWaitingToolStore.setState({ openKey: null, openChoice: null, focusThreadKey: null });
      rootRef.current?.focus({ preventScroll: true });
      return;
    }
    // A capital begins a word; the panel's keys are pressed without Shift.
    const key = event.shiftKey ? null : event.key.toLowerCase();
    if (key === "j" || key === "k") {
      event.preventDefault();
      settleHeldKey();
      const from = order.find((row) => row.key === openKey);
      const next = placeInOrder(
        order.map((row) => row.key),
        placeRef.current,
        key === "j" ? 1 : -1,
      );
      if (next === null) {
        // Nothing moved, but the letter may have begun a word.
        if (typesIntoNote) holdKey({ text: event.key, pressedAt, ms: WORD_MS });
        else holdLetterForMessage(event.nativeEvent);
        return;
      }
      showRow({ key: next });
      // These rows have no note, so the word is for the message box.
      if (tab === "flags" || tab === "answers") return holdLetterForMessage(event.nativeEvent);
      holdKey({
        text: event.key,
        pressedAt,
        ms: WORD_AFTER_MOVE_MS,
        // With none open before, the word is for the question just opened, as after N.
        ...(from && { takeBack: () => showRow(from) }),
      });
      return;
    }
    // On another button of the card, such as Dismiss, a letter is no choice among the options.
    const chooses =
      !inDetail(event.target) || (event.target instanceof Element && event.target.matches(OPTIONS));
    const action = key !== null && chooses ? (detailKeysRef.current?.(key) ?? null) : null;
    if (action !== null) {
      event.preventDefault();
      settleHeldKey();
      if (key === "n") return holdKey({ text: event.key, pressedAt, ms: WORD_MS, settle: action });
      action();
      // Ctrl+Enter adds the answer only from inside the card.
      if (!inDetail(event.target)) useWaitingToolStore.setState({ focusCardKey: openKey });
      return;
    }
    if (answersOnOpen && key !== null && /^[1-9n]$/.test(key)) {
      event.preventDefault();
      settleHeldKey();
      const keys = order.map((row) => row.key);
      const next = placeInOrder(keys, placeRef.current, 1) ?? keys.at(-1)!;
      // Answering unread would be a guess, so the first press only opens what the next one answers.
      showRow({ key: next });
      holdKey({ text: event.key, pressedAt, ms: WORD_MS, opened: true });
      return;
    }
    if (letter === null) return;
    if (!wordGoesOn(letter, pressedAt)) settleHeldKey();
    if (typeIntoOpenNote(letter)) event.preventDefault();
  };

  const tabs = WAITING_TABS.map((value) => ({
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
      aria-keyshortcuts={questionPanelKeyShortcuts(typesIntoNote || answersOnOpen)}
      data-takes-typing={typesIntoNote ? "note" : "composer"}
      onKeyDown={onKeyDown}
    >
      <Tabs.Root
        value={tab}
        onValueChange={selectWaitingTab}
        className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <SideToolStrip
          name="Collaboration"
          wideActions
          views={
            <SideToolTabs
              primary
              label="Collaboration tabs"
              tabs={tabs}
              value={tab}
              onChange={(value) => selectWaitingTab(value as WaitingTab)}
            />
          }
          search={
            answeredApprovals
              ? {
                  label: "Search threads and kinds of action",
                  value: approvalQuery,
                  onChange: setApprovalQuery,
                }
              : null
          }
          filter={
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant={threadKey === null ? "ghost" : "secondary"}
                    size="xs"
                    aria-label={`Show threads: ${threadKey === null ? "All threads" : chosenTitle}`}
                    className="max-w-36 shrink-0"
                  />
                }
              >
                {/* Narrow hosts keep only the icon, so the tab selector keeps its room. */}
                <ListFilterIcon className="@min-[560px]/side-tool:hidden" />
                <ThreadTitle
                  thread={scopedRef}
                  className="hidden @min-[560px]/side-tool:inline-flex"
                >
                  {threadKey === null ? "All threads" : chosenTitle}
                </ThreadTitle>
                <ChevronDownIcon className="hidden @min-[560px]/side-tool:block" />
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
                <MenuCheckboxItem
                  checked={answeredApprovals}
                  onCheckedChange={setAnsweredApprovals}
                  closeOnClick
                >
                  Answered approvals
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
        {answeredApprovals ? (
          <Tabs.Panel value={tab} className="min-h-0 flex-1 overflow-y-auto">
            <AnsweredApprovals
              thread={scopedRef}
              query={approvalQuery}
              waiting={lists.requests.map((row) => `${row.key}:${row.request.text}`).join("\n")}
              onOpenThread={goToThread}
              onClose={() => setAnsweredApprovals(false)}
            />
          </Tabs.Panel>
        ) : (
          <Tabs.Panel value={tab} data-selection-scroll className="min-h-0 flex-1 overflow-y-auto">
            {past && <PastQuestion key={past.rowKey} {...past} detailKeys={detailKeys} />}
            {stopped.length > 0 ? (
              <StoppedThreads rows={stopped} places={places} labelsBlocking={labelsBlocking} />
            ) : null}
            {rows.length === 0 && undoDismissal ? (
              <div className="border-b border-border">{undoDismissal.line}</div>
            ) : null}
            {rows.length === 0 ? (
              stopped.length > 0 ? null : (
                <SideToolEmpty>
                  <span className="block font-medium text-foreground">
                    {others > 0 ? EMPTY[tab].here : EMPTY[tab].title}
                  </span>
                  {others > 0 ? (
                    <span className="block">{EMPTY[tab].elsewhere(others)}</span>
                  ) : null}
                  {hiddenSnoozed > 0 ? (
                    <ShowSnoozedButton count={hiddenSnoozed} />
                  ) : questionsOff && others === 0 ? (
                    "Turn on agent questions for an environment in Settings to see questions, answers and tasks here."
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
              )
            ) : (
              <WaitingRows
                rows={rows}
                openKey={openKey}
                places={places}
                turnAges={turnAges}
                detailKeys={detailKeys}
                onDismiss={noteDismissal}
                undoDismissal={undoDismissal}
                labelsBlocking={labelsBlocking}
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
                onDismiss={noteDismissal}
              />
            ) : null}
            {tab === "flags" && shown.settledFlags.length > 0 ? (
              <DeferredRows
                label="Received and dismissed"
                expanded={settledOpen || settledFlagOpen}
                onExpandedChange={(expanded) => {
                  setSettledOpen(expanded);
                  if (!expanded && settledFlagOpen) {
                    useWaitingToolStore.setState({ openKey: null, openChoice: null });
                  }
                }}
                rows={shown.settledFlags}
                openKey={openKey}
                places={places}
                turnAges={turnAges}
                detailKeys={detailKeys}
              />
            ) : null}
            {capped.map((like) => (
              <EarlierFlags
                key={like.threadKey}
                thread={like.thread}
                title={like.threadTitle}
                listed={[...shown.flags, ...shown.settledFlags]
                  .filter((row) => row.threadKey === like.threadKey)
                  .map((row) => ({ ref: row.itemKey }))}
                className="border-b border-border px-3 py-1.5"
              >
                {(earlier, refresh) => (
                  <WaitingRows
                    rows={earlierFlagRows(like, earlier)}
                    openKey={openKey}
                    places={places}
                    turnAges={turnAges}
                    detailKeys={detailKeys}
                    onFlagChanged={refresh}
                  />
                )}
              </EarlierFlags>
            ))}
            {tab === "answers" && (
              <AnswerHistory
                key={threadKey ?? "all"}
                thread={threadKey === null ? null : footerThread}
              />
            )}
          </Tabs.Panel>
        )}
        {answeredApprovals ? null : tab === "questions" && threadKey === null ? (
          <UnsentAnswersFooter
            rows={rows}
            openKey={openKey}
            onScreenKey={onScreenKey}
            onShow={showRow}
            onOpenThread={goToThread}
          />
        ) : tab === "questions" && footerThread !== null ? (
          <AnswerFooter
            threadRef={footerThread}
            elsewhereTitle={elsewhereTitle}
            threadTitle={showsThisThread ? "the thread on screen" : chosenTitle}
          />
        ) : null}
      </Tabs.Root>
    </div>
  );
}

function AnswerHistory({ thread }: { thread: ScopedThreadRef | null }) {
  const enabled = useAtomValue(waitingCardsEnvironmentIdsAtom);
  const machines = useWaitingMachines();
  const [open, setOpen] = useState(thread !== null);
  const sources = thread ? enabled.filter((id) => id === thread.environmentId) : enabled;
  if (sources.length === 0) return null;
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="px-2 py-2"
    >
      <summary className="cursor-pointer text-xs">Tracked answer history</summary>
      {open &&
        sources.map((environmentId) => (
          <div key={environmentId}>
            {sources.length > 1 && (
              <h3 className="text-xs font-medium">{machines?.get(environmentId)}</h3>
            )}
            <AnswersSection
              threadRef={thread ?? { environmentId }}
              scope={thread ? "thread" : "all"}
              actions={null}
            />
          </div>
        ))}
    </details>
  );
}

/** Brings back the rows of snoozed threads an every-thread list left out. */
function ShowSnoozedButton({ count }: { readonly count: number }) {
  return (
    <Button size="xs" variant="link" onClick={() => setShowSnoozed(true)}>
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

/** A narrow panel has room for few words, so a row's text takes two lines there. */
const ROW_TITLE =
  "min-w-0 flex-1 line-clamp-2 wrap-anywhere @min-[400px]/side-tool:line-clamp-1 @min-[400px]/side-tool:break-all";

/** In a narrow panel it stands in the row's second line, to leave the first to the text. */
function BlocksThread({ className }: { readonly className: string }) {
  return (
    <Badge variant="warning" size="sm" className={cn("shrink-0", className)}>
      Blocks thread
    </Badge>
  );
}

/** Threads that have stopped until you approve or answer in them, above the questions. */
function StoppedThreads({
  rows,
  places,
  labelsBlocking,
}: {
  readonly rows: ReadonlyArray<WaitingRequestRow>;
  readonly places: (row: WaitingRequestRow) => string;
  readonly labelsBlocking: boolean;
}) {
  const goTo = useGoToThread();
  return (
    <ul aria-label="Stopped threads" className="divide-y divide-border border-b border-border">
      {rows.map((row) => {
        const Icon = row.request.kind === "approval" ? ShieldQuestionIcon : MessageCircleIcon;
        const place = places(row);
        return (
          <li key={row.key}>
            <button
              type="button"
              data-waiting-row={row.key}
              aria-label={`${row.request.text}, in ${row.threadTitle}, blocks its thread. Opens the thread`}
              onClick={() => goTo(row.thread)}
              className="flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="flex w-full min-w-0 items-baseline gap-1.5">
                <Icon
                  aria-hidden
                  className="size-3.5 shrink-0 self-center text-warning-foreground"
                />
                <span className={ROW_TITLE}>{row.request.text}</span>
                {labelsBlocking ? (
                  <BlocksThread className="hidden @min-[400px]/side-tool:inline-flex" />
                ) : null}
              </span>
              <span className="flex w-full min-w-0 items-baseline gap-1.5 ps-5 text-xs text-muted-foreground">
                <ThreadTitle thread={row.thread} className="self-center">
                  {row.threadTitle}
                </ThreadTitle>
                {place ? (
                  <span className="hidden min-w-0 truncate @min-[400px]/side-tool:inline">
                    · {place}
                  </span>
                ) : null}
                {labelsBlocking ? (
                  <BlocksThread className="ml-auto @min-[400px]/side-tool:hidden" />
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function WaitingRows({
  rows,
  openKey,
  places,
  turnAges,
  detailKeys,
  setAside = false,
  onFlagChanged,
  onDismiss,
  undoDismissal = null,
  labelsBlocking = true,
}: {
  readonly rows: ReadonlyArray<WaitingToolRow>;
  readonly openKey: string | null;
  readonly places: (row: WaitingToolRow) => string;
  /** From `useUserTurnAges`, for each row's `since`. */
  readonly turnAges: ReadonlyMap<string, number>;
  readonly detailKeys: (keys: DetailKeys | null) => void;
  /** The rows are set-aside questions, which say how each comes back. */
  readonly setAside?: boolean;
  /** Rereads the flags the rows were read from, once one of them changes. */
  readonly onFlagChanged?: () => void;
  readonly onDismiss?: (row: DetailRow, questionId: string, snoozed?: boolean) => () => void;
  /** Stands above the row `beforeKey` names, or last once that row has gone. */
  readonly undoDismissal?: { readonly beforeKey: string | null; readonly line: ReactNode } | null;
  /** False while every row blocks its thread. */
  readonly labelsBlocking?: boolean;
}) {
  const undoAbove = rows.find((row) => row.key === undoDismissal?.beforeKey)?.key;
  return (
    <ul className="divide-y divide-border border-b border-border">
      {rows.map((row) => (
        <li key={row.key}>
          {undoDismissal && row.key === undoAbove ? (
            <div className="border-b border-border">{undoDismissal.line}</div>
          ) : null}
          <WaitingRowLine
            row={row}
            open={row.key === openKey}
            place={places(row)}
            turns={turnAgeOf(turnAges, row.thread, row.since)}
            setAside={setAside}
            labelsBlocking={labelsBlocking}
          />
          {row.key === openKey ? (
            <WaitingRowDetail
              row={row}
              detailKeys={detailKeys}
              {...(onFlagChanged === undefined ? {} : { onFlagChanged })}
              {...(onDismiss === undefined ? {} : { onDismiss })}
            />
          ) : null}
        </li>
      ))}
      {undoDismissal && undoAbove === undefined ? <li>{undoDismissal.line}</li> : null}
    </ul>
  );
}

/**
 * Questions you set aside, or flags you received or dismissed, folded under the list so they can be
 * reopened, undone or restored.
 */
function DeferredRows({
  expanded,
  onExpandedChange,
  label,
  ...props
}: Parameters<typeof WaitingRows>[0] & {
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  /** Absent for set-aside questions, which say how each comes back. */
  readonly label?: string;
}) {
  return (
    <section aria-label={label ?? "Set aside"} className="border-b border-border">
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
        {label ?? "Set aside"} <span className="tabular-nums">{props.rows.length}</span>
      </button>
      {expanded ? <WaitingRows {...props} setAside={label === undefined} /> : null}
    </section>
  );
}

const TAB_ICON: Record<WaitingRowTab, typeof WaitingAnswerIcon> = {
  questions: WAITING_KIND_ICON.question,
  answers: WaitingAnswerIcon,
  tasks: WAITING_KIND_ICON.task,
  flags: FlagIcon,
};

/** One row's line. Its props are plain values, so a change in another row never re-renders it. */
const WaitingRowLine = memo(function WaitingRowLine({
  row,
  open,
  place,
  turns,
  setAside,
  labelsBlocking,
}: {
  readonly row: WaitingToolRow;
  readonly open: boolean;
  readonly place: string;
  /** How many of the user's turns ago `since` was, or null while unknown. */
  readonly turns: number | null;
  readonly setAside: boolean;
  readonly labelsBlocking: boolean;
}) {
  const answer = useRowAnswer(row);
  const status = answer?.status ?? null;
  const Icon = status === null ? TAB_ICON[row.tab] : CircleCheckIcon;
  // An answered question no longer waits for the user, so nothing on its row is amber.
  const blocksThread = row.blocksThread && status === null;
  const showsBlocking = blocksThread && labelsBlocking;
  // An open row stands right above its card, which says the same.
  const badge = open ? null : status;
  const answerText = open ? "" : (answer?.text ?? "");
  const turnLabel = userTurnAgeLabel(turns);
  return (
    <button
      type="button"
      data-waiting-row={row.key}
      aria-expanded={open}
      aria-label={`${row.ref}${row.groupChoices ? ` (${row.groupChoices})` : ""} ${row.title}, in ${row.threadTitle}${turnLabel === null ? "" : `, ${turnLabel.toLowerCase()}`}${blocksThread ? ", blocks its thread" : ""}${status === null ? "" : `, ${questionStatusLabel(status).toLowerCase()}`}${answer?.text ? `: ${answer.text}` : ""}`}
      onClick={() => toggleRow(row.key, open)}
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 px-3 py-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        open && "bg-accent/40",
      )}
    >
      <span className="flex w-full min-w-0 items-baseline gap-1.5">
        <Icon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 self-center",
            status === null
              ? "text-muted-foreground"
              : status === "drafted"
                ? "text-foreground"
                : "text-info-foreground",
          )}
        />
        <span className="shrink-0 font-semibold tabular-nums text-info-foreground">{row.ref}</span>
        {row.groupChoices ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {row.groupChoices}
          </span>
        ) : null}
        <span
          className={cn(
            open && row.tab === "flags" ? "min-w-0 flex-1 wrap-anywhere" : ROW_TITLE,
            status !== null && "text-muted-foreground",
          )}
        >
          {open && row.tab === "questions" ? null : row.title}
        </span>
        {row.since ? (
          <CardAge
            since={row.since}
            verb={row.tab === "answers" ? "Answered" : row.tab === "flags" ? "Flagged" : "Asked"}
            compact
            turns={turns}
          />
        ) : null}
        <TurnAgeLabel
          turns={turns}
          separated={row.since !== null}
          className="hidden @min-[400px]/side-tool:inline"
        />
        {showsBlocking ? (
          <BlocksThread className="hidden @min-[400px]/side-tool:inline-flex" />
        ) : null}
        {badge === null ? null : (
          <QuestionStatusMark
            status={badge}
            className="hidden shrink-0 @min-[400px]/side-tool:inline-flex"
          />
        )}
        {row.flagState === "received" || row.flagState === "dismissed" ? (
          <Badge variant="outline" size="sm" className="shrink-0">
            {row.flagState === "received" ? "Got it" : "Dismissed"}
          </Badge>
        ) : null}
      </span>
      <span className="flex w-full min-w-0 items-baseline gap-1.5 ps-5 text-xs text-muted-foreground">
        {answerText ? (
          <>
            <span className="min-w-0 truncate font-medium text-foreground @min-[400px]/side-tool:max-w-[60%] @min-[400px]/side-tool:shrink-0">
              {answerText}
            </span>
            {/* A narrow row has room for the answer, with the symbol alone for its thread. */}
            <span className="inline-flex shrink-0 self-center @min-[400px]/side-tool:hidden">
              <ThreadSymbol thread={row.thread} />
            </span>
          </>
        ) : null}
        <ThreadTitle
          thread={row.thread}
          className={cn("self-center", answerText && "hidden @min-[400px]/side-tool:inline-flex")}
        >
          {row.threadTitle}
        </ThreadTitle>
        {place ? (
          <span
            className={cn(
              "min-w-0 truncate",
              (showsBlocking || badge !== null) && "hidden @min-[400px]/side-tool:inline",
            )}
          >
            · {place}
          </span>
        ) : null}
        {setAside ? (
          <span className="shrink-0 truncate">
            · <QuestionSnoozeLabel wake={row.snooze} />
          </span>
        ) : null}
        <TurnAgeLabel
          turns={turns}
          className={cn(
            "ml-auto shrink-0 text-2xs leading-4 @min-[400px]/side-tool:hidden",
            badge !== null && "hidden",
          )}
        />
        {badge === null ? null : (
          <QuestionStatusMark
            status={badge}
            className="ml-auto shrink-0 @min-[400px]/side-tool:hidden"
          />
        )}
        {showsBlocking ? (
          <BlocksThread
            className={cn(turns === null && "ml-auto", "@min-[400px]/side-tool:hidden")}
          />
        ) : null}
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
  return (row: DetailRow, reveal: () => void) => {
    goTo(row.thread);
    reveal();
  };
}

function WaitingRowDetail({
  row,
  detailKeys,
  onFlagChanged,
  onDismiss,
}: {
  readonly row: WaitingToolRow;
  readonly detailKeys: (keys: DetailKeys | null) => void;
  readonly onFlagChanged?: () => void;
  readonly onDismiss?: (row: DetailRow, questionId: string, snoozed?: boolean) => () => void;
}) {
  if (row.tab === "flags")
    return (
      <div className="bg-accent/20 px-3 pt-1 pb-3" data-waiting-detail={row.key}>
        <FlagDetail
          thread={row.thread}
          id={row.itemKey}
          state={row.flagState ?? "open"}
          {...(onFlagChanged === undefined ? {} : { onChanged: onFlagChanged })}
        />
      </div>
    );
  return (
    <WorkspaceRowDetail
      row={row}
      detailKeys={detailKeys}
      {...(onDismiss === undefined ? {} : { onDismiss })}
    />
  );
}

/** Gives an opened card's first option or note the keyboard, when its row was opened to be answered. */
function FocusCardOnOpen({
  rowKey,
  threadKey,
}: {
  readonly rowKey: string;
  readonly threadKey: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const wanted = useWaitingToolStore(
    (state) => state.focusCardKey === rowKey || state.focusCardKey === threadKey,
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves keyboard focus into the card after the commit that loads it
  useLayoutEffect(() => {
    const card = anchor.current?.parentElement;
    if (!wanted || !card) return;
    useWaitingToolStore.setState({ focusCardKey: null });
    const item = card.closest("li");
    item?.scrollIntoView({ block: "nearest" });
    // A card taller than the panel shows its beginning.
    item?.querySelector("[data-waiting-row]")?.scrollIntoView({ block: "nearest" });
    const options = [...card.querySelectorAll<HTMLElement>(OPTIONS)];
    const option =
      options.find((entry) => entry.matches('[role="radio"][aria-checked="true"]')) ?? options[0];
    if (option) return option.focus({ preventScroll: true });
    const field = card.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)");
    field?.focus({ preventScroll: true });
    // A draft goes on where it ended.
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [wanted]);
  return <span ref={anchor} hidden />;
}

/** What a row's detail reads; its project only places the row in the list. */
type DetailRow = Omit<WaitingToolRow, "projectId">;

interface Dismissal {
  readonly row: DetailRow;
  readonly questionId: string;
  readonly beforeKey: string | null;
  readonly snoozed: boolean;
}

interface HeldKey {
  readonly text: string;
  /** When it was pressed, on the clock of the key events. */
  readonly pressedAt: number;
  /** How long after it a letter still makes a word of the two. */
  readonly ms: number;
  /** That long has passed here, though a letter pressed in time can still be on its way. */
  over?: true;
  readonly timer: ReturnType<typeof setTimeout>;
  /** Ends what the key did, as it was the first letter of a word. */
  readonly takeBack?: () => void;
  /** It only opened the question, so whatever is typed next goes on from it. */
  readonly opened?: true;
  /** Does what the key means, once no word followed. */
  readonly settle?: () => void;
}

/** A question that a link named and that waits no more, with its answer or what became of it. */
function PastQuestion({
  rowKey,
  questionId,
  thread,
  detailKeys,
}: NonNullable<ReturnType<typeof useWaitingToolStore.getState>["openChoice"]> & {
  readonly detailKeys: (keys: DetailKeys | null) => void;
}) {
  const shell = useThreadShell(thread);
  return (
    <section aria-label={questionId} className="border-b border-border">
      <p role="status" className="px-3 py-2 text-sm">
        {questionId} isn't waiting for you any more.
      </p>
      <WorkspaceRowDetail
        row={{
          key: rowKey,
          tab: "questions",
          thread,
          threadKey: scopedThreadKey(thread),
          threadTitle: shell?.title ?? "its thread",
          ref: questionId,
          itemKey: questionId,
          title: "",
          since: null,
          blocksThread: false,
          snoozedUntil: null,
        }}
        detailKeys={detailKeys}
      />
    </section>
  );
}

/** A question, task or answer, read from its thread's workspace. */
function WorkspaceRowDetail({
  row,
  detailKeys,
  onDismiss,
}: {
  readonly row: DetailRow;
  readonly detailKeys: (keys: DetailKeys | null) => void;
  readonly onDismiss?: (row: DetailRow, questionId: string, snoozed?: boolean) => () => void;
}) {
  const { workspace, sentNotes, error } = useThreadQuestionsWorkspace(row.thread, true);
  const openChoice = useWaitingToolStore((state) =>
    state.openChoice?.rowKey === row.key ? state.openChoice : null,
  );
  const onScreen = useRouteThreadKey() === row.threadKey;
  const openInThread = useOpenInThread();
  const key = scopedThreadKey(row.thread);
  const frame = (children: ReactNode, loaded?: boolean) => (
    <div className="bg-accent/20 px-3 pt-1 pb-3" data-waiting-detail={row.key}>
      <QuotableDetail
        threadRef={row.thread}
        threadTitle={row.threadTitle}
        onShow={() => {
          useWaitingToolStore.setState({ focusComposerKey: row.threadKey });
          openInThread(row, () => {});
        }}
      >
        {children}
      </QuotableDetail>
      {(loaded ?? workspace != null) ? (
        <FocusCardOnOpen rowKey={row.key} threadKey={row.threadKey} />
      ) : null}
    </div>
  );
  const questionSummary =
    row.tab === "questions" ? <p className="wrap-anywhere text-sm">{row.title}</p> : null;
  if (workspace == null)
    return frame(
      <>
        {questionSummary}
        <p role="status" className="text-xs text-muted-foreground">
          {error ?? "Loading…"}
        </p>
      </>,
    );
  const openButton = (reveal: () => void, label = "Open in thread") => (
    <Button size="xs" variant="contrast-outline" onClick={() => openInThread(row, reveal)}>
      {label}
    </Button>
  );
  switch (row.tab) {
    case "questions": {
      const showQuestion = openButton(
        () => revealQuestionInChat(key, row.itemKey),
        `Show ${row.ref} in chat`,
      );
      const queued = (title: string, questionIds: ReadonlyArray<string>, announced = false) => {
        // The composer that holds it is that thread's, so show it there.
        useWaitingToolStore.setState({ focusComposerKey: row.threadKey });
        if (!onScreen) {
          openInThread(row, () => {});
          if (!announced)
            noticeQueuedAnswers(row.thread, questionIds, {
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
            openCorrectionSourceInThread={(reveal) => openInThread(row, reveal)}
            elsewhereTitle={onScreen ? null : row.threadTitle}
            onQueued={(announced) =>
              queued(
                `${design.group.id}'s answers are`,
                design.questions.map((question) => question.id),
                announced,
              )
            }
            actions={showQuestion}
          />,
        );
      const question = workspace.questions.find((entry) => entry.id === row.itemKey);
      if (question === undefined)
        return frame(
          <>
            {questionSummary}
            <p className="text-xs text-muted-foreground">This question has closed.</p>
          </>,
          // The list can name a new question before its thread's workspace holds it.
          false,
        );
      return frame(
        <QuestionDetail
          row={row}
          question={question}
          allQuestions={workspace.questions}
          openCorrectionSourceInThread={(reveal) => openInThread(row, reveal)}
          sentNotes={sentNotes}
          detailKeys={detailKeys}
          onQueued={() => queued(`${row.ref}'s answer is`, [question.id])}
          onDismiss={(questionId, snoozed) => onDismiss?.(row, questionId, snoozed) ?? (() => {})}
          actions={showQuestion}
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
    case "flags":
      return null;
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
      <TooltipPopup>
        <ExactTime at={since} />
      </TooltipPopup>
    </Tooltip>
  );
}

function QuestionDetail({
  row,
  question,
  allQuestions,
  openCorrectionSourceInThread,
  sentNotes,
  detailKeys,
  onQueued,
  onDismiss,
  actions,
}: {
  readonly row: DetailRow;
  readonly question: ThreadQuestion;
  readonly allQuestions: ReadonlyArray<ThreadQuestion>;
  readonly openCorrectionSourceInThread: (reveal: () => void) => void;
  readonly sentNotes: ReadonlyArray<ThreadQuestionSentNote>;
  readonly detailKeys: (keys: DetailKeys | null) => void;
  readonly onQueued: () => void;
  readonly onDismiss: (questionId: string, snoozed?: boolean) => () => void;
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
      if (!canAct) return null;
      const action = questionPanelKeyAction({ key, order: [question], selectedId: question.id });
      if (action?.type === "choose")
        return () =>
          void writer.edit(
            question.id,
            {
              chosenOptionIds: question.answer?.chosenOptionIds ?? [],
              notes: question.answer?.notes ?? "",
            },
            { chosenOptionIds: action.chosenOptionIds },
            saveDraft,
          );
      if (action?.type === "defer")
        return async () => {
          const onTaken = onDismiss(question.id, true);
          const result = await update({
            environmentId: row.thread.environmentId,
            input: { threadId: row.thread.threadId, id: question.id, state: "deferred" },
          });
          if (result._tag === "Success") onTaken();
        };
      return null;
    });
    return () => detailKeys(null);
  });
  const correction = questionCorrectionChains(allQuestions).get(question.id);
  return (
    <ThreadQuestionCard
      question={correction?.latest ?? question}
      threadRef={row.thread}
      correction={correction}
      openCorrectionSourceInThread={openCorrectionSourceInThread}
      replaces={threadQuestionReplaced(allQuestions, correction?.prior[0]?.id ?? question.id)}
      sentNotes={sentNotes}
      onQueued={onQueued}
      onDismiss={(questionId) => onDismiss(questionId)}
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
  readonly row: DetailRow;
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
  const drafts = useDraftsToAdd(threadRef, openQuestions(workspace));
  const toAdd = drafts.length;
  const addDrafted = async () => {
    setAdding(true);
    const added = await addDraftedAnswersToComposer({
      threadRef,
      workspace: workspace ?? null,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
      elsewhereTitle,
      only: new Set(drafts.map(({ id }) => id)),
    });
    setAdding(false);
    if (added && elsewhereTitle !== null) goTo(threadRef);
  };
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border p-3 pe-9">
      {/* Above the button in a narrow panel; beside it, one line that gives way to it. */}
      <p className="flex min-w-0 grow basis-full flex-wrap items-center gap-1 overflow-hidden text-xs whitespace-nowrap text-muted-foreground @min-[400px]/side-tool:basis-0 @min-[400px]/side-tool:flex-nowrap">
        <span>
          <Kbd>J</Kbd> <Kbd>K</Kbd> move ·
        </span>
        <span>
          <Kbd>1</Kbd>–<Kbd>9</Kbd> choose ·
        </span>
        <span>
          <Kbd>N</Kbd> snooze
        </span>
      </p>
      <Tooltip>
        <TooltipTrigger render={<span className="ms-auto inline-flex" />}>
          <Button
            size="sm"
            variant={canAct && toAdd > 0 ? "default" : "contrast-outline"}
            disabled={!canAct || toAdd === 0 || adding}
            onClick={() => void addDrafted()}
          >
            {addToMessageLabel(toAdd)}
          </Button>
        </TooltipTrigger>
        <TooltipPopup side="top" className="max-w-72">
          {toAdd === 0
            ? `Choose an option or add a note to a question in ${threadTitle} first.`
            : `Put every draft in ${threadTitle} in your next message there. Nothing is sent until you send it. A pick answers its question; a note alone keeps it open to discuss.`}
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
