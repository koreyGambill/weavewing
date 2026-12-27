import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { OrchestrationV2AskedThreads, ThreadId } from "@weave/contracts";
import { ChevronRightIcon, MessageCircleIcon } from "lucide-react";
import { use, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { environmentThreadDetails } from "../../state/threads";
import { useThreadActivity } from "../../state/threadStandings";
import { replyHindrance } from "../askThreads.logic";
import ChatMarkdown from "../ChatMarkdown";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import {
  answeredThreadIds,
  type CollectedReplies,
  firstLine,
  isShortText,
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

/** A thread named as missing in one message may have answered in a later one. */
function useAnsweredThreadIds(ask: string): ReadonlyArray<string> {
  const ctx = use(TimelineRowCtx);
  return useAtomValue(
    environmentThreadDetails.threadAtom(
      ctx.threadRef ?? scopeThreadRef(ctx.activeThreadEnvironmentId, "" as ThreadId),
    ),
    (thread) =>
      [
        ...answeredThreadIds(
          ask,
          (thread?.projection.messages ?? []).map((message) => message.notification?.source),
        ),
      ].join("\n"),
  ).split("\n");
}

function ThreadHindrance(props: { readonly threadId: ThreadId }) {
  const ctx = use(TimelineRowCtx);
  const shell = useQuietThreadShell(scopeThreadRef(ctx.activeThreadEnvironmentId, props.threadId));
  const activity = useThreadActivity(shell);
  const hindrance = replyHindrance(shell, activity);
  return hindrance === null ? null : (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs",
        workStatusTextClass(hindrance.status),
      )}
    >
      <WorkStatusMark status={hindrance.status} size="xs" decorative />
      {hindrance.label}
    </span>
  );
}

function ThreadLinks(props: {
  readonly label: string;
  readonly threads: CollectedReplies["waitingFor"];
  /** Says on each name why that thread does not get to its reply by itself. */
  readonly showHindrance?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
      <span>{props.label}</span>
      {props.threads.map(({ threadId, title }) => (
        <span key={threadId} className="inline-flex max-w-full min-w-0 items-center gap-1.5">
          <ReplyThreadLink threadId={threadId} title={title} />
          {props.showHindrance ? <ThreadHindrance threadId={threadId} /> : null}
        </span>
      ))}
    </div>
  );
}

function SeveralThreadsRow(props: {
  readonly id: string;
  readonly itemType: "notification" | "system_notice";
  readonly summary: string;
  readonly createdAt: string;
  readonly startsOpen: boolean;
  /** Lets the dialog that sent the question find its row. */
  readonly askedThreads?: string;
  readonly onToggle: ((collapsed: boolean) => void) | undefined;
  readonly children: (open: boolean) => ReactNode;
}) {
  const ctx = use(TimelineRowCtx);
  const [open, setOpen] = useState(props.startsOpen);
  const toggle = () => {
    props.onToggle?.(open);
    setOpen(!open);
  };
  return (
    <WorkLogRow
      data-work-entry-id={props.id}
      data-v2-item-type={props.itemType}
      data-asked-threads={props.askedThreads}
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
          {props.children(open)}
        </div>
      </WorkLogDetails>
    </WorkLogRow>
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
  const answered = useAnsweredThreadIds(source.ask);
  const missing = source.waitingFor.filter(({ threadId }) => !answered.includes(threadId));
  return (
    <SeveralThreadsRow {...props} itemType="notification" startsOpen={startsOpen(source)}>
      {(open) => (
        <>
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
          {missing.length > 0 ? <ThreadLinks label="Still waiting for" threads={missing} /> : null}
        </>
      )}
    </SeveralThreadsRow>
  );
}

/** What the user sent to several threads, in the thread where the replies arrive. */
export function AskedThreadsRow(props: {
  readonly id: string;
  readonly asked: OrchestrationV2AskedThreads;
  readonly createdAt: string;
  readonly onToggle: ((collapsed: boolean) => void) | undefined;
}) {
  const { text, threads } = props.asked;
  const ctx = use(TimelineRowCtx);
  const missed = threads.filter(({ state }) => state === "unsent");
  const reached = threads.filter(({ state }) => state !== "unsent");
  const waiting = reached.filter(({ state }) => state === undefined || state === "sending");
  const answered = reached.filter(({ state }) => state === "answered");
  const count = (list: typeof threads) =>
    `${list.length} ${list.length === 1 ? "thread" : "threads"}`;
  return (
    <SeveralThreadsRow
      {...props}
      itemType="system_notice"
      summary={
        threads.some(({ state }) => state === "sending")
          ? `Sending to ${count(reached)}`
          : reached.length === 0
            ? `Not sent to ${count(missed)}`
            : `Sent to ${count(reached)}`
      }
      startsOpen={isShortText(text)}
      askedThreads={props.asked.ask}
    >
      {(open) => (
        <>
          {open ? (
            <ChatMarkdown
              className="text-foreground"
              text={text}
              cwd={ctx.markdownCwd}
              threadRef={ctx.threadRef ?? undefined}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onImageExpand={ctx.onImageExpand}
              lineBreaks
            />
          ) : (
            <span className="min-w-0 truncate text-muted-foreground">{firstLine(text)}</span>
          )}
          <div className="flex flex-col gap-1">
            {waiting.length > 0 ? (
              <ThreadLinks
                label="Replies arrive here. Waiting for"
                threads={waiting}
                showHindrance
              />
            ) : null}
            {answered.length > 0 ? (
              <ThreadLinks
                label="Answered, passed on together with the others:"
                threads={answered}
              />
            ) : null}
            {reached.length > 0 && waiting.length === 0 && answered.length === 0 ? (
              <ThreadLinks label="Sent to" threads={reached} />
            ) : null}
            {missed.length > 0 ? <ThreadLinks label="Not sent to" threads={missed} /> : null}
          </div>
        </>
      )}
    </SeveralThreadsRow>
  );
}
