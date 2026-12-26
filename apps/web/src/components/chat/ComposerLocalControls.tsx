import { useAtomValue } from "@effect/atom-react";
import type { CommentView } from "@weave/client-runtime/comments";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import {
  AuthOrchestrationReadScope,
  type MessageFollowUp,
  type ScopedThreadRef,
  type ThreadQuestion,
} from "@weave/contracts";
import {
  CalendarClockIcon,
  FlagIcon,
  HistoryIcon,
  HourglassIcon,
  RefreshCwIcon,
  TargetIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { useWorkspaceMutationRefresh } from "../../hooks/useWorkspaceMutationRefresh";
import { useEnvironmentScope } from "../../state/session";
import { useQuietThreadShell } from "../../state/entities";
import {
  useSaveQuestionDraft,
  useThreadQuestionsWorkspace,
  waitingCardsEnvironmentIdsAtom,
} from "../../state/threadQuestions";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { ThreadFlagList } from "../flags/GoalFlagList";
import { ThreadGoalsArea, useThreadGoals, type ThreadGoals } from "../initiative/GoalsStrip";
import { openThreadQuestions } from "../questions/openThreadQuestions";
import { QuestionSnoozeLabel } from "../questions/QuestionSnoozeLabel";
import { WAITING_TABS, type WaitingTab } from "../questions/waitingTool.logic";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { ComposerMarksList, useActiveMarks } from "../reviews/FollowUps";
import { Button } from "../ui/button";
import { Toggle } from "../ui/toggle";
import type { ThreadWaiting } from "../waiting/useThreadWaiting";
import { WaitingItemsList } from "../waiting/WaitingItemsList";
import { WAITING_KIND_ICON, WaitingAnswerIcon } from "../waiting/waitingKindIcon";
import {
  actionableWaitingGroups,
  collaborationHistory,
  earlierQuestions,
  localControlTabs,
  trackedAnswerCountLabel,
} from "../waiting/waitingStrip.logic";
import { cn } from "~/lib/utils";
import { CommentUpdates, useCommentUpdates } from "./comments/CommentUpdates";
import {
  ComposerStashBadge,
  composerLocalControlLabelClass,
  type ComposerStashBadgeProps,
} from "./ComposerStashBadge";
import { ComposerLocalArea } from "./ComposerLocalArea";
import {
  dropComposerLocalArea,
  revealComposerLocalArea,
  setComposerQuickLookExpanded,
  setComposerQuickLookHistory,
  setComposerQuickLookOutlet,
  useComposerLocalArea,
  useComposerQuickLookHistory,
  type QuickLookKind,
} from "./composerLocalAreaState";

import {
  ScheduledMessagesControl,
  useThreadScheduledMessages,
  type ScheduledMessageEdit,
} from "./ScheduledMessagesControl";

const TAB_ICON = {
  questions: <WAITING_KIND_ICON.question />,
  updates: <RefreshCwIcon />,
  goals: <TargetIcon />,
  answers: <WaitingAnswerIcon />,
  tasks: <WAITING_KIND_ICON.task />,
  marks: <FlagIcon />,
  scheduled: <CalendarClockIcon />,
};

/** The kinds this row renders itself; the row below the composer renders the others here. */
const LOCAL_KINDS: ReadonlyArray<QuickLookKind> = [
  "questions",
  "updates",
  "answers",
  "tasks",
  "marks",
  "scheduled",
  "goals",
  "collaboration",
];

interface LocalControlsProps {
  readonly threadRef: ScopedThreadRef;
  readonly waiting: ThreadWaiting | null;
  readonly commentsEnabled?: boolean;
  readonly navigation?: ReactNode;
  readonly stash?: ComposerStashBadgeProps;
  readonly scheduledEdit?: ScheduledMessageEdit;
  /** While the composer holds the agent's question, its Questions button steps aside. */
  readonly stepAside?: boolean;
}

/** Thread items and timeline controls share one row under the quick-look outlet. */
export function ComposerLocalControls(props: LocalControlsProps) {
  return <LocalControls key={scopedThreadKey(props.threadRef)} {...props} />;
}

function LocalControls({
  threadRef,
  waiting,
  commentsEnabled = false,
  navigation,
  stash,
  scheduledEdit,
  stepAside = false,
}: LocalControlsProps) {
  const scheduledMessages = useThreadScheduledMessages(threadRef);
  const scheduledCount = scheduledMessages.length;
  const goals = useThreadGoals(threadRef);
  const focusedGoal = goals?.kind === "lead" ? goals.focusedGoal : undefined;
  const marks = useActiveMarks(threadRef);
  const updates = useCommentUpdates(commentsEnabled ? threadRef : null);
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
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the open quick look lives in a store the row below the composer shares, so leaving the thread closes it rather than reopening it on return, unless the user pinned it
  useEffect(() => () => dropComposerLocalArea(threadRef, { keepPinned: true }), [threadRef]);
  const waitingTabs = localControlTabs({ summary: waiting?.summary ?? null, marks: marks.length });
  const goalCount = goals?.kind === "lead" ? goals.goals.length : goals === null ? 0 : 1;
  const tabs = [
    ...(stepAside ? [] : waitingTabs.filter((tab) => tab.kind === "questions")),
    ...(updates.length === 0
      ? []
      : [
          {
            kind: "updates" as const,
            label: "Updates",
            count: updates.length,
            spoken: `${updates.length} ${updates.length === 1 ? "update" : "updates"}`,
          },
        ]),
    ...(goals === null
      ? []
      : [
          {
            kind: "goals" as const,
            label: "Goals",
            count: goalCount,
            spoken: `${goalCount} ${goalCount === 1 ? "goal" : "goals"}`,
          },
        ]),
    ...waitingTabs.filter((tab) => tab.kind !== "questions"),
    ...(scheduledCount === 0
      ? []
      : [
          {
            kind: "scheduled" as const,
            label: "Scheduled",
            count: scheduledCount,
            spoken: `${scheduledCount} scheduled ${scheduledCount === 1 ? "message" : "messages"}`,
          },
        ]),
  ];
  const available = (kind: QuickLookKind) =>
    kind === "collaboration" || tabs.some((tab) => tab.kind === kind);
  const local = open !== null && LOCAL_KINDS.includes(open.kind) ? open : null;
  const shown = local !== null && available(local.kind) ? local : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the open quick look lives in a shared store; a kind whose content left is closed there, so it stays closed when the content returns
  useEffect(() => {
    if (local !== null && shown === null) dropComposerLocalArea(threadRef);
  }, [local, shown, threadRef]);
  const showStash = stash !== undefined && stash.count > 0;
  const chipCount = tabs.length + Number(showStash);
  const compact = chipCount + Number(navigation !== undefined) > 3;
  return (
    // Escape from a button restores or closes the open quick look too, as from inside it; the quick
    // look's own handler runs first and marks the event handled.
    <div
      data-composer-local-controls
      className="flex flex-col gap-1.5 has-[>*:not(:empty)]:mb-1.5"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || open === null) return;
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        if (open.expanded) setComposerQuickLookExpanded(threadRef, false);
        else close();
      }}
    >
      {/* The row below the composer renders its quick looks into this element. */}
      <div
        ref={outletRef}
        data-composer-quick-look-outlet
        className="relative flex flex-col empty:hidden"
      >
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
            updates={updates}
            marks={marks}
            scheduledMessages={scheduledMessages}
            scheduledEdit={scheduledEdit}
          />
        )}
      </div>
      {chipCount === 0 && navigation === undefined ? null : (
        <div className="@container flex min-w-0 items-center justify-between gap-1">
          {chipCount === 0 ? null : (
            <ComposerLocalControlRow>
              {/* First, so a narrow row never cuts it off. The open quick look has its own. */}
              {waiting === null ||
              stepAside ||
              shown?.kind === "questions" ||
              shown?.kind === "collaboration" ? null : (
                <AnswerDraftedButton waiting={waiting} byComposer />
              )}
              {tabs.map((tab) => (
                <Button
                  key={tab.kind}
                  size="xs"
                  variant="glass"
                  aria-expanded={shown?.kind === tab.kind}
                  aria-controls={shown?.kind === tab.kind ? areaId : undefined}
                  aria-label={`${tab.label}: ${tab.spoken}`}
                  data-selected={shown?.kind === tab.kind || undefined}
                  title={tab.label}
                  onClick={(event) => {
                    stash?.onClose();
                    toggle(tab.kind, event.currentTarget);
                  }}
                >
                  {TAB_ICON[tab.kind]}
                  <span className={composerLocalControlLabelClass(compact)}>{tab.label}</span>
                  <span className="font-semibold tabular-nums">{tab.count}</span>
                </Button>
              ))}
              {showStash && <ComposerStashBadge {...stash} compact={compact} />}
            </ComposerLocalControlRow>
          )}
          {navigation}
        </div>
      )}
    </div>
  );
}

