import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  trackedAnswerArtifactId,
  trackedAnswerCitationSource,
  type MessageId,
  type ScopedThreadRef,
  type TrackedAnswer,
  type TrackedAsk,
} from "@weave/contracts";
import { trackedAnswerPointers } from "@weave/client-runtime/state/waiting-item-references";
import { shouldPreserveAssistantLineBreaks } from "@weave/shared/markdownPipeline";
import { CornerUpLeftIcon } from "lucide-react";
import { useRef, useState } from "react";
import { APP_BASE_NAME } from "~/branding";
import { cn } from "../../lib/utils";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import ChatMarkdown from "../ChatMarkdown";
import { ContextChipPopover, type ContextChipGoToTarget } from "../contextChipParts";
import { findRevealRef } from "../chat/markdownFindContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "../chat/TimelineRowParts";
import { markdownPlainText } from "../chat/timelineMinimapItems";
import { useTallEnoughToFold } from "../chat/useTallEnoughToFold";
import { HelpButton, NextReferenceButton } from "../questions/ThreadCardShell";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { AskedMessagePreview, type AskedMessage } from "./AskedMessagePreview";
import { useUpdateTrackedAsk } from "./trackedAnswers-web-state";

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
  const inChat = citationSource !== undefined;
  const { ref: contentRef, tallEnough } = useTallEnoughToFold(!inChat, 20);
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
          <ChatMarkdown
            text={answer.text}
            cwd={cwd}
            threadRef={threadRef}
            parseRawHtml={false}
            {...(inChat
              ? {
                  lineBreaks: shouldPreserveAssistantLineBreaks(answer.text),
                  headingLevelOffset: MESSAGE_HEADING_LEVEL,
                }
              : {})}
          />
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
      <TrackedAnswerMore answer={answer} threadRef={threadRef} cwd={cwd} />
    </div>
  );
}

function TrackedAnswerMore({
  answer,
  threadRef,
  cwd,
}: {
  answer: TrackedAnswer;
  threadRef: ScopedThreadRef;
  cwd: string | undefined;
}) {
  const more = answer.more?.trim();
  if (!more) return null;
  const artifactId = trackedAnswerArtifactId(more);
  return (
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
  );
}

export function ThreadAnswerReply({
  ask,
  answer,
  threadRef,
  askedMessage,
  goTo,
  discussInComposer,
  onDiscuss,
  inline = false,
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
  readonly inline?: boolean;
  readonly cwd?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const inlineReferenceRef = useRef<HTMLSpanElement>(null);
  const { canUpdate, submit } = useUpdateTrackedAsk(threadRef);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const replaced = ask.answers.at(-1)?.n !== answer.n;
  const waiting = !replaced && ask.state === "answered";
  const closed = !replaced && ask.state === "closed";
  const status = replaced
    ? "Replaced"
    : closed
      ? "Got it"
      : ask.state === "withdrawn"
        ? "Withdrawn"
        : ask.state === "owed"
          ? "Discussing"
          : null;
  const id = replaced ? `thread-answer-${ask.id}-${answer.n}` : `thread-answer-${ask.id}`;

  async function update() {
    if (!canUpdate || busy) return;
    setBusy(true);
    await submit({ threadId: threadRef.threadId, id: ask.id, action: closed ? "reopen" : "close" });
    setBusy(false);
  }

  const question = (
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
        <div className="max-h-80 overflow-y-auto">
          <AskedMessagePreview message={askedMessage} threadRef={threadRef} cwd={cwd} />
        </div>
      ) : (
        <p className="text-sm whitespace-pre-wrap wrap-break-word">
          {markdownPlainText(ask.question) || "Tracked question"}
        </p>
      )}
    </div>
  );
  const actions = (
    <>
      {status ? <span>{status}</span> : null}
      {replaced && !inline ? (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Hide" : "Show"} answer {answer.n}
        </Button>
      ) : null}
      <NextReferenceButton
        item={{ kind: "answer", answerId: ask.id }}
        refLabel={ask.id}
        pointers={trackedAnswerPointers(ask)}
      />
      {waiting ? (
        <HelpButton
          help={`Write a follow-up in the composer. Sending it makes ${ask.id} owed again.`}
          variant="ghost-muted"
          aria-pressed={discussInComposer}
          disabled={!canUpdate || busy}
          onClick={(event) => onDiscuss(inlineReferenceRef.current ?? event.currentTarget)}
        >
          Discuss
        </HelpButton>
      ) : null}
      {waiting || closed ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={!canUpdate}
                aria-disabled={busy || undefined}
                onClick={() => void update()}
              />
            }
          >
            {closed ? "Reopen" : "Got it"}
          </TooltipTrigger>
          <TooltipPopup>
            {closed ? "Show this answer as new again. Starts no turn." : "Acknowledge this answer."}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </>
  );
  const reference = (
    <ContextChipPopover
      kind="neutral"
      icon={<CornerUpLeftIcon aria-hidden="true" />}
      label={ask.id}
      accessibleLabel={`What you asked for ${ask.id}${replaced ? `, answer ${answer.n}` : ""}`}
      goTo={goTo}
    >
      {question}
      {inline ? (
        <div className="mt-2 space-y-1.5">
          <TrackedAnswerMore answer={answer} threadRef={threadRef} cwd={cwd} />
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {actions}
          </div>
        </div>
      ) : null}
    </ContextChipPopover>
  );

  if (inline) {
    return (
      <span
        ref={inlineReferenceRef}
        className={cn(
          "ms-1 inline-block select-none align-baseline text-xs",
          waiting ? "text-foreground" : "text-muted-foreground",
        )}
        data-assistant-text-skip=""
        data-thread-find-ignore=""
        data-answer-thread={scopedThreadKey(threadRef)}
        data-tracked-answer-reference={trackedAnswerCitationSource(ask.id, answer.n)}
      >
        {reference}
      </span>
    );
  }

  const body =
    !replaced || expanded ? (
      <TrackedAnswerBody
        answer={answer}
        threadRef={threadRef}
        {...(cwd === undefined ? {} : { cwd })}
        citationSource={trackedAnswerCitationSource(ask.id, answer.n)}
      />
    ) : null;
  return (
    <div id={id} className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
      {replaced ? null : body}
      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {reference}
        {actions}
      </div>
      {replaced ? body : null}
    </div>
  );
}
