import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import type { MessageFollowUp } from "@weave/contracts";
import { FlagIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from "react";

import { useSaveQuestionDraft } from "../../state/threadQuestions";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { openPendingDecisions } from "../decisions/decisionReveal";
import { ThreadGoalsArea, useThreadGoals, type ThreadGoals } from "../initiative/GoalsStrip";
import { openWaitingTile } from "../questions/openThreadQuestions";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { ComposerMarksList, useActiveMarks } from "../reviews/FollowUps";
import { Button } from "../ui/button";
import type { ThreadWaiting } from "../waiting/useThreadWaiting";
import { WaitingItemsList } from "../waiting/WaitingItemsList";
import {
  WAITING_KIND_ICON,
  WaitingAnswerIcon,
  WaitingDecisionIcon,
} from "../waiting/waitingKindIcon";
import {
  actionableWaitingGroups,
  localControlTabs,
  trackedAnswerCountLabel,
  type LocalAreaKind,
  type LocalControlKind,
} from "../waiting/waitingStrip.logic";
import { cn } from "~/lib/utils";
import { ComposerLocalArea } from "./ComposerLocalArea";
import {
  dropComposerLocalArea,
  revealComposerLocalArea,
  useComposerLocalArea,
} from "./composerLocalAreaState";

const TAB_ICON: Record<LocalControlKind, ReactNode> = {
  questions: <WAITING_KIND_ICON.question />,
  answers: <WaitingAnswerIcon />,
  tasks: <WAITING_KIND_ICON.task />,
  decisions: <WaitingDecisionIcon />,
  marks: <FlagIcon />,
};

/**
 * Buttons above the composer for what this thread asks the user to act on: questions, answers to
 * read, tasks, decisions and Marks. Each opens one area above the row with that kind's actionable
 * items; Goals, from the row below, opens there too. With nothing to act on, no row.
 */
export function ComposerLocalControls({ waiting }: { readonly waiting: ThreadWaiting }) {
  return <LocalControls key={scopedThreadKey(waiting.threadRef)} waiting={waiting} />;
}

function LocalControls({ waiting }: { readonly waiting: ThreadWaiting }) {
  const { threadRef } = waiting;
  const goals = useThreadGoals(threadRef);
  const focusedGoal = goals?.kind === "lead" ? goals.focusedGoal : undefined;
  const marks = useActiveMarks(threadRef);
  const { open, toggle, close } = useComposerLocalArea(threadRef, focusedGoal);
  const areaId = useId();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a goal revealed from elsewhere, such as the Workmap, arrives in the URL and opens Goals on that goal, also when the row mounts again, until the user leaves Goals and so drops the reveal
  useEffect(() => {
    if (focusedGoal !== undefined) revealComposerLocalArea(threadRef, "goals");
  }, [threadRef, focusedGoal]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the open area lives in a store the row below the composer shares, so leaving the thread closes it rather than reopening it on return
  useEffect(() => () => dropComposerLocalArea(threadRef), [threadRef]);
  const tabs = localControlTabs({
    summary: waiting.summary,
    decisions: waiting.decisionCount,
    proposals: waiting.proposals,
    marks: marks.length,
  });
  const available = (kind: LocalAreaKind) =>
    kind === "goals" ? goals !== null : tabs.some((tab) => tab.kind === kind);
  const shown = open !== null && available(open.kind) ? open : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the open area lives in a shared store; a kind whose content left is closed there, so it stays closed when the content returns
  useEffect(() => {
    if (open !== null && shown === null) dropComposerLocalArea(threadRef);
  }, [open, shown, threadRef]);
  // Opening hands the area the keyboard, unless its list already took it as it mounted.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves DOM focus into the area once it mounts, which a control below the composer cannot do from its handler
  useLayoutEffect(() => {
    if (!shown?.focus) return;
    const area = document.getElementById(areaId);
    if (area !== null && !area.contains(document.activeElement))
      area.focus({ preventScroll: true });
  }, [shown, areaId]);
  if (tabs.length === 0 && shown === null) return null;
  // Four or more buttons in a narrow composer keep only icon and count, so the row stays one line.
  const compact = tabs.length > 3;
  return (
    // Escape from a button closes the open area too, as from inside it; the area's own handler runs
    // first and marks the event handled.
    <div
      data-composer-local-controls
      className="@container mb-1.5 flex flex-col gap-1.5"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || shown === null) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        close();
      }}
    >
      {shown === null ? null : (
        // Keyed by kind, so each kind's list takes focus as it opens, and Goals by its revealed goal,
        // so a new reveal opens on that goal.
        <LocalArea
          key={shown.kind === "goals" ? `goals:${focusedGoal ?? ""}` : shown.kind}
          id={areaId}
          kind={shown.kind}
          waiting={waiting}
          goals={goals}
          marks={marks}
          onClose={close}
        />
      )}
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
  kind,
  waiting,
  goals,
  marks,
  onClose,
}: {
  readonly id: string;
  readonly kind: LocalAreaKind;
  readonly waiting: ThreadWaiting;
  readonly goals: ThreadGoals | null;
  readonly marks: ReadonlyArray<MessageFollowUp>;
  readonly onClose: () => void;
}) {
  const { threadRef, summary } = waiting;
  const ready = waiting.answerRows?.filter((row) => row.state === "answered");
  switch (kind) {
    case "questions":
      return <QuestionsArea id={id} waiting={waiting} onClose={onClose} />;
    case "answers":
      return (
        <ComposerLocalArea
          id={id}
          label="Answers"
          regionLabel="Answers in this thread"
          icon={TAB_ICON.answers}
          note={<AnswersNote waiting={waiting} />}
          actions={
            (summary?.answersToRead ?? 0) > 0 ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => openWaitingTile(threadRef, "answers")}
              >
                Open panel
              </Button>
            ) : null
          }
          onClose={onClose}
        >
          <WaitingItemsList
            threadRef={threadRef}
            label="Answers"
            headings={false}
            groups={[]}
            workspace={waiting.workspace}
            unlisted={Math.max(0, (summary?.answersToRead ?? 0) - (ready?.length ?? 0))}
            hasQuestions={false}
            answerRows={ready}
            seeMoreIn="answers"
          />
        </ComposerLocalArea>
      );
    case "tasks": {
      const tasks = actionableWaitingGroups(waiting.groups).filter(
        (group) => group.kind === "task",
      );
      return (
        <ComposerLocalArea
          id={id}
          label="Tasks"
          regionLabel="Tasks in this thread"
          icon={TAB_ICON.tasks}
          note={<DiscussingNote waiting={waiting} kind="task" />}
          actions={
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                useThreadContextSidebarStore.getState().show("checklist", { thread: threadRef })
              }
            >
              Open Marks
            </Button>
          }
          onClose={onClose}
        >
          <WaitingItemsList
            threadRef={threadRef}
            label="Tasks"
            headings={false}
            groups={tasks}
            workspace={waiting.workspace}
            unlisted={unlistedCount(waiting, "task", tasks)}
            hasQuestions={false}
            seeMoreIn="checklist"
          />
        </ComposerLocalArea>
      );
    }
    case "decisions":
      return (
        <ComposerLocalArea
          id={id}
          label="Decisions"
          regionLabel="Decisions in this thread"
          icon={TAB_ICON.decisions}
          actions={
            <Button size="xs" variant="outline" onClick={() => openPendingDecisions(threadRef)}>
              Open Decisions
            </Button>
          }
          onClose={onClose}
        >
          <WaitingItemsList
            threadRef={threadRef}
            label="Decisions"
            headings={false}
            groups={[]}
            workspace={waiting.workspace}
            unlisted={0}
            hasQuestions={false}
            decisions={waiting.decisions}
            decisionCount={waiting.decisionCount}
            proposals={waiting.proposals}
          />
        </ComposerLocalArea>
      );
    case "marks":
      return (
        <ComposerLocalArea
          id={id}
          label="Marks"
          regionLabel="Marks in this thread"
          icon={TAB_ICON.marks}
          actions={
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                useThreadContextSidebarStore.getState().show("checklist", { thread: threadRef })
              }
            >
              Open Marks
            </Button>
          }
          onClose={onClose}
        >
          <ComposerMarksList threadRef={threadRef} marks={marks} />
        </ComposerLocalArea>
      );
    case "goals":
      return goals === null ? null : (
        <ThreadGoalsArea
          id={id}
          environmentId={threadRef.environmentId}
          goals={goals}
          onClose={onClose}
        />
      );
  }
}

