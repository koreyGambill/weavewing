import { Tabs } from "@base-ui/react/tabs";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  questionCorrectionChains,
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
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns3Icon,
  ListIcon,
  ThumbsUpIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useSaveQuestionDraft } from "../../state/threadQuestions";
import ChatMarkdown from "../ChatMarkdown";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DiscoveryList, DiscoveryListRow } from "../ui/discovery-list";
import {
  type DesignOptionView,
  designChoicePicked,
  designDefaultOptionId,
  designOptions,
  designStartIndex,
  designStep,
  designToggledPick,
} from "@weave/client-runtime/design-groups";
import { addDraftedAnswersToComposer, useQuestionsInComposer } from "./questionComposer";
import { questionDraftWriter } from "./questionDraftWriter";
import { CardAge, HelpButton, ThreadCard, ThreadCardHeading } from "./ThreadCardShell";
import { ThreadQuestionCard, type QuestionOptionsSlot } from "./ThreadQuestionCard";
import { cn } from "~/lib/utils";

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
  focusRequest = null,
  inTimeline = false,
  actions,
  onQueued,
  openCorrectionSourceInThread,
  elsewhereTitle = null,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly workspace: ThreadWorkspace;
  readonly group: ThreadDesignGroup;
  /** The group's current choices, in the order the agent asked them. */
  readonly questions: ReadonlyArray<ThreadQuestion>;
  readonly sentNotes: ReadonlyArray<ThreadQuestionSentNote>;
  /** Each click on a tagged question creates a new request, even for the same choice. */
  readonly focusRequest?: { readonly questionId: string } | null;
  readonly inTimeline?: boolean;
  /** Extra header controls, such as the Waiting view's Open in thread. */
  readonly actions?: ReactNode;
  /** Called once answers are in the composer; `announced` when the card already said where. */
  readonly onQueued?: (announced?: boolean) => void;
  readonly openCorrectionSourceInThread?: (reveal: () => void) => void;
  /** The composer's thread when it is not on screen, so Answer all says where the answers went. */
  readonly elsewhereTitle?: string | null;
}) {
  const [stepIndex, setStepIndex] = useState(() => designStartIndex(questions));
  const [handled, setHandled] = useState<typeof focusRequest>(null);
  const [viewed, setViewed] = useState<Readonly<Record<string, string>>>({});
  const [comparing, setComparing] = useState(false);
  const [overview, setOverview] = useState(false);
  const [adding, setAdding] = useState(false);
  const saveDraft = useSaveQuestionDraft(threadRef);
  const inComposer = useQuestionsInComposer(threadRef);
  if (focusRequest && handled !== focusRequest) {
    const index = questions.findIndex((question) => question.id === focusRequest.questionId);
    if (index !== -1) {
      setHandled(focusRequest);
      setStepIndex(index);
      setOverview(false);
    }
  }
  const step = designStep(questions.length, stepIndex);
  const current = questions[step.index];
  const correction =
    current === undefined
      ? undefined
      : questionCorrectionChains(workspace.questions).get(current.id);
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

  const goTo = (index: number) => {
    setStepIndex(index);
    setOverview(false);
  };

  const renderOptions = (slot: QuestionOptionsSlot) =>
    current === undefined ? null : (
      <DesignOptionTabs
        question={current}
        questionRef={correction?.prior[0]?.id ?? current.id}
        threadRef={threadRef}
        viewedId={viewed[current.id] ?? designDefaultOptionId(current)}
        onView={(optionId) => {
          setViewed((previous) => ({ ...previous, [current.id]: optionId }));
          setComparing(false);
        }}
        comparing={comparing}
        onCompare={setComparing}
        {...slot}
      />
    );

  return (
    <ThreadCard
      id={undefined}
      label={`${group.id}: ${group.title}`}
      waiting={waiting}
      heading={
        <ThreadCardHeading
          refLabel={group.id}
          idFacts={{
            kind: "design",
            askedAt: group.createdAt,
            state: waiting ? "Waiting on you" : "Closed",
            questionIds: questions.map((question) => question.id),
          }}
          title={group.title}
          editable={waiting}
        />
      }
      meta={
        <>
          <CardAge since={group.createdAt} verb="Asked" />
          {actions}
        </>
      }
      controls={
        <>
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
            onClick={() => step.previous !== null && goTo(step.previous)}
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
            onClick={() => step.next !== null && goTo(step.next)}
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
                    onClick={() => goTo(index)}
                  >
                    <span className="tabular-nums">{index + 1}</span>
                    {picked ? <CheckIcon aria-hidden /> : null}
                  </Button>
                </li>
              );
            })}
          </ol>
          <span className="ms-auto">
            <HelpButton
              help={
                overview
                  ? "Back to one choice at a time."
                  : "See every choice and its pick in a list."
              }
              variant={overview ? "secondary" : "ghost"}
              aria-pressed={overview}
              onClick={() => setOverview(!overview)}
            >
              <ListIcon aria-hidden />
              All choices
            </HelpButton>
          </span>
        </nav>
      ) : null}
      {overview && questions.length > 1 ? (
        <DiscoveryList>
          {questions.map((question, index) => (
            <DesignChoiceRow
              key={question.id}
              question={question}
              threadRef={threadRef}
              onOpen={() => goTo(index)}
            />
          ))}
        </DiscoveryList>
      ) : current === undefined ? null : (
        <ThreadQuestionCard
          key={current.id}
          question={current}
          threadRef={threadRef}
          correction={correction}
          {...(openCorrectionSourceInThread === undefined ? {} : { openCorrectionSourceInThread })}
          replaces={threadQuestionReplaced(
            workspace.questions,
            correction?.prior[0]?.id ?? current.id,
          )}
          sentNotes={sentNotes}
          inTimeline={inTimeline}
          renderOptions={renderOptions}
          {...(onQueued === undefined ? {} : { onQueued })}
        />
      )}
    </ThreadCard>
  );
}

