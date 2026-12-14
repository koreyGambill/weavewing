import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  sentAnswerChosenOptionIds,
  threadQuestionNoteWithoutImageMarkers,
} from "@weave/client-runtime/state/thread-questions";
import {
  sentReferenceQuestionId,
  threadQuestionReferenceMode,
  type SentContextBlock,
  type SentContextSection,
} from "@weave/shared/sentContext";
import { ChevronDownIcon } from "lucide-react";
import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { waitingCardsEnvironmentIdsAtom } from "~/state/threadQuestions";
import { revealQuestionInChat } from "../questions/questionReveal";
import {
  SentQuestionOffer,
  SentQuestionStatus,
  useSentQuestion,
} from "../questions/SentQuestionDetails";
import { Button, InlineButton } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { findRevealRef } from "./markdownFindContext";
import { questionReferenceElementId } from "./questionReferences";
import { useQuestionReferenceMark } from "./questionReferenceReveal";
import { TimelineRowCtx } from "./timelineRowContext";
import { openWaitingTile } from "../questions/openThreadQuestions";
import { sentChipNoteImages } from "../questions/sentChipNoteImages";
import type { ChatImageAttachment } from "../../types";

interface SentContextExpansion {
  readonly messageId: string;
  readonly blocks: readonly SentContextBlock[];
  /** The message's images, which an opened answer shows where its note marks them. */
  readonly images: ReadonlyArray<ChatImageAttachment>;
  readonly onOpenImage: (image: ChatImageAttachment) => void;
  readonly expanded: ReadonlySet<string>;
  readonly panelIdPrefix: string;
  readonly setExpanded: (contextIds: ReadonlyArray<string>, open: boolean) => void;
}

const SentContextExpansionCtx = createContext<SentContextExpansion | null>(null);

const KIND_NAMES: Record<string, string> = {
  terminal: "Terminal output",
  element: "Browser element",
  "preview-annotation": "Preview annotation",
  "review-comment": "Review comment",
  response: "Replied-to response",
  thread: "Thread",
  "waiting-item": "Discussed item",
  "page-answer": "Page answer",
  goal: "Goal",
};

const kindName = (block: SentContextBlock) => KIND_NAMES[block.kind] ?? block.kind;

// An answer shows without a click; opening it, like opening a Discuss reference, shows the question.
const canExpand = (block: SentContextBlock) =>
  block.display === "expandable" || sentReferenceQuestionId(block.record) !== null;

/**
 * Which of a message's references are open. Kept per mounted message, never persisted, so a
 * message scrolled out of the list opens collapsed again.
 */
export function SentContextExpansionProvider(props: {
  messageId: string;
  blocks: readonly SentContextBlock[];
  images: ReadonlyArray<ChatImageAttachment>;
  onOpenImage: (image: ChatImageAttachment) => void;
  children: ReactNode;
}) {
  const panelIdPrefix = useId();
  const [state, setState] = useState<{ messageId: string; open: ReadonlySet<string> }>(() => ({
    messageId: props.messageId,
    open: new Set(),
  }));
  const open = state.messageId === props.messageId ? state.open : new Set<string>();
  const value: SentContextExpansion = {
    messageId: props.messageId,
    blocks: props.blocks,
    images: props.images,
    onOpenImage: props.onOpenImage,
    expanded: open,
    panelIdPrefix,
    setExpanded: (contextIds, next) =>
      setState((current) => {
        const ids = new Set(current.messageId === props.messageId ? current.open : []);
        for (const contextId of contextIds) {
          if (next) ids.add(contextId);
          else ids.delete(contextId);
        }
        return { messageId: props.messageId, open: ids };
      }),
  };
  return <SentContextExpansionCtx value={value}>{props.children}</SentContextExpansionCtx>;
}

const panelId = (expansion: SentContextExpansion, block: SentContextBlock) => {
  const questionId = sentReferenceQuestionId(block.record);
  return block.display === "open" && questionId !== null
    ? questionReferenceElementId(expansion.messageId, questionId)
    : `${expansion.panelIdPrefix}-${block.contextId}`;
};

