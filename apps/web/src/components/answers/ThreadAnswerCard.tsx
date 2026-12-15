import {
  trackedAnswerArtifactId,
  trackedAnswerCitationSource,
  type MessageId,
  type ScopedThreadRef,
  type TrackedAnswer,
  type TrackedAsk,
} from "@weave/contracts";
import { trackedAnswerPointers } from "@weave/client-runtime/state/waiting-item-references";
import { trackedAskContextForMessage } from "@weave/shared/composerContextReferences";
import { MessageSquareReplyIcon } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import ChatMarkdown from "../ChatMarkdown";
import { ContextChipPopover, type ContextChipGoToTarget } from "../contextChipParts";
import { findRevealRef } from "../chat/markdownFindContext";
import { markdownPlainText } from "../chat/timelineMinimapItems";
import { useTallEnoughToFold } from "../chat/useTallEnoughToFold";
import { CardStatusBadge, type CardBadgeVariant } from "../questions/QuestionStatusBadge";
import {
  HelpButton,
  NextReferenceButton,
  ThreadCard,
  ThreadCardClosedLine,
  ThreadCardHeading,
} from "../questions/ThreadCardShell";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { AskedMessagePreview, type AskedMessage } from "./AskedMessagePreview";
import { useUpdateTrackedAsk } from "./trackedAnswers-web-state";

function answerCardElementId(id: string) {
  return `thread-answer-${id}`;
}

export function trackedAnswerPreview(text: string): string {
  return markdownPlainText(text.split(/\r?\n/, 1)[0] ?? "");
}

