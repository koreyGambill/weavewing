import { Tabs } from "@base-ui/react/tabs";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadQuestionHasDraft,
  threadQuestionReplaced,
} from "@weave/client-runtime/state/thread-questions";
import {
  threadQuestionAnswerable,
  type ScopedThreadRef,
  type ThreadDesignGroup,
  type ThreadQuestion,
  type ThreadQuestionSentNote,
  type ThreadWorkspace,
} from "@weave/contracts";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, ThumbsUpIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useSaveQuestionDraft } from "../../state/threadQuestions";
import ChatMarkdown from "../ChatMarkdown";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  designChoicePicked,
  designDefaultOptionId,
  designOptions,
  designStartIndex,
  designStep,
  designToggledPick,
} from "./designGroup.logic";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "./questionComposer";
import { questionDraftWriter } from "./questionDraftWriter";
import { CardAge, HelpButton, ThreadCard, ThreadCardHeading } from "./ThreadCardShell";
import { ThreadQuestionCard, type QuestionOptionsSlot } from "./ThreadQuestionCard";

// A mock reports its own height once loaded; this is what it takes until then.
const MOCK_INITIAL_HEIGHT = 360;

/**
 * A design group: the agent's title and summary, then one choice at a time with a stepper. Each
 * choice is its own question card, whose options show as tabs with the option's mock, so picks,
 * notes and Answer work as they do on any question. Nothing is sent from here: Answer puts the
 * drafted picks in the composer.
 */
export function DesignGroupCard({
  threadRef,
  workspace,
  group,
  questions,
  sentNotes,
  inTimeline = false,
  actions,
  onQueued,
  elsewhereTitle = null,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly workspace: ThreadWorkspace;
  readonly group: ThreadDesignGroup;
  /** The group's current choices, in the order the agent asked them. */
  readonly questions: ReadonlyArray<ThreadQuestion>;
  readonly sentNotes: ReadonlyArray<ThreadQuestionSentNote>;
  readonly inTimeline?: boolean;
  /** Extra header controls, such as the Waiting view's Open in thread. */
  readonly actions?: ReactNode;
  /** Called once answers are in the composer; `announced` when the card already said where. */
  readonly onQueued?: (announced?: boolean) => void;
  /** The composer's thread when it is not on screen, so Answer all says where the answers went. */
  readonly elsewhereTitle?: string | null;
}) {
  const [stepIndex, setStepIndex] = useState(() => designStartIndex(questions));
  const [viewed, setViewed] = useState<Readonly<Record<string, string>>>({});
  const [adding, setAdding] = useState(false);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  const step = designStep(questions.length, stepIndex);
  const current = questions[step.index];
  const waiting = questions.some((question) => threadQuestionAnswerable(question));
  const toAdd = questions.filter(
    (question) => threadQuestionHasDraft(question) && !inComposer.has(question.id),
  ).length;

  const answerAll = async () => {
    setAdding(true);
    const added = await addDraftedAnswersToComposer({
      threadRef,
      workspace,
      writer: questionDraftWriter(scopedThreadKey(threadRef)),
      saveDraft,
      only: new Set(questions.map((question) => question.id)),
      elsewhereTitle,
    });
    setAdding(false);
    if (added) onQueued?.(true);
  };

  const renderOptions = (slot: QuestionOptionsSlot) =>
    current === undefined ? null : (
      <DesignOptionTabs
        question={current}
        threadRef={threadRef}
        viewedId={viewed[current.id] ?? designDefaultOptionId(current)}
        onView={(optionId) => setViewed((previous) => ({ ...previous, [current.id]: optionId }))}
        {...slot}
      />
    );

  return (
    <ThreadCard
      id={undefined}
      label={`${group.id}: ${group.title}`}
      waiting={waiting}
      heading={<ThreadCardHeading refLabel={group.id} title={group.title} editable={waiting} />}
      controls={
        <>
          {actions}
          <CardAge since={group.createdAt} verb="Asked" />
          {waiting ? (
            <HelpButton
              help={
                toAdd > 0
                  ? "Put your picks and notes for every choice in the composer. They go with your next message."
                  : "Pick an option or write a note on a choice first."
              }
              variant={toAdd > 0 && !adding ? "default" : "contrast-outline"}
              disabled={adding || toAdd === 0}
              aria-label={`Answer ${group.id}`}
              onClick={() => void answerAll()}
            >
              Answer all
            </HelpButton>
          ) : null}
        </>
      }
    >
      {group.summary.trim() ? (
        <div className="text-sm text-muted-foreground">
          <ChatMarkdown text={group.summary} cwd={undefined} threadRef={threadRef} />
        </div>
      ) : null}
      {questions.length > 1 ? (
        <nav aria-label={`Choices in ${group.id}`} className="flex flex-wrap items-center gap-1">
          <Button
            size="icon-xs"
            variant="contrast-outline"
            aria-label="Previous choice"
            disabled={step.previous === null}
            onClick={() => step.previous !== null && setStepIndex(step.previous)}
          >
            <ChevronLeftIcon />
          </Button>
          <span aria-live="polite" className="px-1 text-xs tabular-nums text-muted-foreground">
            Choice {step.label}
          </span>
          <Button
            size="icon-xs"
            variant="contrast-outline"
            aria-label="Next choice"
            disabled={step.next === null}
            onClick={() => step.next !== null && setStepIndex(step.next)}
          >
            <ChevronRightIcon />
          </Button>
          <ol className="flex flex-wrap gap-1 ps-1">
            {questions.map((question, index) => {
              const picked = designChoicePicked(question);
              return (
                <li key={question.id}>
                  <Button
                    size="xs"
                    variant={index === step.index ? "secondary" : "ghost"}
                    aria-current={index === step.index ? "step" : undefined}
                    aria-label={`Choice ${index + 1}: ${question.prompt}${picked ? ", picked" : ""}`}
                    onClick={() => setStepIndex(index)}
                  >
                    <span className="tabular-nums">{index + 1}</span>
                    {picked ? <CheckIcon aria-hidden /> : null}
                  </Button>
                </li>
              );
            })}
          </ol>
        </nav>
      ) : null}
      {current === undefined ? null : (
        <ThreadQuestionCard
          key={current.id}
          question={current}
          threadRef={threadRef}
          replaces={threadQuestionReplaced(workspace.questions, current.id)}
          sentNotes={sentNotes.filter((entry) => entry.questionId === current.id)}
          inTimeline={inTimeline}
          renderOptions={renderOptions}
          {...(onQueued === undefined ? {} : { onQueued })}
        />
      )}
    </ThreadCard>
  );
}