export function ComposerLocalControlRow({ children }: { children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label="This thread's items"
      className="flex min-w-0 gap-1 overflow-x-auto px-0.5 py-0.5 [scrollbar-width:none]"
    >
      {children}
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
  updates,
  marks,
  scheduledMessages,
  scheduledEdit,
}: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly kind: QuickLookKind;
  readonly tab: string | null;
  readonly waiting: ThreadWaiting | null;
  readonly goals: ThreadGoals | null;
  readonly updates: ReadonlyArray<CommentView>;
  readonly marks: ReadonlyArray<MessageFollowUp>;
  readonly scheduledMessages: ReturnType<typeof useThreadScheduledMessages>;
  readonly scheduledEdit: ScheduledMessageEdit | undefined;
}) {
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
          onOpenInPanel={() => openThreadQuestions(threadRef, false, { tab: "questions" })}
        >
          <QuestionsList waiting={waiting} />
        </ComposerLocalArea>
      );
    case "updates":
      return (
        <ComposerLocalArea
          threadRef={threadRef}
          id={id}
          label="Updates"
          regionLabel="Updates in this thread"
          icon={TAB_ICON.updates}
        >
          <CommentUpdates threadRef={threadRef} updates={updates} />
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
          onOpenInPanel={() => openThreadQuestions(threadRef, false, { tab: "answers" })}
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
          onOpenInPanel={() => openThreadQuestions(threadRef, false, { tab: "tasks" })}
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
    case "scheduled":
      return (
        <ComposerLocalArea
          threadRef={threadRef}
          id={id}
          label="Scheduled"
          regionLabel="Scheduled messages in this thread"
          icon={TAB_ICON.scheduled}
        >
          <ScheduledMessagesControl
            threadRef={threadRef}
            messages={scheduledMessages}
            edit={scheduledEdit}
          />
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
 * flagged here. Every tab counts what waits now, zero included; history is opt-in per thread and
 * never adds to a count. The panel opens on the same tab.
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
  // Everything here follows the waiting-cards setting, as in the Collaboration panel.
  const shown = useAtomValue(waitingCardsEnvironmentIdsAtom).includes(threadRef.environmentId);
  const flags = shown ? (shell?.waitingFlags ?? []) : [];
  const history = useComposerQuickLookHistory(threadRef);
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
  const showQuestions = current === "questions" && shown && history;
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const { workspace, error, refresh } = useThreadQuestionsWorkspace(threadRef, showQuestions);
  // The waiting strip owns refreshes only while the shell has waiting counts.
  useWorkspaceMutationRefresh({
    enabled: showQuestions && canRead && shell?.waitingCounts === undefined,
    resourceKey: scopedThreadKey(threadRef),
    mutationId: shell?.latestRun ? `${shell.latestRun.runId}:${shell.latestRun.status}` : null,
    refresh,
  });
  const notice = !showQuestions
    ? null
    : !canRead
      ? "Question history is unavailable on this connection."
      : error
        ? workspace
          ? "Could not refresh earlier questions."
          : "Could not load earlier questions."
        : workspace
          ? null
          : "Loading earlier questions…";
  const earlier =
    current === "flags" || !shown || !history || (showQuestions && !canRead)
      ? []
      : current === "questions" && workspace
        ? earlierQuestions(workspace.questions)
        : collaborationHistory(current, shell?.waiting, shell?.waitingAnswers);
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
              {/* Flags hold up no agent, and zero asks nothing, so those counts stay quiet. */}
              <span
                className={cn(
                  "ms-1 tabular-nums",
                  value === "flags" || count(value) === 0
                    ? "text-muted-foreground"
                    : "font-semibold",
                )}
              >
                {count(value)}
              </span>
            </>
          ),
        })),
        trailing:
          shown && current !== "flags" ? (
            <div className="ms-auto shrink-0">
              <Toggle
                variant="pill"
                size="segmented"
                pressed={history}
                onPressedChange={(pressed) => setComposerQuickLookHistory(threadRef, pressed)}
              >
                <HistoryIcon aria-hidden />
                History
              </Toggle>
            </div>
          ) : null,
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
          {shown ? (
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
      ) : (
        <>
          {waiting === null || count(current) === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              Nothing in {COLLABORATION_TAB_LABEL[current].toLowerCase()} waits on you here.
            </p>
          ) : current === "questions" ? (
            <QuestionsList waiting={waiting} />
          ) : current === "answers" ? (
            <AnswersList waiting={waiting} />
          ) : (
            <TasksList waiting={waiting} />
          )}
          {history && shown ? (
            <CollaborationHistory
              label={`Earlier ${COLLABORATION_TAB_LABEL[current].toLowerCase()}`}
              rows={earlier}
              notice={notice}
              retry={showQuestions && canRead && error ? refresh : undefined}
            />
          ) : null}
        </>
      )}
    </ComposerLocalArea>
  );
}

