import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadQuestionHasDraft,
  threadQuestionStatus,
} from "@weave/client-runtime/state/thread-questions";
import {
  threadDesignGroup,
  type Decision,
  type ScopedThreadRef,
  type ThreadWorkspace,
  type TrackedAnswerWaitingRow,
  type WaitingItemKind,
  type WaitingItemSummary,
} from "@weave/contracts";
import { useState } from "react";
import { openTrackedAnswersSection } from "../answers/AnswersSection";
import { WaitingAnswerRows } from "../answers/WaitingAnswerRows";
import { WaitingDecisionRows, WaitingProposalRow } from "./WaitingDecisionRows";

import { cn } from "~/lib/utils";
import { threadTaskUpdate, useSaveQuestionDraft } from "../../state/threadQuestions";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { useUserTurnAges } from "../../state/userTurnAges";
import { turnAgeOf } from "../../state/userTurnAges.logic";
import { TaskStatusBadge } from "../tasks/TaskStatusBadge";
import {
  addDraftedAnswersToComposer,
  addQuestionResponseToComposer,
  removeQuestionAnswerFromComposer,
  useQuestionsInComposer,
} from "../questions/questionComposer";
import { questionDraftWriter } from "../questions/questionDraftWriter";
import { revealQuestionInChat, revealTaskInChat } from "../questions/questionReveal";
import { QuestionStatusBadge } from "../questions/QuestionStatusBadge";
import { HelpButton } from "../questions/ThreadCardShell";
import { Button } from "../ui/button";
import { removeWaitingItemDiscuss, useWaitingItemsInComposer } from "./waitingItemComposer";
import { keepFocusInList } from "./keepFocusInList";
import { WAITING_KIND_ICON } from "./waitingKindIcon";
import { TurnAgeLabel, TURN_AGE_ROW_SLOT } from "./TurnAgeLabel";
import type { WaitingDisplayItem } from "@weave/client-runtime/design-groups";
import { WAITING_KIND_HEADING } from "./waitingStrip.logic";
import { openWaitingTile } from "../questions/openThreadQuestions";

// Module-level, so React calls it once as the list opens and never refocuses it on a render.
// Opening the list hands it the keyboard, so Tab walks its rows.
const focusOnOpen = (element: HTMLDivElement | null) => element?.focus({ preventScroll: true });

/**
 * The waiting items above the composer, grouped by kind. A row's title shows its card in the
 * chat, or the Checklist view for a task; its button is that kind's one-click answer. Under 600 px
 * a row keeps only its title and answer.
 */
