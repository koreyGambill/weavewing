import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type ScopedThreadRef, ThreadId } from "@weave/contracts";
import { type ReactNode, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { formatSideToolTime } from "../SideToolFrame";
import { StartTruncatedPath } from "../StartTruncatedPath";
import { ThreadGlyph } from "../ThreadGlyph";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useOpenLibraryFile } from "./LibraryFileLink";
import { LibraryRowMenu } from "./LibraryRowMenu";
import { type LibraryQuestion, questionKey } from "./librarySearchStore";
import {
  kindOf,
  type LibraryThing,
  type LibraryViewed,
  SHOWN_KIND,
  ThingIcon,
  ThingTitle,
  thingPlaceOf,
  threadOf,
  titleOf,
  useShowEntry,
} from "./LibraryThing";
import { lineLabel, LinkMentions } from "./LinkMentions";

export function LibraryRow({
  item,
  threadRef,
  showsThread,
  computer,
  utc,
  question,
  onView,
  onOpenArtifact,
  copy,
  pinButton,
}: {
  readonly item: LibraryThing;
  /** The thread the Library is open on. */
  readonly threadRef: ScopedThreadRef;
  readonly showsThread: boolean;
  /** Named only while several computers are searched. */
  readonly computer: string | null;
  readonly utc: boolean;
  /** What the list was asked, which its mentions follow. */
  readonly question: LibraryQuestion;
  readonly onView: (viewed: LibraryViewed) => void;
  readonly onOpenArtifact: () => void;
  readonly copy: (value: string) => void;
  /** Absent where its computer keeps no pins. */
  readonly pinButton: ReactNode;
}) {
  const { id, entry, own } = item;
  const nowMinute = useNowMinute();
  const show = useShowEntry();
  const kind = kindOf(item);
  const title = titleOf(item);
  const [showsMentions, setShowsMentions] = useState(false);
  const openFile = useOpenLibraryFile();
  // An uploaded picture is found by its message alone, and an older server names no keys.
  const mentionKeys = entry?.attachmentId === undefined ? (entry?.linkKeys ?? []) : [];
  const toggleMentions = () => setShowsMentions(!showsMentions);
  const at = entry?.at ?? own?.added;

  const facts: ReactNode[] = [];
  if (showsThread && entry)
    facts.push(
      <span key="thread" data-shrinks className="flex min-w-0 items-center gap-1">
        <ThreadGlyph
          threadId={entry.threadId}
          seed={entry.glyphSeed}
          decorative
          className="size-3.5 shrink-0"
        />
        <span className="sr-only">Thread </span>
        <span className="truncate">{entry.threadTitle}</span>
      </span>,
    );
  if (computer !== null)
    facts.push(
      <span key="computer" data-shrinks className="truncate">
        {computer}
      </span>,
    );
  if (own?.relation) facts.push(own.relation);
  if (own?.about)
    facts.push(
      <Tooltip key="about">
        <TooltipTrigger render={<span data-shrinks className="relative z-1 min-w-0 truncate" />}>
          {own.about}
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 wrap-anywhere">{own.about}</TooltipPopup>
      </Tooltip>,
    );
  const place = thingPlaceOf(item);
  if (place)
    facts.push(
      <span
        key="place"
        data-shrinks
        // Beside a thread's name, a narrow row has room for neither.
        data-wants-room={showsThread || undefined}
        className="relative z-1 flex min-w-0"
      >
        <StartTruncatedPath path={place.short} full={place.full} />
      </span>,
    );
  if (kind === "ticket") facts.push("Ticket");
  const standing = own?.standing ?? entry?.pullRequest?.state;
  if (standing) facts.push(standing.charAt(0).toUpperCase() + standing.slice(1));
  if (entry?.range) facts.push(lineLabel(entry.range));
  if ((entry?.version ?? 1) > 1) facts.push(`Version ${entry!.version}`);
  if ((entry?.mentions ?? 1) > 1)
    facts.push(
      mentionKeys.length === 0 ? (
        `${entry!.mentions} mentions`
      ) : (
        <button
          key="mentions"
          type="button"
          aria-expanded={showsMentions}
          className="relative z-1 cursor-pointer rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={toggleMentions}
        >
          {entry!.mentions} mentions
        </button>
      ),
    );
  if (at)
    facts.push(
      <Tooltip key="at">
        <TooltipTrigger render={<time dateTime={at} className="relative z-1" />}>
          {formatElapsedDurationLabel(at, minuteTickMs(nowMinute))}
        </TooltipTrigger>
        <TooltipPopup>
          {formatSideToolTime(at, utc)}
          {utc ? " UTC" : null}
        </TooltipPopup>
      </Tooltip>,
    );
  const questions = entry?.unansweredQuestions ?? 0;
  return (
    <li className="[contain-intrinsic-size:auto_52px] [content-visibility:auto]">
      <div className="group/row relative flex h-13 min-w-0 items-center gap-2.5 rounded-md px-2 hover:bg-muted/50">
        <ThingIcon kind={kind} entry={entry} />
        <div className="min-w-0 flex-1">
          <span className="sr-only">{SHOWN_KIND[kind].one}: </span>
          <ThingTitle
            id={id}
            title={title}
            kind={kind}
            entry={entry}
            threadRef={threadRef}
            href={own?.href ?? own?.copyValue}
            opens={
              entry
                ? undefined
                : own.kind === "thread"
                  ? scopeThreadRef(
                      threadRef.environmentId,
                      ThreadId.make(own.key.slice("thread:".length)),
                    )
                  : own.opens
            }
            hint={{ subagent: own?.relation === "Delegated to", title }}
            onView={onView}
            onOpenArtifact={onOpenArtifact}
          />
          <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {facts.map((fact, index) => (
              <span
                // oxlint-disable-next-line react/no-array-index-key -- the facts of a row have a fixed order
                key={index}
                className="flex min-w-0 shrink-0 gap-1 has-data-shrinks:shrink @max-[340px]/side-tool:has-data-wants-room:hidden"
              >
                {index > 0 && <span aria-hidden>·</span>}
                {typeof fact === "string" ? <span>{fact}</span> : fact}
              </span>
            ))}
          </div>
        </div>
        {questions > 0 && (
          <Badge size="sm" variant="warning">
            {questions}
            <span className="sr-only">
              {questions === 1 ? " question to answer" : " questions to answer"}
            </span>
          </Badge>
        )}
        {/* Over the row's end, so a title keeps the whole width until a pointer comes near. */}
        <span className="absolute end-1.5 z-1 flex items-center rounded-md bg-popover opacity-0 shadow-xs group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
          {pinButton}
          <LibraryRowMenu
            title={title}
            kind={kind}
            entry={entry}
            own={own}
            thread={entry ? threadOf(entry) : null}
            mentions={
              mentionKeys.length === 0 ? null : { shown: showsMentions, toggle: toggleMentions }
            }
            copy={copy}
            onShowThread={() => entry && show(entry)}
          />
        </span>
      </div>
      {showsMentions && entry ? (
        <div className="ms-14 border-s ps-2.5 pe-2 pb-1.5 text-xs">
          {mentionKeys.map((key) => (
            <LinkMentions
              // Cursors belong to the filter they came from.
              key={`${key} ${questionKey(question)}`}
              linkKey={key}
              environmentId={entry.environmentId}
              input={{
                scope: question.thread
                  ? { _tag: "thread", threadId: question.thread.threadId }
                  : { _tag: "all" },
                order: question.oldest ? "oldest" : "newest",
                ...question.bounds,
              }}
              utc={utc}
              onOpenRange={
                kind === "file"
                  ? ({ threadId, messageId }, range) =>
                      void openFile(
                        {
                          source: scopeThreadRef(entry.environmentId, threadId),
                          path: entry.target!,
                          range,
                        },
                        messageId,
                      )
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
    </li>
  );
}