/** One choice in the overview: its question, its pick, and the picked option's mock in small. */
function DesignChoiceRow({
  question,
  threadRef,
  onOpen,
}: {
  readonly question: ThreadQuestion;
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: () => void;
}) {
  const chosen = question.answer?.chosenOptionIds ?? [];
  const picked = designOptions(question).filter((option) => chosen.includes(option.id));
  const mock = picked.find((option) => option.mockAttachmentId !== null);
  return (
    <DiscoveryListRow
      onClick={onOpen}
      icon={
        // Inert and click-through so the row stays one button and the mock is only a picture.
        <span
          inert
          aria-hidden
          className="pointer-events-none relative h-14 w-20 shrink-0 overflow-hidden rounded-md border border-border bg-muted"
        >
          {mock?.mockAttachmentId != null ? (
            <span className="absolute start-0 top-0 w-[400px] origin-top-left scale-20">
              <HtmlRenderFrame
                environmentId={threadRef.environmentId}
                threadRef={threadRef}
                htmlRender={{
                  attachmentId: mock.mockAttachmentId,
                  title: `Mock: ${mock.title}`,
                  height: MOCK_INITIAL_HEIGHT,
                }}
              />
            </span>
          ) : null}
        </span>
      }
      title={question.prompt}
      description={
        picked.length > 0 ? picked.map((option) => option.title).join(", ") : "Not picked"
      }
    />
  );
}

/**
 * A choice's options as tabs, or side by side while comparing. Each option says what it is, what
 * it costs and why, and shows its mock; its Pick button is the choice's pick, one option or several
 * as the choice asks. Compare is offered only when the card is wide enough for two columns.
 */