export function TrackedAnswerBody({
  answer,
  threadRef,
  cwd,
  citationSource,
}: {
  readonly answer: TrackedAnswer;
  readonly threadRef: ScopedThreadRef;
  readonly cwd?: string;
  /** Lets the chat's selection toolbar quote this answer; set only where the chat shows it. */
  readonly citationSource?: MessageId | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const more = answer.more?.trim();
  const artifactId = trackedAnswerArtifactId(more);
  const { ref: contentRef, tallEnough } = useTallEnoughToFold(true, 20);
  const clamped = tallEnough && !expanded;
  const reveal = findRevealRef(() => setExpanded(true));
  return (
    <div className="min-w-0 space-y-1.5">
      <div
        ref={reveal}
        data-thread-find-text="true"
        data-thread-find-fold={clamped ? "" : undefined}
        className={cn(
          "min-w-0",
          clamped &&
            "max-h-80 overflow-hidden [mask-image:linear-gradient(to_bottom,black_80%,transparent)]",
        )}
      >
        <div ref={contentRef} data-assistant-citation-source={citationSource}>
          <ChatMarkdown text={answer.text} cwd={cwd} threadRef={threadRef} parseRawHtml={false} />
        </div>
      </div>
      {tallEnough ? (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : "Show all"}
        </Button>
      ) : null}
      {more ? (
        <div className="flex items-baseline gap-2 px-1.5 py-1">
          <span className="shrink-0 text-xs text-muted-foreground">More</span>
          <div className="min-w-0 break-words text-xs">
            {artifactId ? (
              <div className="min-w-0 [&>button]:max-w-full">
                <Button
                  size="xs"
                  variant="link"
                  onClick={() =>
                    useThreadContextSidebarStore.getState().show("links", {
                      section: "links:artifacts",
                      thread: threadRef,
                      artifactId,
                    })
                  }
                >
                  <span className="min-w-0 truncate">{artifactId}</span>
                </Button>
              </div>
            ) : (
              <ChatMarkdown text={more} cwd={cwd} threadRef={threadRef} parseRawHtml={false} />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ThreadAnswerCard({
  ask,
  answer,
  threadRef,
  askedMessage,
  goTo,
  discussInComposer,
  onDiscuss,
  cwd,
}: {
  readonly ask: TrackedAsk;
  readonly answer: TrackedAnswer;
  readonly threadRef: ScopedThreadRef;
  /** The message the question was asked in, when the thread has it loaded. */
  readonly askedMessage: AskedMessage | null;
  /** The asking message, then the item a follow-up is about. */
  readonly goTo: ReadonlyArray<ContextChipGoToTarget>;
  readonly discussInComposer: boolean;
  readonly onDiscuss: (from: HTMLElement) => void;
  readonly cwd?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const focusNext = useRef<"line" | "card" | null>(null);
  const { canUpdate, submit } = useUpdateTrackedAsk(threadRef);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const latest = ask.answers.at(-1)?.n === answer.n;
  const waiting = latest && ask.state === "answered";
  const discussing = latest && ask.state === "owed";
  const closed = latest && ask.state === "closed";
  const collapsible = !waiting && !discussing;
  const id = latest ? answerCardElementId(ask.id) : `${answerCardElementId(ask.id)}-${answer.n}`;
  // Asks titled before quotes were read stored a quote's raw link; the asking message retitles them.
  const storedTitle =
    askedMessage && ask.question.startsWith("[Assistant quote](")
      ? trackedAskContextForMessage(askedMessage.text, askedMessage.context?.records ?? []).question
      : ask.question;
  const question = markdownPlainText(storedTitle) || "Tracked question";
  const label = `${ask.id}: ${question}`;
  const [status, variant]: [string, CardBadgeVariant] = !latest
    ? ["Replaced", "outline"]
    : closed
      ? ["Got it", "success-outline"]
      : discussing
        ? ["Discussing", "warning-outline"]
        : ask.state === "withdrawn"
          ? ["Withdrawn", "outline"]
          : discussInComposer
            ? ["In composer", "info-outline"]
            : ["Answered", "outline"];
  const badge = <CardStatusBadge label={status} variant={variant} help={status} />;
  const idFacts = { kind: "answer", askedAt: ask.createdAt, state: status } as const;
  const nextReference = (
    <NextReferenceButton
      item={{ kind: "answer", answerId: ask.id }}
      refLabel={ask.id}
      pointers={trackedAnswerPointers(ask)}
    />
  );
  const focus = (target: "line" | "card") => (button: HTMLButtonElement | null) => {
    if (!button || button.disabled || focusNext.current !== target) return;
    focusNext.current = null;
    button.focus();
  };
  const write = async (action: "close" | "reopen") => {
    focusNext.current = action === "close" ? "line" : "card";
    setBusy(true);
    if (await submit({ threadId: threadRef.threadId, id: ask.id, action })) setExpanded(false);
    else focusNext.current = null;
    setBusy(false);
  };
  const reopen = closed ? (
    <HelpButton
      help="Show this answer as new again. Starts no turn."
      disabled={!canUpdate || busy}
      onClick={() => void write("reopen")}
    >
      Reopen
    </HelpButton>
  ) : null;
  if (collapsible && !expanded) {
    return (
      <ThreadCardClosedLine
        id={id}
        label={label}
        refLabel={ask.id}
        idFacts={idFacts}
        title={question}
        outcome={
          latest
            ? trackedAnswerPreview(answer.text) || null
            : `Answer ${answer.n} of ${ask.answers.length}`
        }
        expandRef={focus("line")}
        onExpand={() => setExpanded(true)}
        stackOnNarrow
      >
        {badge}
        {nextReference}
        {reopen}
      </ThreadCardClosedLine>
    );
  }
  return (
    <ThreadCard
      id={id}
      label={label}
      waiting={waiting}
      heading={
        <ThreadCardHeading
          refLabel={ask.id}
          idFacts={idFacts}
          title={question}
          editable={waiting}
        />
      }
      controls={
        <>
          {badge}
          {nextReference}
        </>
      }
      onCollapse={collapsible ? () => setExpanded(false) : undefined}
    >
      <div className="flex items-baseline gap-2 px-1.5 py-1 text-xs">
        <span className="shrink-0 text-muted-foreground">Asked</span>
        <ContextChipPopover
          kind="neutral"
          icon={<MessageSquareReplyIcon />}
          label={ask.about ? `Follow-up on ${ask.about.ref}` : "In your message"}
          accessibleLabel={`What you asked for ${ask.id}`}
          goTo={goTo}
        >
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">
              {ask.id} · asked{" "}
              <Tooltip>
                <TooltipTrigger render={<time dateTime={ask.createdAt} />}>
                  {formatRelativeTimeLabel(ask.createdAt)}
                </TooltipTrigger>
                <TooltipPopup>{formatFullTimestamp(ask.createdAt, timestampFormat)}</TooltipPopup>
              </Tooltip>
            </p>
            {askedMessage ? (
              <AskedMessagePreview
                message={askedMessage}
                threadRef={threadRef}
                {...(cwd === undefined ? {} : { cwd })}
              />
            ) : (
              <p className="text-sm whitespace-pre-wrap wrap-break-word">{question}</p>
            )}
          </div>
        </ContextChipPopover>
      </div>
      <TrackedAnswerBody
        answer={answer}
        threadRef={threadRef}
        {...(cwd === undefined ? {} : { cwd })}
        citationSource={trackedAnswerCitationSource(ask.id, answer.n)}
      />
      {waiting ? (
        <div className="flex flex-wrap justify-end gap-1">
          <HelpButton
            help={`Write a follow-up in the composer. Sending it makes ${ask.id} owed again.`}
            aria-pressed={discussInComposer}
            disabled={!canUpdate || busy}
            onClick={(event) => onDiscuss(event.currentTarget)}
          >
            Discuss
          </HelpButton>
          <HelpButton
            variant="default"
            ref={focus("card")}
            disabled={!canUpdate || busy}
            help="Close this answer. It stays in this thread's Checklist under Answers."
            onClick={() => void write("close")}
          >
            Got it
          </HelpButton>
        </div>
      ) : (
        reopen
      )}
    </ThreadCard>
  );
}
