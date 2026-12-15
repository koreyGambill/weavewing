import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import { FlagIcon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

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
import {
  WAITING_KIND_ICON,
  WaitingAnswerIcon,
  WaitingDecisionIcon,
} from "../waiting/waitingKindIcon";
import {
  localControlTabs,
  trackedAnswerCountLabel,
  type LocalControlKind,
} from "../waiting/waitingStrip.logic";
import { cn } from "~/lib/utils";
import { ComposerLocalArea } from "./ComposerLocalArea";

const TAB_ICON: Record<LocalControlKind, ReactNode> = {
  questions: <WAITING_KIND_ICON.question />,
  answers: <WaitingAnswerIcon />,
  tasks: <WAITING_KIND_ICON.task />,
  decisions: <WaitingDecisionIcon />,
  goals: <FlagIcon />,
};

/**
 * One row of buttons above the composer for what the current thread alone holds: its questions,
 * tracked answers, tasks, decisions and goals. Each opens the same area, above the row so the buttons stay put, with
 * only that kind's content; another button switches it in place. With nothing to show, no row.
 */
export function ComposerLocalControls({ waiting }: { readonly waiting: ThreadWaiting }) {
  return <LocalControls key={scopedThreadKey(waiting.threadRef)} waiting={waiting} />;
}

function LocalControls({ waiting }: { readonly waiting: ThreadWaiting }) {
  const goals = useThreadGoals(waiting.threadRef);
  const focusedGoal = goals?.kind === "lead" ? goals.focusedGoal : undefined;
  const navigate = useNavigate();
  // A goal revealed from elsewhere, such as the Workmap, opens Goals on that goal, also when the
  // row mounts again, until the user leaves Goals and so drops the reveal from the URL.
  const [selected, setSelected] = useState<LocalControlKind | null>(
    focusedGoal === undefined ? null : "goals",
  );
  const [revealed, setRevealed] = useState(focusedGoal);
  if (revealed !== focusedGoal) {
    setRevealed(focusedGoal);
    if (focusedGoal !== undefined) setSelected("goals");
  }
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
  // A kind whose content left stays closed when it returns.
  if (selected !== null && !tabs.some((tab) => tab.kind === selected)) setSelected(null);
  if (tabs.length === 0) return null;
  // Four or more buttons in a narrow composer keep only icon and count, so the row stays one line.
  const compact = tabs.length > 3;
  const open = tabs.find((tab) => tab.kind === selected) ?? null;
  const select = (kind: LocalControlKind | null) => {
    if (open?.kind === "goals" && kind !== "goals" && focusedGoal !== undefined)
      void navigate({
        to: ".",
        search: ({ focusGoal: _dismissed, ...search }) => search,
        replace: true,
      });
    if (kind === null) {
      setSelected(null);
      return;
    }
    // Opening hands the area the keyboard, unless its list already took it.
    flushSync(() => setSelected(kind));
    const area = document.getElementById(areaId);
    if (area !== null && !area.contains(document.activeElement))
      area.focus({ preventScroll: true });
  };
  // Closing hands focus back to the button, so the same key reopens it.
  const close = () => {
    if (open !== null) buttons.current.get(open.kind)?.focus();
    select(null);
  };
  return (
    // Escape from a button closes the open area too, as from inside it; the area's own handler runs
    // first and marks the event handled.
    <div
      data-composer-local-controls
      className="@container mb-1.5 flex flex-col gap-1.5"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || open === null) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        close();
      }}
    >
      {open === null ? null : (
        // Keyed by kind, so each kind's list takes focus as it opens, and Goals by its revealed goal,
        // so a new reveal opens on that goal.
        <LocalArea
          key={open.kind === "goals" ? `goals:${focusedGoal ?? ""}` : open.kind}
          id={areaId}
          kind={open.kind}
          waiting={waiting}
          goals={goals}
          onClose={close}
        />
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
            title={compact ? tab.label : undefined}
            onClick={() => select(open?.kind === tab.kind ? null : tab.kind)}
          >
            {TAB_ICON[tab.kind]}
            <span className={cn(compact && "hidden @min-[30rem]:inline")}>{tab.label}</span>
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
            unlisted={summary?.unlistedBy.answers ?? 0}
            hasQuestions={false}
            answerRows={waiting.answerRows}
            seeMoreIn="answers"
          />
        </ComposerLocalArea>
      );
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
            unlisted={summary?.unlistedBy.tasks ?? 0}
            hasQuestions={false}
            seeMoreIn="checklist"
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
        groups={waiting.groups.filter((group) => group.kind === "question")}
        workspace={workspace}
        unlisted={summary?.unlistedBy.questions ?? 0}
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
