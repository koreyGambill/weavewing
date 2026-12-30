import {
  COMMENT_ANSWER_CLIP_CHARS,
  commentCheckStatus,
  pendingCommentRebuild,
  type CommentExchange,
  type CommentView,
} from "@weave/client-runtime/comments";
import { commentAuthor, type ScopedThreadRef } from "@weave/contracts";
import {
  ArrowDownIcon,
  BotIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  PanelRightOpenIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useCommentCommand, useThreadComments } from "~/state/comments";
import ChatMarkdown from "../../ChatMarkdown";
import { RelativeTime } from "../../RelativeTime";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";

const STATUS_ICON_CLASS = {
  pending: "text-muted-foreground",
  confirmed: "text-success",
  revised: "text-primary",
  attention: "text-warning",
  muted: "text-muted-foreground",
} as const;

/** An answer as read-only markdown, clipped behind "more" when long. */
export function AnswerText({
  text,
  threadRef,
  streaming,
}: {
  text: string;
  threadRef: ScopedThreadRef;
  streaming: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const clipped = !expanded && text.length > COMMENT_ANSWER_CLIP_CHARS;
  return (
    <div className="text-sm text-foreground">
      <ChatMarkdown
        text={clipped ? `${text.slice(0, COMMENT_ANSWER_CLIP_CHARS).trimEnd()}…` : text}
        cwd={undefined}
        threadRef={threadRef}
        isStreaming={streaming}
        readOnlyExcerpt
      />
      {clipped ? (
        <Button size="micro" variant="link" onClick={() => setExpanded(true)}>
          more
        </Button>
      ) : null}
    </div>
  );
}

function Exchange({
  exchange,
  threadRef,
  checking,
}: {
  exchange: CommentExchange;
  threadRef: ScopedThreadRef;
  checking: boolean;
}) {
  const { asked, answer, earlier } = exchange;
  const [showEarlier, setShowEarlier] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-baseline gap-1.5 text-xs">
          <span className="font-medium text-foreground">
            {asked.author.kind === "agent" ? "Agent" : "You"}
          </span>
          {asked.depth === "deep" && asked.kind === "reply" ? (
            <span className="text-muted-foreground">asked to go deeper</span>
          ) : null}
          <span className="text-muted-foreground/80">
            <RelativeTime timestamp={asked.createdAt} />
          </span>
        </div>
        <p className="text-sm whitespace-pre-wrap text-foreground">{asked.text}</p>
      </div>
      {/* An agent's comment is its own statement; only replies to it are answered. */}
      {asked.author.kind === "agent" && answer === null ? null : (
        <div className="flex flex-col gap-0.5">
          <div className="flex items-baseline gap-1.5 text-xs">
            <span className="font-medium text-foreground">
              {answer?.author.kind === "check" ? "Checked answer" : "Answer"}
            </span>
            {answer !== null && answer.status === "complete" ? (
              <span className="text-muted-foreground/80">
                <RelativeTime timestamp={answer.updatedAt} />
              </span>
            ) : null}
          </div>
          {answer === null || (answer.status === "streaming" && answer.text === "") ? (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <Spinner size="xs" tone="muted" />
              Answering…
            </p>
          ) : answer.status === "failed" ? (
            <p className="text-sm text-muted-foreground">
              {answer.text !== ""
                ? answer.text
                : checking
                  ? "The quick answer didn't come through. The check will answer."
                  : "The quick answer didn't come through."}
            </p>
          ) : (
            <AnswerText
              text={answer.text}
              threadRef={threadRef}
              streaming={answer.status === "streaming"}
            />
          )}
        </div>
      )}
      {earlier !== null ? (
        <div className="flex flex-col gap-1">
          <Button
            size="micro"
            variant="ghost-muted"
            className="self-start"
            aria-expanded={showEarlier}
            onClick={() => setShowEarlier((open) => !open)}
          >
            {showEarlier ? "Hide earlier answer" : "Earlier answer"}
          </Button>
          {showEarlier ? (
            <div className="border-l border-border pl-2 text-muted-foreground">
              <AnswerText text={earlier.text} threadRef={threadRef} streaming={false} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const COMMENT_CARD_WIDTH_REM = 22;

/** One comment's card: its exchanges, the check's status, and what the person can do next. */
export function CommentCard({
  view,
  threadRef,
  canOperate,
  detached,
  updated,
  position,
  onStep,
  onClose,
  onPopOut,
}: {
  view: CommentView;
  threadRef: ScopedThreadRef;
  canOperate: boolean;
  /** The commented text no longer resolves in the message, or the lines in the diff. */
  detached: boolean;
  /** A check revised the answer since this browser last opened the card. */
  updated: boolean;
  /** This card's place among comments that share a marker. */
  position: { readonly index: number; readonly count: number } | null;
  onStep: (offset: -1 | 1) => void;
  onClose: () => void;
  onPopOut: () => void;
}) {
  const { comment } = view;
  const send = useCommentCommand();
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const status = commentCheckStatus(comment);
  const rebuild = pendingCommentRebuild(useThreadComments(threadRef));
  const anchor = comment.anchor;
  const byAgent = commentAuthor(comment).kind === "agent";
  const checking = comment.check.state === "queued" || comment.check.state === "running";
  const resolved = comment.state === "resolved";
  const StatusIcon =
    status.tone === "confirmed"
      ? CheckIcon
      : status.tone === "revised"
        ? RefreshCwIcon
        : status.tone === "attention"
          ? CircleAlertIcon
          : null;

  const sendReply = async (depth: "short" | "deep") => {
    const text = reply.trim() || (depth === "deep" ? "Go deeper." : "");
    if (text === "" || sending) return;
    setSending(true);
    const result = await send(threadRef, {
      type: "comment.reply",
      commentId: comment.id,
      text,
      depth,
    });
    setSending(false);
    if (result._tag === "Success") setReply("");
  };

  return (
    <div
      className="flex max-h-[calc(var(--available-height)-2px)] max-w-[calc(var(--available-width)-2px)] flex-col gap-3 p-3"
      style={{ width: `min(${COMMENT_CARD_WIDTH_REM}rem, calc(100vw - 2rem))` }}
      data-comment-card={comment.id}
    >
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">#{view.number}</span>
        {anchor.kind === "diff" ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
                  {anchor.start === anchor.end
                    ? `L${anchor.start}`
                    : `L${anchor.start} to L${anchor.end}`}
                </span>
              }
            />
            <TooltipPopup>{`${anchor.path}, ${anchor.side === "old" ? "deleted lines" : "lines"} ${anchor.start} to ${anchor.end}`}</TooltipPopup>
          </Tooltip>
        ) : null}
        {byAgent ? (
          <span className="flex items-center gap-1 rounded-sm bg-info/12 px-1.5 text-2xs font-medium text-info-foreground">
            <BotIcon aria-hidden className="size-3" />
            AI comment
          </span>
        ) : null}
        {updated ? (
          <span className="rounded-sm bg-primary/12 px-1.5 text-2xs font-medium text-primary">
            Updated
          </span>
        ) : null}
        {resolved ? (
          <span className="rounded-sm bg-muted px-1.5 text-2xs text-muted-foreground">
            Resolved
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-0.5">
          {position !== null && position.count > 1 ? (
            <>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label="Previous comment on this line"
                disabled={position.index === 0}
                onClick={() => onStep(-1)}
              >
                <ChevronLeftIcon />
              </Button>
              <span className="text-2xs text-muted-foreground tabular-nums">
                {position.index + 1} of {position.count}
              </span>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label="Next comment on this line"
                disabled={position.index === position.count - 1}
                onClick={() => onStep(1)}
              >
                <ChevronRightIcon />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label="Close comment"
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
      </div>
      {detached ? (
        anchor.kind === "message" ? (
          <div className="flex flex-col gap-0.5 rounded-md bg-muted/60 px-2 py-1.5 text-xs">
            <span className="font-medium text-muted-foreground">Text changed</span>
            <span className="line-clamp-3 text-foreground">“{anchor.text}”</span>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/60 px-2 py-1.5 text-xs">
            <span className="font-medium text-muted-foreground">
              {`Outdated: these lines changed in ${anchor.path}`}
            </span>
            <pre className="max-h-24 overflow-auto font-mono text-2xs whitespace-pre text-foreground">
              {anchor.lines}
            </pre>
          </div>
        )
      ) : null}
      <div
        // The newest exchange is what the person came back for.
        ref={(node) => {
          if (node) node.scrollTop = node.scrollHeight;
        }}
        className="flex max-h-[min(24rem,50vh)] min-h-0 flex-1 flex-col gap-3 overflow-y-auto"
      >
        {view.exchanges.map((exchange) => (
          <Exchange
            key={exchange.asked.ordinal}
            exchange={exchange}
            threadRef={threadRef}
            checking={checking}
          />
        ))}
      </div>
      <div className="flex min-h-5 items-center gap-1.5 text-xs">
        {checking && comment.check.waiting !== true ? (
          <span
            className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse"
            aria-hidden
          />
        ) : StatusIcon !== null ? (
          <StatusIcon aria-hidden className={cn("size-3.5", STATUS_ICON_CLASS[status.tone])} />
        ) : null}
        <span className={status.tone === "revised" ? "text-primary" : "text-muted-foreground"}>
          {status.label}
        </span>
        {status.action === "open" ? (
          <Button size="micro" variant="ghost" className="ml-auto" onClick={onPopOut}>
            <PanelRightOpenIcon />
            Open
          </Button>
        ) : status.action !== null && canOperate ? (
          <Button
            size="micro"
            variant="ghost"
            className="ml-auto"
            onClick={() =>
              void send(threadRef, { type: "comment.check.retry", commentId: comment.id })
            }
          >
            <RotateCcwIcon />
            {status.action === "retry" ? "Retry" : "Check"}
          </Button>
        ) : null}
      </div>
      {rebuild !== null ? (
        <div className="flex min-h-5 items-center gap-1.5 text-xs text-muted-foreground">
          {rebuild.status === "rebuilding" ? (
            <>
              <span
                className="size-1.5 rounded-full bg-muted-foreground motion-safe:animate-pulse"
                aria-hidden
              />
              <span>
                Folding {rebuild.absorbing.length}{" "}
                {rebuild.absorbing.length === 1 ? "comment" : "comments"} into the base
              </span>
            </>
          ) : (
            <>
              <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
              <span>{rebuild.reason ?? "The comment rebuild failed"}</span>
              {canOperate ? (
                <Button
                  size="micro"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => void send(threadRef, { type: "comment-base.rebuild.retry" })}
                >
                  <RotateCcwIcon />
                  Retry rebuild
                </Button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {canOperate ? (
        <>
          {resolved ? null : (
            <Textarea
              size="sm"
              rows={1}
              value={reply}
              placeholder="Reply…"
              aria-label={`Reply to comment ${view.number}`}
              disabled={sending}
              onChange={(event) => setReply(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                void sendReply("short");
              }}
            />
          )}
          <div className="-mx-1 flex flex-wrap items-center gap-0.5">
            {resolved ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={sending}
                      onClick={() => void sendReply("deep")}
                    >
                      <ArrowDownIcon />
                      Go deeper
                    </Button>
                  }
                />
                <TooltipPopup>Ask for a full answer without the length limit</TooltipPopup>
              </Tooltip>
            )}
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                void send(threadRef, {
                  type: resolved ? "comment.reopen" : "comment.resolve",
                  commentId: comment.id,
                })
              }
            >
              <CircleCheckIcon />
              {resolved ? "Reopen" : "Resolve"}
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button size="xs" variant="ghost" onClick={onPopOut}>
                    <PanelRightOpenIcon />
                    Pop out
                  </Button>
                }
              />
              <TooltipPopup>Open the check's conversation as a side chat</TooltipPopup>
            </Tooltip>
          </div>
        </>
      ) : null}
    </div>
  );
}