export function WaitingItemsList({
  threadRef,
  groups,
  workspace,
  unlisted,
  hasQuestions,
  answerRows,
  decisions = [],
  decisionCount,
  proposals = 0,
  label = "Waiting",
  headings = true,
  seeMoreIn,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly groups: ReadonlyArray<{
    readonly kind: WaitingItemKind;
    readonly items: ReadonlyArray<WaitingDisplayItem>;
  }>;
  readonly workspace: ThreadWorkspace | null;
  /** Items still waiting that the capped rows leave out. */
  readonly unlisted: number;
  readonly hasQuestions: boolean;
  readonly answerRows?: ReadonlyArray<TrackedAnswerWaitingRow> | undefined;
  /** Decisions awaiting confirmation, which the Decisions panel settles. */
  readonly decisions?: ReadonlyArray<Decision>;
  /** The thread's exact count of decisions awaiting confirmation, listed or not. */
  readonly decisionCount?: number;
  /** Thread-record proposals awaiting review. */
  readonly proposals?: number;
  readonly label?: string;
  /** Off where a surrounding title already names the only kind listed. */
  readonly headings?: boolean;
  /** The one place that lists what the capped rows leave out, where only one kind is listed. */
  readonly seeMoreIn?: "questions" | "answers" | "checklist";
}) {
  const sidebar = useThreadContextSidebarStore.getState;
  const seeQuestions = seeMoreIn === undefined ? hasQuestions : seeMoreIn === "questions";
  const turnAges = useUserTurnAges(
    [
      ...groups.flatMap((group) => group.items.map((item) => item.since)),
      ...(answerRows ?? []).map((row) => row.since),
      ...decisions.map((decision) => decision.createdAt),
    ].map((at) => ({ thread: threadRef, at })),
  );
  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={-1}
      ref={focusOnOpen}
      className="@container max-h-[min(18rem,40vh)] space-y-1.5 overflow-y-auto rounded-md outline-none"
    >
      {groups.map((group) => (
        <section key={group.kind} aria-label={WAITING_KIND_HEADING[group.kind]}>
          {headings ? (
            <h4 className="px-2 pb-0.5 text-xs font-medium text-muted-foreground">
              {WAITING_KIND_HEADING[group.kind]}
            </h4>
          ) : null}
          <ul className="space-y-0.5">
            {group.items.map((item) => (
              <WaitingItemRow
                key={`${item.kind}:${item.key}`}
                threadRef={threadRef}
                item={item}
                workspace={workspace}
                turns={turnAgeOf(turnAges, threadRef, item.since)}
              />
            ))}
          </ul>
        </section>
      ))}
      <WaitingDecisionRows
        threadRef={threadRef}
        decisions={decisions}
        count={decisionCount ?? decisions.length}
        heading={headings}
        turnAges={turnAges}
      />
      <WaitingProposalRow threadRef={threadRef} count={proposals} />
      {answerRows?.length ? (
        <WaitingAnswerRows
          threadRef={threadRef}
          rows={answerRows}
          heading={headings}
          turnAges={turnAges}
        />
      ) : null}
      {unlisted > 0 ? (
        <p className="flex flex-wrap items-center gap-x-1 px-2 pb-1 text-xs text-muted-foreground">
          <span>{unlisted} more not listed here. See them in</span>
          {seeQuestions ? (
            <Button variant="link" size="micro" onClick={() => openWaitingTile(threadRef)}>
              Questions
            </Button>
          ) : null}
          {seeMoreIn === "answers" ? (
            // Checklist lists every tracked answer, owed ones too; Waiting lists only those to read.
            <Button
              variant="link"
              size="micro"
              onClick={() => openTrackedAnswersSection(threadRef)}
            >
              Answers
            </Button>
          ) : null}
          {seeMoreIn === undefined || seeMoreIn === "checklist" ? (
            <Button
              variant="link"
              size="micro"
              onClick={() => sidebar().show("checklist", { thread: threadRef })}
            >
              Checklist
            </Button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

function WaitingItemRow({
  threadRef,
  item,
  workspace,
  turns,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly item: WaitingDisplayItem;
  readonly workspace: ThreadWorkspace | null;
  /** How many of the user's turns ago it was asked, or null while unknown. */
  readonly turns: number | null;
}) {
  const Icon = WAITING_KIND_ICON[item.kind];
  // A design group's row is named by the group, once the workspace says what it is.
  const title =
    item.members !== undefined && workspace !== null
      ? (threadDesignGroup(workspace, item.ref)?.group.title ?? item.title)
      : item.title;
  const threadKey = scopedThreadKey(threadRef);
  const show = () => {
    if (item.kind === "question")
      revealQuestionInChat(threadKey, item.key, () => openWaitingTile(threadRef));
    else
      revealTaskInChat(threadKey, item.ref, () =>
        useThreadContextSidebarStore.getState().show("checklist", { thread: threadRef }),
      );
  };
  return (
    <li
      data-waiting-row
      className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-accent"
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <button
        type="button"
        onClick={show}
        aria-label={`${item.ref}: ${title}`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span
          className={cn(
            "shrink-0 font-semibold tabular-nums",
            item.state === "open" ? "text-primary" : "text-muted-foreground",
          )}
        >
          {item.ref}
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </button>
      <TurnAgeLabel turns={turns} className={TURN_AGE_ROW_SLOT} />
      {item.members !== undefined ? (
        <DesignGroupRowControls threadRef={threadRef} item={item} workspace={workspace} />
      ) : item.kind === "question" ? (
        <QuestionRowControls threadRef={threadRef} item={item} workspace={workspace} />
      ) : (
        <TaskRowControls threadRef={threadRef} item={item} workspace={workspace} />
      )}
    </li>
  );
}

const badgeSlot = "hidden shrink-0 @[600px]:inline-flex";

/** A design group's one-click answer: every drafted choice of the group into the composer. */
function DesignGroupRowControls({
  threadRef,
  item,
  workspace,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly item: WaitingDisplayItem;
  readonly workspace: ThreadWorkspace | null;
}) {
  const inComposer = useQuestionsInComposer(threadRef);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const [busy, setBusy] = useState(false);
  // The listed rows are capped, so `members` can miss choices the workspace still has.
  const design = workspace === null ? undefined : threadDesignGroup(workspace, item.ref);
  const keys =
    design === undefined
      ? (item.members ?? [item]).map((member) => member.key)
      : design.questions.map((question) => question.id);
  const questions = (workspace?.questions ?? []).filter((question) => keys.includes(question.id));
  const toAdd = questions.filter(
    (question) => threadQuestionHasDraft(question) && !inComposer.has(question.id),
  ).length;
  const queued = keys.filter((key) => inComposer.get(key) === "answer");
  const cancel = toAdd === 0 && queued.length > 0;
  const answer = async () => {
    setBusy(true);
    await addDraftedAnswersToComposer({
      threadRef,
      workspace,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
      only: new Set(keys),
    });
    setBusy(false);
  };
  return (
    <HelpButton
      help={
        cancel
          ? "Take this design's answers out of the composer."
          : toAdd > 0
            ? "Put your drafted picks for this design in the composer. They go with your next message."
            : "Pick an option or write a note on the card first."
      }
      variant={toAdd > 0 && !busy ? "default" : "contrast-outline"}
      disabled={busy || (toAdd === 0 && !cancel)}
      aria-label={`${cancel ? "Cancel the answers to" : "Answer"} ${item.ref}`}
      onClick={() =>
        cancel
          ? queued.forEach((key) => removeQuestionAnswerFromComposer(threadRef, key))
          : void answer()
      }
    >
      {cancel ? "Cancel" : "Answer"}
    </HelpButton>
  );
}

function QuestionRowControls({
  threadRef,
  item,
  workspace,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly item: WaitingItemSummary;
  readonly workspace: ThreadWorkspace | null;
}) {
  const inComposer = useQuestionsInComposer(threadRef).get(item.key);
  const discussing = useWaitingItemsInComposer(threadRef, "question").has(item.key);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const [busy, setBusy] = useState(false);
  const question = workspace?.questions.find((entry) => entry.id === item.key);
  const hasDraft = question !== undefined && threadQuestionHasDraft(question);
  const answer = async () => {
    if (question === undefined || workspace === null) return;
    setBusy(true);
    const flushed = await questionDraftWriter(scopedThreadKey(threadRef)).flush(
      question.id,
      saveDraft,
    );
    setBusy(false);
    addQuestionResponseToComposer(threadRef, question, flushed);
  };
  const inMessage = inComposer === "answer" || discussing;
  return (
    <>
      {question === undefined ? null : (
        <span className={badgeSlot}>
          <QuestionStatusBadge
            status={threadQuestionStatus(
              question,
              inComposer === "answer" ? "answer" : discussing ? "discuss" : undefined,
            )}
          />
        </span>
      )}
      <HelpButton
        help={
          inMessage
            ? "Take this out of your message."
            : hasDraft
              ? "Put your draft in your message. A pick answers the question; a note alone keeps it open to discuss."
              : "Choose an option or write a note on the card first."
        }
        variant={!inMessage && hasDraft && !busy ? "default" : "contrast-outline"}
        disabled={busy || (!inMessage && !hasDraft)}
        aria-label={`${inMessage ? "Remove from message" : "Add to message"}: ${item.ref}`}
        onClick={() => {
          if (!inMessage) return void answer();
          removeQuestionAnswerFromComposer(threadRef, item.key);
          removeWaitingItemDiscuss(threadRef, "question", item.key);
        }}
      >
        {inMessage ? "Remove from message" : "Add to message"}
      </HelpButton>
    </>
  );
}

function TaskRowControls({
  threadRef,
  item,
  workspace,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly item: WaitingItemSummary;
  readonly workspace: ThreadWorkspace | null;
}) {
  const canAct = useAtomValue(threadTaskUpdate.permissionAtom(threadRef.environmentId));
  const update = useAtomCommand(threadTaskUpdate, { label: "Task" });
  const inComposer = useWaitingItemsInComposer(threadRef, "task").has(item.key);
  const [busy, setBusy] = useState(false);
  const done = async (from: HTMLElement) => {
    if (workspace === null) return;
    const restoreFocus = keepFocusInList(from);
    setBusy(true);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        expectedRevision: workspace.revision,
        changes: [{ id: item.key, state: "done" }],
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return;
    removeWaitingItemDiscuss(threadRef, "task", item.key);
    restoreFocus?.();
  };
  const usable = canAct && !busy && workspace !== null;
  return (
    <>
      <span className={badgeSlot}>
        <TaskStatusBadge
          status={inComposer ? "in-composer" : item.state === "discussing" ? "discussing" : "open"}
          note=""
        />
      </span>
      <HelpButton
        help="You did it. Nothing is sent to the agent."
        variant={usable ? "default" : "contrast-outline"}
        disabled={!usable}
        aria-label={`Done: ${item.ref}`}
        onClick={(event) => void done(event.currentTarget)}
      >
        Done
      </HelpButton>
    </>
  );
}