/** The control beside a reference chip that opens what it sent under the message. */
export function SentContextExpandToggle(props: { contextId: string }) {
  const expansion = use(SentContextExpansionCtx);
  const block = expansion?.blocks.find(
    (candidate) => candidate.contextId === props.contextId && canExpand(candidate),
  );
  if (!expansion || !block) return null;
  const open = expansion.expanded.has(block.contextId);
  const questionId = sentReferenceQuestionId(block.record);
  const action =
    questionId === null
      ? `${open ? "Hide" : "Show"} what ${block.label} sent`
      : `${open ? "Hide" : "Show"} the full question ${questionId}`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={action}
            aria-expanded={open}
            aria-controls={open ? panelId(expansion, block) : undefined}
            data-scroll-anchor-ignore
            onClick={() => {
              expansion.setExpanded([block.contextId], !open);
            }}
          />
        }
      >
        <ChevronDownIcon
          className={cn("transition-transform duration-150", open && "rotate-180")}
        />
      </TooltipTrigger>
      <TooltipPopup side="top">{action}</TooltipPopup>
    </Tooltip>
  );
}

function SectionBody({ section }: { section: SentContextSection }) {
  return section.preformatted ? (
    <pre className="overflow-x-auto rounded-md bg-muted/60 px-2 py-1.5 font-mono text-xs leading-relaxed whitespace-pre">
      {section.text}
    </pre>
  ) : (
    <div className="whitespace-pre-wrap wrap-break-word">{section.text}</div>
  );
}

/** A question reference's note as shown, without the image markers its chip shows as glyphs. */
function shownNoteSection(section: SentContextSection, questionId: string | null) {
  return questionId === null || section.label !== "Note"
    ? section
    : { ...section, text: threadQuestionNoteWithoutImageMarkers(questionId, section.text) };
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div data-thread-find-ignore className="text-2xs font-medium text-muted-foreground">
      {children}
    </div>
  );
}

/** A question prompt clamped to three lines, with a "more" control when it overflows. */
function ClampedQuestion({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- whether three lines clip the prompt depends on the rendered width, which only the DOM knows
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || expanded) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    return observeResize(element, measure);
  }, [expanded]);
  const clamped = overflows && !expanded;
  const revealRef = findRevealRef(() => setExpanded(true));
  return (
    <div>
      <div
        ref={(element) => {
          ref.current = element;
          return revealRef(element);
        }}
        data-thread-find-fold={clamped ? "" : undefined}
        className={cn(
          "whitespace-pre-wrap wrap-break-word text-muted-foreground",
          !expanded && "line-clamp-3",
        )}
      >
        {text}
      </div>
      {overflows || expanded ? (
        <span data-thread-find-ignore>
          <InlineButton
            tone="muted"
            aria-expanded={expanded}
            data-scroll-anchor-ignore
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "less" : "more"}
          </InlineButton>
        </span>
      ) : null}
    </div>
  );
}

/** Scrolls the chat to the question's card, where the thread shows question cards. */
function ShowQuestionButton({ questionId }: { questionId: string }) {
  const { threadRef } = use(TimelineRowCtx);
  const enabledIds = useAtomValue(waitingCardsEnvironmentIdsAtom);
  if (threadRef === null || !enabledIds.includes(threadRef.environmentId)) return null;
  return (
    <InlineButton
      tone="muted"
      className="ms-auto"
      onClick={() =>
        revealQuestionInChat(scopedThreadKey(threadRef), questionId, () =>
          openWaitingTile(threadRef),
        )
      }
    >
      Show question
    </InlineButton>
  );
}

