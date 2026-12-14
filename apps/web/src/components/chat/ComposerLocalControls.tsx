import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import { FlagIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { useSaveQuestionDraft } from "../../state/threadQuestions";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { openPendingDecisions } from "../decisions/decisionReveal";
import { ThreadGoalsArea, useThreadGoals, type ThreadGoals } from "../initiative/GoalsStrip";
import { openWaitingTile } from "../questions/openThreadQuestions";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { Button } from "../ui/button";
import type { ThreadWaiting } from "../waiting/useThreadWaiting";
import { WaitingItemsList } from "../waiting/WaitingItemsList";
import { WAITING_KIND_ICON, WaitingDecisionIcon } from "../waiting/waitingKindIcon";
import {
  localControlTabs,
  trackedAnswerCountLabel,
  type LocalControlKind,
} from "../waiting/waitingStrip.logic";
import { ComposerLocalArea } from "./ComposerLocalArea";

const TAB_ICON: Record<LocalControlKind, ReactNode> = {
  questions: <WAITING_KIND_ICON.question />,
  tasks: <WAITING_KIND_ICON.task />,
  decisions: <WaitingDecisionIcon />,
  goals: <FlagIcon />,
};

/**
 * One row of buttons above the composer for what the current thread alone holds: its questions,
 * tasks, decisions and goals. Each opens the same area, above the row so the buttons stay put, with
 * only that kind's content; another button switches it in place. With nothing to show, no row.
 */
export function ComposerLocalControls({ waiting }: { readonly waiting: ThreadWaiting }) {
  const goals = useThreadGoals(waiting.threadRef);
  const focusedGoal = goals?.kind === "lead" ? goals.focusedGoal : undefined;
  // A goal revealed from elsewhere, such as the Workmap, opens Goals on that goal.
  return (
    <LocalControls
      key={`${scopedThreadKey(waiting.threadRef)}:${focusedGoal ?? ""}`}
      waiting={waiting}
      goals={goals}
      initial={focusedGoal === undefined ? null : "goals"}
    />
  );
}

function LocalControls({
  waiting,
  goals,
  initial,
}: {
  readonly waiting: ThreadWaiting;
  readonly goals: ThreadGoals | null;
  readonly initial: LocalControlKind | null;
}) {
  const [selected, setSelected] = useState(initial);
  const buttons = useRef(new Map<LocalControlKind, HTMLButtonElement>());
  const areaId = useId();
  const tabs = localControlTabs({
    summary: waiting.summary,
    groups: waiting.groups,
    answerRows: waiting.answerRows?.length ?? 0,
    decisions: waiting.decisionCount,
    proposals: waiting.proposals,
    goals: goals !== null,
  });
  if (tabs.length === 0) return null;
  // Content that leaves, such as the last decision confirmed, closes the area with it.
  const open = tabs.find((tab) => tab.kind === selected) ?? null;
  // Closing hands focus back to the button, so the same key reopens it.
  const close = () => {
    if (open !== null) buttons.current.get(open.kind)?.focus();
    setSelected(null);
  };
  return (
    <div data-composer-local-controls className="mb-1.5 flex flex-col gap-1.5">
      {open === null ? null : (
        <LocalArea id={areaId} kind={open.kind} waiting={waiting} goals={goals} onClose={close} />
      )}
      <div role="group" aria-label="This thread's items" className="flex flex-wrap gap-1">
        {tabs.map((tab) => (
          <Button
            key={tab.kind}
            ref={(element: HTMLButtonElement | null) => {
              if (element === null) buttons.current.delete(tab.kind);
              else buttons.current.set(tab.kind, element);
            }}
            size="xs"
            variant="glass"
            aria-expanded={open?.kind === tab.kind}
            aria-controls={open?.kind === tab.kind ? areaId : undefined}
            aria-label={tab.spoken === "" ? tab.label : `${tab.label}: ${tab.spoken}`}
            data-selected={open?.kind === tab.kind || undefined}
            onClick={() => setSelected(open?.kind === tab.kind ? null : tab.kind)}
          >
            {TAB_ICON[tab.kind]}
            <span>{tab.label}</span>
            {tab.count > 0 ? <span className="font-semibold tabular-nums">{tab.count}</span> : null}
          </Button>
        ))}
      </div>
    </div>
  );
}

function LocalArea({
  id,
  kind,
  waiting,
  goals,
  onClose,
}: {
  readonly id: string;
  readonly kind: LocalControlKind;
  readonly waiting: ThreadWaiting;
  readonly goals: ThreadGoals | null;
  readonly onClose: () => void;
}) {
  const { threadRef, summary } = waiting;
  switch (kind) {
    case "questions":
      return <QuestionsArea id={id} waiting={waiting} onClose={onClose} />;
    case "tasks":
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
              Open checklist
            </Button>
          }
          onClose={onClose}
        >
          <WaitingItemsList
            threadRef={threadRef}
            label="Tasks"
            headings={false}
            groups={waiting.groups.filter((group) => group.kind === "task")}
            workspace={waiting.workspace}
            unlisted={unlistedItems(waiting)}
            hasQuestions={summary?.hasQuestions ?? false}
          />
        </ComposerLocalArea>
      );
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
  const owed = summary?.owedAnswers ?? 0;
  return (
    <ComposerLocalArea
      id={id}
      label="Questions"
      regionLabel="Questions in this thread"
      icon={TAB_ICON.questions}
      note={
        <>
          {owed > 0 ? (
            <span className="text-muted-foreground">{trackedAnswerCountLabel(owed, "owed")}</span>
          ) : null}
          <DiscussingNote waiting={waiting} kind="question" />
        </>
      }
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
        groups={waiting.groups.filter((group) => group.kind === "question")}
        workspace={workspace}
        unlisted={summary?.unlisted ?? 0}
        hasQuestions={summary?.hasQuestions ?? false}
        answerRows={waiting.answerRows}
      />
    </ComposerLocalArea>
  );
}

/** Waiting items the capped rows leave out, without the answers that only Questions lists. */
function unlistedItems({ summary, answerRows }: ThreadWaiting) {
  if (summary === null) return 0;
  const answers = (summary.answersToRead ?? 0) + (summary.owedAnswers ?? 0);
  return summary.unlisted - Math.max(0, answers - (answerRows?.length ?? 0));
}

function DiscussingNote({
  waiting,
  kind,
}: {
  readonly waiting: ThreadWaiting;
  readonly kind: "question" | "task";
}) {
  const discussing =
    waiting.groups
      .find((group) => group.kind === kind)
      ?.items.filter((item) => item.state === "discussing").length ?? 0;
  return discussing > 0 ? (
    <span className="text-muted-foreground">{discussing} discussing</span>
  ) : null;
}