/**
 * A choice's options as tabs. The shown option says what it is, what it costs and why, and
 * shows its mock; its Pick button is the choice's pick, one option or several as the choice asks.
 */
function DesignOptionTabs({
  question,
  threadRef,
  viewedId,
  onView,
  chosenOptionIds,
  disabled,
  onChoose,
}: QuestionOptionsSlot & {
  readonly question: ThreadQuestion;
  readonly threadRef: ScopedThreadRef;
  readonly viewedId: string | null;
  readonly onView: (optionId: string) => void;
}) {
  const options = designOptions(question);
  const shown = options.find((option) => option.id === viewedId) ?? options[0];
  if (shown === undefined) return null;
  const picked = chosenOptionIds.includes(shown.id);
  return (
    <Tabs.Root
      value={shown.id}
      onValueChange={(value) => onView(String(value))}
      className="min-w-0 space-y-1.5"
    >
      <Tabs.List aria-label={`Options for ${question.id}`} className="flex flex-wrap gap-0.5">
        {options.map((option) => (
          <Tabs.Tab
            key={option.id}
            value={option.id}
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-accent data-active:text-foreground pointer-coarse:min-h-8"
          >
            {option.title}
            {option.recommended ? (
              <ThumbsUpIcon aria-label="recommended" className="size-3 text-info-foreground" />
            ) : null}
            {chosenOptionIds.includes(option.id) ? (
              <CheckIcon aria-label="picked" className="size-3.5 text-primary" />
            ) : null}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <Tabs.Panel value={shown.id} className="min-w-0 space-y-1.5 outline-none">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium">{shown.title}</span>
          {shown.recommended ? (
            <Badge variant="info-outline" size="sm">
              Recommended
            </Badge>
          ) : null}
          {shown.marks.map((mark) => (
            <Badge key={mark} variant="outline" size="sm">
              {mark}
            </Badge>
          ))}
          <span className="ms-auto">
            <HelpButton
              help={
                picked
                  ? "Take this pick back. Your note stays."
                  : question.multiSelect
                    ? "Add this option to your picks for this choice."
                    : "Pick this option for this choice."
              }
              variant={picked ? "default" : "contrast-outline"}
              aria-pressed={picked}
              aria-label={`Pick ${shown.title}`}
              disabled={disabled}
              onClick={() =>
                onChoose(designToggledPick(chosenOptionIds, shown.id, question.multiSelect))
              }
            >
              {picked ? "Picked" : "Pick"}
            </HelpButton>
          </span>
        </div>
        {shown.what ? <p className="text-sm text-muted-foreground">{shown.what}</p> : null}
        {shown.cost !== null || shown.why !== null ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
            {shown.cost !== null ? (
              <>
                <dt className="text-muted-foreground">Cost</dt>
                <dd className="min-w-0 wrap-break-word">{shown.cost}</dd>
              </>
            ) : null}
            {shown.why !== null ? (
              <>
                <dt className="text-muted-foreground">Why</dt>
                <dd className="min-w-0 wrap-break-word">{shown.why}</dd>
              </>
            ) : null}
          </dl>
        ) : null}
        {shown.mockAttachmentId !== null ? (
          <div className="overflow-hidden rounded-md border border-border">
            <HtmlRenderFrame
              key={shown.mockAttachmentId}
              environmentId={threadRef.environmentId}
              threadRef={threadRef}
              htmlRender={{
                attachmentId: shown.mockAttachmentId,
                title: `Mock: ${shown.title}`,
                height: MOCK_INITIAL_HEIGHT,
              }}
            />
          </div>
        ) : null}
      </Tabs.Panel>
    </Tabs.Root>
  );
}