function QuestionsArea({
  id,
  waiting,
  onClose,
}: {
  readonly id: string;
  readonly waiting: ThreadWaiting;
  readonly onClose: () => void;
}) {
  const { threadRef, workspace, summary } = waiting;
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const questions = actionableWaitingGroups(waiting.groups).filter(
    (group) => group.kind === "question",
  );
  const [adding, setAdding] = useState(false);
  const toAdd =
    workspace?.questions.filter(
      (question) => threadQuestionHasDraft(question) && !inComposer.has(question.id),
    ).length ?? 0;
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
    <ComposerLocalArea
      id={id}
      label="Questions"
      regionLabel="Questions in this thread"
      icon={TAB_ICON.questions}
      note={<DiscussingNote waiting={waiting} kind="question" />}
      actions={
        <>
          {toAdd > 0 ? (
            <Button size="xs" variant="outline" disabled={adding} onClick={() => void addDrafted()}>
              Answer all drafted
            </Button>
          ) : null}
          {summary?.hasQuestions ? (
            <Button size="xs" variant="outline" onClick={() => openWaitingTile(threadRef)}>
              Open panel
            </Button>
          ) : null}
        </>
      }
      onClose={onClose}
    >
      <WaitingItemsList
        threadRef={threadRef}
        label="Questions"
        headings={false}
        groups={questions}
        workspace={workspace}
        unlisted={unlistedCount(waiting, "question", questions)}
        hasQuestions={summary?.hasQuestions ?? false}
        seeMoreIn="questions"
      />
    </ComposerLocalArea>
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
