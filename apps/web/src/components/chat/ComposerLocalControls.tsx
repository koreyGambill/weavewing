import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import type { MessageFollowUp, ScopedThreadRef } from "@weave/contracts";
import { FlagIcon, HourglassIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { useQuietThreadShell } from "../../state/entities";
import { useSaveQuestionDraft, waitingCardsEnvironmentIdsAtom } from "../../state/threadQuestions";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { ThreadFlagList } from "../flags/GoalFlagList";
import { ThreadGoalsArea, useThreadGoals, type ThreadGoals } from "../initiative/GoalsStrip";
import { openThreadQuestions, openWaitingTile } from "../questions/openThreadQuestions";
import { WAITING_TABS, type WaitingTab } from "../questions/waitingTool.logic";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { ComposerMarksList, useActiveMarks } from "../reviews/FollowUps";
import { Button } from "../ui/button";
import type { ThreadWaiting } from "../waiting/useThreadWaiting";
import { WaitingItemsList } from "../waiting/WaitingItemsList";
import { WAITING_KIND_ICON, WaitingAnswerIcon } from "../waiting/waitingKindIcon";
import {
  actionableWaitingGroups,
  localControlTabs,
  trackedAnswerCountLabel,
  type LocalControlKind,
} from "../waiting/waitingStrip.logic";
import { cn } from "~/lib/utils";
import { ComposerLocalArea } from "./ComposerLocalArea";
import {
  dropComposerLocalArea,
  revealComposerLocalArea,
  setComposerQuickLookOutlet,
  useComposerLocalArea,
  type QuickLookKind,
} from "./composerLocalAreaState";

const TAB_ICON: Record<LocalControlKind, ReactNode> = {
  questions: <WAITING_KIND_ICON.question />,
  answers: <WaitingAnswerIcon />,
  tasks: <WAITING_KIND_ICON.task />,
  marks: <FlagIcon />,
};

/** The kinds this row renders itself; the row below the composer renders the others here. */
const LOCAL_KINDS: ReadonlyArray<QuickLookKind> = [
  "questions",
  "answers",
  "tasks",
  "marks",
  "goals",
  "collaboration",
];

/**
 * The quick look above the composer, with buttons for what this thread asks the user to act on:
 * questions, answers to read, tasks and Marks. Each button, and each quick-look control in the
 * row below the composer, opens one quick look here. With nothing to act on and nothing open, the
 * row takes no space.
 */
export function ComposerLocalControls(props: {
  readonly threadRef: ScopedThreadRef;
  readonly waiting: ThreadWaiting | null;
  /** While the composer holds the agent's question, the buttons step aside for it. */
  readonly stepAside?: boolean;
}) {
  return <LocalControls key={scopedThreadKey(props.threadRef)} {...props} />;
}

function LocalControls({
  threadRef,
  waiting,
  stepAside = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly waiting: ThreadWaiting | null;
  readonly stepAside?: boolean;
}) {
  const goals = useThreadGoals(threadRef);
  const focusedGoal = goals?.kind === "lead" ? goals.focusedGoal : undefined;
  const marks = useActiveMarks(threadRef);
  const { open, toggle, close } = useComposerLocalArea(threadRef);
  const areaId = useId();
  // Registered once per mount, which the key ties to one thread, not on every render.
  const [outletRef] = useState(() => (element: HTMLDivElement | null) => {
    setComposerQuickLookOutlet(threadRef, element);
    return () => setComposerQuickLookOutlet(threadRef, null);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a goal revealed from elsewhere, such as the Workmap, arrives in the URL and opens Goals on that goal, also when the row mounts again, until the user leaves Goals and so drops the reveal
  useEffect(() => {
    if (focusedGoal !== undefined) revealComposerLocalArea(threadRef, focusedGoal);
  }, [threadRef, focusedGoal]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the open quick look lives in a store the row below the composer shares, so leaving the thread closes it rather than reopening it on return
  useEffect(() => () => dropComposerLocalArea(threadRef), [threadRef]);
  const tabs = stepAside
    ? []
    : localControlTabs({ summary: waiting?.summary ?? null, marks: marks.length });
  const available = (kind: QuickLookKind) =>
    kind === "goals"
      ? goals !== null
      : kind === "collaboration" || tabs.some((tab) => tab.kind === kind);
  const local = open !== null && LOCAL_KINDS.includes(open.kind) ? open : null;
  const shown = local !== null && available(local.kind) ? local : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the open quick look lives in a shared store; a kind whose content left is closed there, so it stays closed when the content returns
  useEffect(() => {
    if (local !== null && shown === null) dropComposerLocalArea(threadRef);
  }, [local, shown, threadRef]);
  // Four or more buttons in a narrow composer keep only icon and count, so the row stays one line.
  const compact = tabs.length > 3;
  return (
    // Escape from a button closes the open quick look too, as from inside it; the quick look's own
    // handler runs first and marks the event handled.
    <div
      data-composer-local-controls
      className="@container flex flex-col gap-1.5 has-[>*:not(:empty)]:mb-1.5"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || open === null) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        close();
      }}
    >
      {/* The row below the composer renders its quick looks into this element. */}
      <div ref={outletRef} data-composer-quick-look-outlet className="flex flex-col empty:hidden">
        {shown === null ? null : (
          // Keyed by kind, so each kind's list takes focus as it opens, and Goals by its revealed goal,
          // so a new reveal opens on that goal.
          <LocalArea
            key={shown.kind === "goals" ? `goals:${focusedGoal ?? ""}` : shown.kind}
            id={areaId}
            threadRef={threadRef}
            kind={shown.kind}
            tab={shown.tab}
            waiting={waiting}
            goals={goals}
            marks={marks}
          />
        )}
      </div>
      {tabs.length === 0 ? null : (
        <div role="group" aria-label="This thread's items" className="flex flex-wrap gap-1">
          {tabs.map((tab) => (
            <Button
              key={tab.kind}
              size="xs"
              variant="glass"
              aria-expanded={shown?.kind === tab.kind}
              aria-controls={shown?.kind === tab.kind ? areaId : undefined}
              aria-label={`${tab.label}: ${tab.spoken}`}
              data-selected={shown?.kind === tab.kind || undefined}
              title={compact ? tab.label : undefined}
              onClick={(event) => toggle(tab.kind, event.currentTarget)}
            >
              {TAB_ICON[tab.kind]}
              <span className={cn(compact && "hidden @min-[30rem]:inline")}>{tab.label}</span>
              <span className="font-semibold tabular-nums">{tab.count}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function LocalArea({
  id,
  threadRef,
  kind,
  tab,
  waiting,
  goals,
  marks,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly kind: QuickLookKind;
  readonly tab: string | null;
  readonly waiting: ThreadWaiting | null;
  readonly goals: ThreadGoals | null;
  readonly marks: ReadonlyArray<MessageFollowUp>;
}) {
  const summary = waiting?.summary ?? null;
  switch (kind) {
    case "questions":
      return waiting === null ? null : (
        <ComposerLocalArea
          threadRef={threadRef}
          id={id}
          label="Questions"
          regionLabel="Questions in this thread"
          icon={TAB_ICON.questions}
          note={<DiscussingNote waiting={waiting} kind="question" />}
          actions={<AnswerDraftedButton waiting={waiting} />}
          onOpenInPanel={summary?.hasQuestions ? () => openWaitingTile(threadRef) : undefined}
        >
          <QuestionsList waiting={waiting} />
        </ComposerLocalArea>
      );
    case "answers":
      return waiting === null ? null : (
        <ComposerLocalArea
          threadRef={threadRef}
          id={id}
          label="Answers"
          regionLabel="Answers in this thread"
          icon={TAB_ICON.answers}
          note={<AnswersNote waiting={waiting} />}
          onOpenInPanel={
            (summary?.answersToRead ?? 0) > 0
              ? () => openWaitingTile(threadRef, "answers")
              : undefined
          }
        >
          <AnswersList waiting={waiting} />
        </ComposerLocalArea>
      );
    case "tasks":
      return waiting === null ? null : (
        <ComposerLocalArea
          threadRef={threadRef}
          id={id}
          label="Tasks"
          regionLabel="Tasks in this thread"
          icon={TAB_ICON.tasks}
          note={<DiscussingNote waiting={waiting} kind="task" />}
          onOpenInPanel={() => openMarks(threadRef)}
        >
          <TasksList waiting={waiting} />
        </ComposerLocalArea>
      );
    case "marks":
      return (
        <ComposerLocalArea
          threadRef={threadRef}
          id={id}
          label="Marks"
          regionLabel="Marks in this thread"
          icon={TAB_ICON.marks}
          onOpenInPanel={() => openMarks(threadRef)}
        >
          <ComposerMarksList threadRef={threadRef} marks={marks} />
        </ComposerLocalArea>
      );
    case "goals":
      return goals === null ? null : (
        <ThreadGoalsArea id={id} threadRef={threadRef} goals={goals} />
      );
    case "collaboration":
      return <CollaborationArea id={id} threadRef={threadRef} tab={tab} waiting={waiting} />;
    default:
      return null;
  }
}

const openMarks = (threadRef: ScopedThreadRef) =>
  useThreadContextSidebarStore.getState().show("checklist", { thread: threadRef });

const COLLABORATION_TAB_LABEL: Record<WaitingTab, string> = {
  questions: "Questions",
  answers: "Answers",
  tasks: "Tasks",
  flags: "Flagged",
};

/**
 * Collaboration in the quick look: what this thread waits on, by kind, and the passages agents
 * flagged here. Its history, including what is snoozed, owed or done, opens in the Collaboration
 * panel on the same tab.
 */
function CollaborationArea({
  id,
  threadRef,
  tab,
  waiting,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly tab: string | null;
  readonly waiting: ThreadWaiting | null;
}) {
  const summary = waiting?.summary ?? null;
  const shell = useQuietThreadShell(threadRef);
  // Flags follow the waiting-cards setting, as in the Collaboration panel.
  const flagsShown = useAtomValue(waitingCardsEnvironmentIdsAtom).includes(threadRef.environmentId);
  const flags = flagsShown ? (shell?.waitingFlags ?? []) : [];
  const count = (kind: WaitingTab) =>
    kind === "answers"
      ? (summary?.answersToRead ?? 0)
      : kind === "flags"
        ? flags.filter((flag) => flag.state === "open").length
        : (summary?.counts.find((entry) => entry.kind === kind.slice(0, -1))?.count ?? 0);
  // With nothing else here, open flags are what Collaboration opens on.
  const current: WaitingTab =
    WAITING_TABS.find((entry) => entry === tab) ??
    (count("flags") > 0 && WAITING_TABS.every((kind) => kind === "flags" || count(kind) === 0)
      ? "flags"
      : "questions");
  return (
    <ComposerLocalArea
      threadRef={threadRef}
      id={id}
      label="Collaboration"
      regionLabel="Collaboration in this thread"
      icon={<HourglassIcon />}
      tabs={{
        label: "Collaboration views",
        value: current,
        items: WAITING_TABS.map((value) => ({
          value,
          label: (
            <>
              {COLLABORATION_TAB_LABEL[value]}
              {count(value) > 0 ? (
                // Flags hold up no agent, so their count stays quiet.
                <span
                  className={cn(
                    "ms-1 tabular-nums",
                    value === "flags" ? "text-muted-foreground" : "font-semibold",
                  )}
                >
                  {count(value)}
                </span>
              ) : null}
            </>
          ),
        })),
      }}
      actions={
        current === "questions" && waiting !== null ? (
          <AnswerDraftedButton waiting={waiting} />
        ) : null
      }
      onOpenInPanel={() => openThreadQuestions(threadRef, false, { tab: current })}
    >
      {current === "flags" ? (
        <div className="px-2 py-1.5">
          {flagsShown ? (
            <ThreadFlagList
              thread={threadRef}
              title={shell?.title ?? ""}
              flags={flags}
              empty={
                <p className="text-xs text-muted-foreground">Nothing is flagged for you here.</p>
              }
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Flags show here while waiting cards are on in Settings.
            </p>
          )}
        </div>
      ) : waiting === null || count(current) === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">
          Nothing in {COLLABORATION_TAB_LABEL[current].toLowerCase()} waits on you here. Open the
          panel for its history.
        </p>
      ) : current === "questions" ? (
        <QuestionsList waiting={waiting} />
      ) : current === "answers" ? (
        <AnswersList waiting={waiting} />
      ) : current === "tasks" ? (
        <TasksList waiting={waiting} />
      ) : null}
    </ComposerLocalArea>
  );
}

function QuestionsList({ waiting }: { readonly waiting: ThreadWaiting }) {
  const questions = actionableWaitingGroups(waiting.groups).filter(
    (group) => group.kind === "question",
  );
  return (
    <WaitingItemsList
      threadRef={waiting.threadRef}
      label="Questions"
      headings={false}
      groups={questions}
      workspace={waiting.workspace}
      unlisted={unlistedCount(waiting, "question", questions)}
      hasQuestions={waiting.summary?.hasQuestions ?? false}
      seeMoreIn="questions"
    />
  );
}

function AnswersList({ waiting }: { readonly waiting: ThreadWaiting }) {
  const ready = waiting.answerRows?.filter((row) => row.state === "answered");
  return (
    <WaitingItemsList
      threadRef={waiting.threadRef}
      label="Answers"
      headings={false}
      groups={[]}
      workspace={waiting.workspace}
      unlisted={Math.max(0, (waiting.summary?.answersToRead ?? 0) - (ready?.length ?? 0))}
      hasQuestions={false}
      answerRows={ready}
      seeMoreIn="answers"
    />
  );
}

function TasksList({ waiting }: { readonly waiting: ThreadWaiting }) {
  const tasks = actionableWaitingGroups(waiting.groups).filter((group) => group.kind === "task");
  return (
    <WaitingItemsList
      threadRef={waiting.threadRef}
      label="Tasks"
      headings={false}
      groups={tasks}
      workspace={waiting.workspace}
      unlisted={unlistedCount(waiting, "task", tasks)}
      hasQuestions={false}
      seeMoreIn="checklist"
    />
  );
}

/** Adds every drafted answer not yet in the composer to it. */
function AnswerDraftedButton({ waiting }: { readonly waiting: ThreadWaiting }) {
  const { threadRef, workspace } = waiting;
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const [adding, setAdding] = useState(false);
  const toAdd =
    workspace?.questions.filter(
      (question) => threadQuestionHasDraft(question) && !inComposer.has(question.id),
    ).length ?? 0;
  if (toAdd === 0) return null;
  const addDrafted = async () => {
    setAdding(true);
    await addDraftedAnswersToComposer({
      threadRef,
      workspace,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
    });
    setAdding(false);
  };
  return (
    <Button size="xs" variant="outline" disabled={adding} onClick={() => void addDrafted()}>
      Answer all drafted
    </Button>
  );
}

function AnswersNote({ waiting: { summary } }: { readonly waiting: ThreadWaiting }) {
  const toRead = summary?.answersToRead ?? 0;
  const owed = summary?.owedAnswers ?? 0;
  const parts = [
    toRead > 0 ? trackedAnswerCountLabel(toRead, "to read") : null,
    owed > 0 ? trackedAnswerCountLabel(owed, "owed") : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : (
    <span className="text-muted-foreground">{parts.join(", ")}</span>
  );
}

function DiscussingNote({
  waiting,
  kind,
}: {
  readonly waiting: ThreadWaiting;
  readonly kind: "question" | "task";
}) {
  const items = waiting.groups.find((group) => group.kind === kind)?.items ?? [];
  const discussing = items.filter((item) => item.state === "discussing").length;
  const snoozed = items.filter((item) => item.state === "deferred").length;
  const parts = [
    discussing > 0 ? `${discussing} discussing` : null,
    snoozed > 0 ? `${snoozed} snoozed` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : (
    <span className="text-muted-foreground">{parts.join(", ")}</span>
  );
}

const countOf = ({ summary }: ThreadWaiting, kind: "question" | "task") =>
  summary?.counts.find((entry) => entry.kind === kind)?.count ?? 0;

function unlistedCount(
  waiting: ThreadWaiting,
  kind: "question" | "task",
  groups: ReturnType<typeof actionableWaitingGroups>,
) {
  const listed = groups.reduce((total, group) => {
    for (const item of group.items) {
      total +=
        item.members?.filter((choice) => choice.state === "open" && !choice.sent).length ?? 1;
    }
    return total;
  }, 0);
  return Math.max(0, countOf(waiting, kind) - listed);
}