/** An open block with no question behind it, such as a page answer: its kind, label and text. */
function OpenBlock({ block }: { block: SentContextBlock }) {
  return (
    <div className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 text-sm">
      <div data-thread-find-ignore className="mb-1 min-w-0 truncate text-xs font-medium">
        {kindName(block)} · {block.label}
      </div>
      <div className="space-y-1.5">
        {block.sections.map((section) => (
          <div key={section.label ?? ""} className="space-y-0.5">
            {section.label ? <SectionLabel>{section.label}</SectionLabel> : null}
            <SectionBody section={section} />
          </div>
        ))}
      </div>
    </div>
  );
}

function AnswerBlock(props: { block: SentContextBlock; messageId: string; open: boolean }) {
  const { block, messageId } = props;
  const ctx = use(TimelineRowCtx);
  const expansion = use(SentContextExpansionCtx);
  const record = block.record.kind === "artifact-answer" ? block.record : null;
  const mode = threadQuestionReferenceMode(block.record);
  const questionId = record && mode !== null ? record.questionId : null;
  const marked = useQuestionReferenceMark(ctx.threadRef, messageId, questionId ?? "");
  const open = props.open && questionId !== null;
  const question = useSentQuestion(ctx.threadRef, questionId, open);
  if (!record) return null;
  const [prompt, ...rest] = block.sections;
  const promptSection = prompt?.label === null ? prompt : null;
  const details = promptSection ? rest : block.sections;
  const noteImages = open && expansion ? sentChipNoteImages(record, expansion.images) : [];
  return (
    <div
      id={questionId === null ? undefined : questionReferenceElementId(messageId, questionId)}
      data-question-reference={questionId ?? undefined}
      data-marked={marked ? "" : undefined}
      className="rounded-lg border border-border/70 bg-background/50 px-3 py-2 text-sm transition-colors duration-500 data-marked:border-primary/60 data-marked:bg-primary/10"
    >
      <div data-thread-find-ignore className="mb-1 flex flex-wrap items-center gap-2 text-xs">
        <span className="min-w-0 truncate font-medium">
          {questionId ?? record.title}
          {mode === "discuss" ? <span className="text-muted-foreground"> · comment</span> : null}
        </span>
        {open && question ? <SentQuestionStatus question={question} /> : null}
        {questionId === null ? null : <ShowQuestionButton questionId={questionId} />}
      </div>
      <div className="space-y-1.5">
        {promptSection ? (
          open ? (
            <div
              // Find indexes the prompt the message sent, so a stored prompt that differs is skipped.
              data-thread-find-ignore={
                question && question.prompt !== promptSection.text ? "" : undefined
              }
              className="whitespace-pre-wrap wrap-break-word text-muted-foreground"
            >
              {question?.prompt ?? promptSection.text}
            </div>
          ) : (
            <ClampedQuestion text={promptSection.text} />
          )
        ) : null}
        {open && question ? (
          <SentQuestionOffer
            question={question}
            threadRef={ctx.threadRef}
            chosenOptionIds={
              mode === "answer"
                ? sentAnswerChosenOptionIds(question, {
                    messageId,
                    answerRevision: record.answerRevision,
                    choice: record.choice,
                  })
                : []
            }
          />
        ) : null}
        {details.map((section) => (
          <div key={section.label ?? ""} className="space-y-0.5">
            {section.label === "Answer" ? (
              <div className="font-medium whitespace-pre-wrap wrap-break-word">{section.text}</div>
            ) : (
              <>
                {section.label ? <SectionLabel>{section.label}</SectionLabel> : null}
                <SectionBody section={shownNoteSection(section, questionId)} />
              </>
            )}
          </div>
        ))}
        {noteImages.length > 0 ? (
          <ul
            data-thread-find-ignore
            aria-label={`Images for ${questionId}`}
            className="flex flex-wrap gap-1.5"
          >
            {noteImages.map((image) => (
              <li key={image.id}>
                <button
                  type="button"
                  aria-label={`Open ${image.name}`}
                  className="block cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted"
                  onClick={() => expansion?.onOpenImage(image)}
                >
                  {image.previewUrl ? (
                    <img
                      src={image.previewUrl}
                      alt=""
                      className="h-16 w-auto max-w-32 object-contain"
                    />
                  ) : (
                    <span className="block size-16" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function ReferencePanel(props: {
  block: SentContextBlock;
  expansion: SentContextExpansion;
  findActive: boolean;
}) {
  const { block, expansion, findActive } = props;
  const { threadRef } = use(TimelineRowCtx);
  const open = expansion.expanded.has(block.contextId);
  const questionId = sentReferenceQuestionId(block.record);
  const question = useSentQuestion(threadRef, questionId, open);
  const revealRef = findRevealRef(() => expansion.setExpanded([block.contextId], true));
  // Collapsed panels mount only while find is open, as hidden text find can reveal.
  if (!open && !findActive) return null;
  // A Discuss note reads after the question it was written about, once.
  const noteSection =
    block.record.kind === "waiting-item"
      ? block.sections.find((section) => section.label === "Note")
      : undefined;
  return (
    <section
      ref={open ? undefined : revealRef}
      id={panelId(expansion, block)}
      hidden={!open}
      aria-label={`${kindName(block)}: ${block.label}`}
      className="overflow-hidden rounded-lg border border-border/70 bg-background/50 text-sm"
    >
      <div
        data-thread-find-ignore
        className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground"
      >
        <span className="min-w-0 truncate">
          <span className="font-medium text-foreground">{kindName(block)}</span> · {block.label}
        </span>
        {question ? <SentQuestionStatus question={question} /> : null}
        {questionId === null ? null : <ShowQuestionButton questionId={questionId} />}
      </div>
      {/* Find scrolls the list to a match, so the cap lifts while find is open. */}
      <div className={cn("space-y-2 px-3 py-2", !findActive && "max-h-80 overflow-auto")}>
        {/* Section labels are unique within a block; element sections are numbered when several. */}
        {block.sections
          .filter((section) => section !== noteSection)
          .map((section) => (
            <div key={section.label ?? ""} className="space-y-0.5">
              {section.label ? <SectionLabel>{section.label}</SectionLabel> : null}
              <SectionBody section={section} />
            </div>
          ))}
        {question ? (
          <>
            <div
              data-thread-find-ignore
              className="font-medium whitespace-pre-wrap wrap-break-word text-foreground"
            >
              {question.prompt}
            </div>
            <SentQuestionOffer question={question} threadRef={threadRef} chosenOptionIds={[]} />
          </>
        ) : null}
        {noteSection ? (
          <div className="space-y-0.5">
            <SectionLabel>Note</SectionLabel>
            <SectionBody section={shownNoteSection(noteSection, questionId)} />
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * What a sent message's references carried, under its text: answers always, other references
 * when opened from their chip or by find. Render order matches the server's find index.
 */
export function SentContextBlocks() {
  const expansion = use(SentContextExpansionCtx);
  const { findActive } = use(TimelineRowCtx);
  if (!expansion || expansion.blocks.length === 0) return null;
  const expandable = expansion.blocks.filter(canExpand);
  const allOpen = expandable.every((block) => expansion.expanded.has(block.contextId));
  return (
    <div data-thread-find-text="true" className="mt-2 flex flex-col gap-2">
      {expandable.length > 1 ? (
        <div data-thread-find-ignore className="flex justify-end">
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={allOpen}
            data-scroll-anchor-ignore
            onClick={() => {
              expansion.setExpanded(
                expandable.map((block) => block.contextId),
                !allOpen,
              );
            }}
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </Button>
        </div>
      ) : null}
      {expansion.blocks.map((block) =>
        block.display === "open" && block.record.kind !== "artifact-answer" ? (
          <OpenBlock key={block.contextId} block={block} />
        ) : block.display === "open" ? (
          <AnswerBlock
            key={block.contextId}
            block={block}
            messageId={expansion.messageId}
            open={expansion.expanded.has(block.contextId)}
          />
        ) : (
          <ReferencePanel
            key={block.contextId}
            block={block}
            expansion={expansion}
            findActive={findActive}
          />
        ),
      )}
    </div>
  );
}