function DesignOptionTabs({
  question,
  questionRef,
  threadRef,
  viewedId,
  onView,
  comparing,
  onCompare,
  chosenOptionIds,
  disabled,
  onChoose,
}: QuestionOptionsSlot & {
  readonly question: ThreadQuestion;
  readonly questionRef: string;
  readonly threadRef: ScopedThreadRef;
  readonly viewedId: string | null;
  readonly onView: (optionId: string) => void;
  readonly comparing: boolean;
  readonly onCompare: (comparing: boolean) => void;
}) {
  const options = designOptions(question);
  const shown = options.find((option) => option.id === viewedId) ?? options[0];
  if (shown === undefined) return null;
  const compared = comparing && options.length > 1;
  const detail = (option: DesignOptionView) => (
    <DesignOptionDetail
      option={option}
      question={question}
      threadRef={threadRef}
      chosenOptionIds={chosenOptionIds}
      disabled={disabled}
      onChoose={onChoose}
    />
  );
  return (
    <Tabs.Root
      value={shown.id}
      onValueChange={(value) => onView(String(value))}
      className="@container/design-options min-w-0 space-y-1.5"
    >
      <div className="flex min-w-0 items-start gap-1">
        <Tabs.List
          aria-label={`Options for ${questionRef}`}
          className="flex min-w-0 flex-1 flex-wrap gap-0.5"
        >
          {options.map((option) => (
            <Tabs.Tab
              key={option.id}
              value={option.id}
              className={cn(
                "flex items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-8",
                !compared && "data-active:bg-accent data-active:text-foreground",
              )}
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
        {options.length > 1 ? (
          // Hidden below two columns' width, unless already comparing so there is a way back.
          <span className={compared ? "inline-flex" : "hidden @xl/design-options:inline-flex"}>
            <HelpButton
              help={
                compared ? "Show one option at a time." : "Show this choice's options side by side."
              }
              variant={compared ? "secondary" : "ghost"}
              aria-pressed={compared}
              onClick={() => onCompare(!compared)}
            >
              <Columns3Icon aria-hidden />
              Compare
            </HelpButton>
          </span>
        ) : null}
      </div>
      {compared ? (
        <ul
          aria-label={`Options for ${questionRef} side by side`}
          className="grid min-w-0 gap-3 @xl/design-options:grid-cols-2 @4xl/design-options:grid-cols-3"
        >
          {options.map((option) => (
            <li key={option.id} className="min-w-0 space-y-1.5">
              {detail(option)}
            </li>
          ))}
        </ul>
      ) : (
        <Tabs.Panel value={shown.id} className="min-w-0 space-y-1.5 outline-none">
          {detail(shown)}
        </Tabs.Panel>
      )}
    </Tabs.Root>
  );
}

/** One option's title, marks, Pick button, what, cost, why and mock. */
function DesignOptionDetail({
  option,
  question,
  threadRef,
  chosenOptionIds,
  disabled,
  onChoose,
}: QuestionOptionsSlot & {
  readonly option: DesignOptionView;
  readonly question: ThreadQuestion;
  readonly threadRef: ScopedThreadRef;
}) {
  const picked = chosenOptionIds.includes(option.id);
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="text-sm font-medium">{option.title}</span>
        {option.recommended ? (
          <Badge variant="info-outline" size="sm">
            Recommended
          </Badge>
        ) : null}
        {option.marks.map((mark) => (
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
            aria-label={`Pick ${option.title}`}
            disabled={disabled}
            onClick={() =>
              onChoose(designToggledPick(chosenOptionIds, option.id, question.multiSelect))
            }
          >
            {picked ? "Picked" : "Pick"}
          </HelpButton>
        </span>
      </div>
      {option.what ? <p className="text-sm text-muted-foreground">{option.what}</p> : null}
      {option.cost !== null || option.why !== null ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
          {option.cost !== null ? (
            <>
              <dt className="text-muted-foreground">Cost</dt>
              <dd className="min-w-0 wrap-break-word">{option.cost}</dd>
            </>
          ) : null}
          {option.why !== null ? (
            <>
              <dt className="text-muted-foreground">Why</dt>
              <dd className="min-w-0 wrap-break-word">{option.why}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {option.mockAttachmentId !== null ? (
        <div className="overflow-hidden rounded-md border border-border">
          <HtmlRenderFrame
            key={option.mockAttachmentId}
            environmentId={threadRef.environmentId}
            threadRef={threadRef}
            htmlRender={{
              attachmentId: option.mockAttachmentId,
              title: `Mock: ${option.title}`,
              height: MOCK_INITIAL_HEIGHT,
            }}
          />
        </div>
      ) : null}
    </>
  );
}
