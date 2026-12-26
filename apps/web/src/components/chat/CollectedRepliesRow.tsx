import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { ThreadId } from "@weave/contracts";
import { ChevronRightIcon, MessageCircleIcon } from "lucide-react";
import { use, useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import ChatMarkdown from "../ChatMarkdown";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink } from "../ThreadOpenLink";
import {
  answeredThreadIds,
  type CollectedReplies,
  firstLine,
  startsOpen,
} from "./collectedReplies.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import { THOUGHT_PREVIEW_PLUGINS } from "./TimelineWorkEntryRow.logic";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";

function ReplyThreadLink(props: { readonly threadId: ThreadId; readonly title: string }) {
  const ctx = use(TimelineRowCtx);
  const ref = scopeThreadRef(ctx.activeThreadEnvironmentId, props.threadId);
  const shell = useQuietThreadShell(ref);
  const name = (
    <>
      <ThreadGlyph
        threadId={props.threadId}
        seed={shell?.glyphSeed}
        className="size-4 shrink-0"
        decorative
      />
      <span className="min-w-0 truncate">{shell?.title ?? props.title}</span>
    </>
  );
  const className = "inline-flex max-w-full min-w-0 items-center gap-1.5 align-bottom font-medium";
  // A deleted thread has nothing to open.
  return shell === null ? (
    <span className={className}>{name}</span>
  ) : (
    <ThreadOpenLink
      thread={ref}
      className={cn(
        className,
        "rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring",
      )}
    >
      {name}
    </ThreadOpenLink>
  );
}

/** Replies from several threads to one question, each under its thread's name. */
export function CollectedRepliesRow(props: {
  readonly id: string;
  readonly summary: string;
  readonly source: CollectedReplies;
  readonly createdAt: string;
  readonly onToggle: ((collapsed: boolean) => void) | undefined;
}) {
  const { source } = props;
  const ctx = use(TimelineRowCtx);
  const [open, setOpen] = useState(() => startsOpen(source));
  // A thread named as missing here may have answered in a later message.
  const answered = useAtomValue(
    environmentThreadDetails.threadAtom(
      ctx.threadRef ?? scopeThreadRef(ctx.activeThreadEnvironmentId, "" as ThreadId),
    ),
    (thread) =>
      [
        ...answeredThreadIds(
          source.ask,
          (thread?.projection.messages ?? []).map((message) => message.notification?.source),
        ),
      ].join("\n"),
  ).split("\n");
  const missing = source.waitingFor.filter(({ threadId }) => !answered.includes(threadId));
  const toggle = () => {
    props.onToggle?.(open);
    setOpen(!open);
  };
  return (
    <WorkLogRow
      data-work-entry-id={props.id}
      data-v2-item-type="notification"
      role="button"
      tabIndex={0}
      aria-expanded={open}
      aria-label={props.summary}
      onClick={toggle}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggle();
      }}
      icon={<MessageCircleIcon aria-hidden className="size-4 text-icon-muted" />}
      label={<span className="text-sm text-foreground/80">{props.summary}</span>}
      trailing={
        <>
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",
              open && "rotate-90",
            )}
          />
          <TimelineRowTimestamp createdAt={props.createdAt} timestampFormat={ctx.timestampFormat} />
        </>
      }
    >
      <WorkLogDetails kind="media">
        <div
          className={cn("ms-7 flex flex-col py-1 text-sm select-text", open ? "gap-4" : "gap-1")}
        >
          {source.replies.map((reply) =>
            open ? (
              <section key={reply.threadId} className="flex min-w-0 flex-col gap-1">
                <ReplyThreadLink threadId={reply.threadId} title={reply.title} />
                {reply.note === undefined ? (
                  <ChatMarkdown
                    className="text-foreground"
                    text={reply.text}
                    cwd={ctx.markdownCwd}
                    threadRef={ctx.threadRef ?? undefined}
                    skills={ctx.skills}
                    headingLevelOffset={MESSAGE_HEADING_LEVEL}
                    onImageExpand={ctx.onImageExpand}
                    lineBreaks
                  />
                ) : (
                  <p className="text-muted-foreground">It {reply.note}</p>
                )}
                {reply.cut ? (
                  <p className="text-muted-foreground">Open the thread to read the rest.</p>
                ) : null}
              </section>
            ) : (
              <div key={reply.threadId} className="flex min-w-0 items-center gap-2">
                <span className="max-w-1/2 shrink-0">
                  <ReplyThreadLink threadId={reply.threadId} title={reply.title} />
                </span>
                <span className="min-w-0 truncate text-muted-foreground">
                  {reply.note === undefined ? (
                    <ChatMarkdown
                      inline
                      text={firstLine(reply.text)}
                      cwd={ctx.markdownCwd}
                      parseRawHtml={false}
                      extraRemarkPlugins={THOUGHT_PREVIEW_PLUGINS}
                    />
                  ) : (
                    reply.note
                  )}
                </span>
              </div>
            ),
          )}
          {missing.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
              <span>Still waiting for</span>
              {missing.map(({ threadId, title }) => (
                <ReplyThreadLink key={threadId} threadId={threadId} title={title} />
              ))}
            </div>
          ) : null}
        </div>
      </WorkLogDetails>
    </WorkLogRow>
  );
}