/** What no longer waits here, under what does; read-only, since the panel holds each card. */
function CollaborationHistory({
  label,
  notice,
  retry,
  rows,
}: {
  readonly label: string;
  readonly rows: ReturnType<typeof collaborationHistory>;
  readonly notice: string | null;
  readonly retry: (() => void) | undefined;
}) {
  return (
    <section aria-label={label} className="px-2 py-1.5">
      <h3 className="text-xs font-semibold text-muted-foreground">
        Earlier{notice ? null : ` (${rows.length})`}
      </h3>
      {notice ? (
        <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
          <span role="status">{notice}</span>
          {retry ? (
            <Button variant="link" size="micro" onClick={retry}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
      {rows.length === 0 && !notice ? (
        <p className="py-1 text-xs text-muted-foreground">Nothing earlier in this thread.</p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="flex flex-col">
          {rows.map((row) => (
            <li key={row.key} className="flex min-w-0 items-baseline gap-1.5 py-1 text-sm">
              <span className="shrink-0 font-semibold tabular-nums text-muted-foreground">
                {row.ref}
              </span>
              <span className="min-w-0 flex-1 wrap-anywhere">{row.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {row.status}
                {row.snooze === undefined ? null : (
                  <>
                    {" · "}
                    <QuestionSnoozeLabel wake={row.snooze} />
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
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
      seeMoreIn="tasks"
    />
  );
}

/** What a drafted answer says, so a changed one can be told from the one already added. */
const draftedAnswerText = ({ answer }: Pick<ThreadQuestion, "answer">) =>
  JSON.stringify([answer?.chosenOptionIds, answer?.notes]);

/** Adds every drafted answer not yet in the composer to it. */
function AnswerDraftedButton({
  waiting,
  byComposer = false,
}: {
  readonly waiting: ThreadWaiting;
  /** Stands right above the message box, over the chat that scrolls behind it. */
  readonly byComposer?: boolean;
}) {
  const { threadRef, workspace } = waiting;
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const [adding, setAdding] = useState(false);
  // An answer leaves the composer when it is sent, seconds before the workspace says so, or when
  // the user takes it out. Either way it is not offered again until it changes.
  const [added, setAdded] = useState<ReadonlyMap<string, string>>(() => new Map());
  const drafted = workspace?.questions.filter(threadQuestionHasDraft) ?? [];
  const unrecorded = drafted.filter(
    (question) =>
      inComposer.has(question.id) && added.get(question.id) !== draftedAnswerText(question),
  );
  if (unrecorded.length > 0)
    setAdded(
      new Map([
        ...added,
        ...unrecorded.map((question) => [question.id, draftedAnswerText(question)] as const),
      ]),
    );
  const toAdd = drafted.filter(
    (question) =>
      !inComposer.has(question.id) && added.get(question.id) !== draftedAnswerText(question),
  );
  // A message that left without these answers makes the button stand out until they change.
  const sentAt = useQuietThreadShell(threadRef)?.latestUserAuthoredMessageAt ?? null;
  const [sent, setSent] = useState({ at: sentAt, without: 0 });
  if (sent.at !== sentAt) setSent({ at: sentAt, without: sent.at === null ? 0 : toAdd.length });
  if (toAdd.length === 0) return null;
  const leftBehind = byComposer && sent.without === toAdd.length;
  const addDrafted = async () => {
    setAdding(true);
    await addDraftedAnswersToComposer({
      threadRef,
      workspace,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
      only: new Set(toAdd.map(({ id }) => id)),
    });
    setAdding(false);
  };
  return (
    <Button
      size="xs"
      variant={leftBehind ? "default" : byComposer ? "glass" : "outline"}
      disabled={adding}
      onClick={() => void addDrafted()}
    >
      {toAdd.length === 1 ? "Add 1 answer to message" : `Add ${toAdd.length} answers to message`}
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
