import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import { type ScopedThreadRef, ThreadId } from "@weave/contracts";
import {
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  LinkIcon,
  type LucideIcon,
  MessagesSquareIcon,
  PanelsTopLeftIcon,
  TicketIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAssetUrlIssuer, useAssetUrlState } from "../../assets/assetUrls";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { useStableCallback } from "../../hooks/useStableCallback";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { useRevealFlagSource } from "../flags/threadFlags-web-state";
import { pictureResource } from "../initiative/GoalPictureGallery";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { formatSideToolTime } from "../SideToolFrame";
import { ThreadGlyph } from "../ThreadGlyph";
import { ThreadOpenLink, useOpenThread } from "../ThreadOpenLink";
import { type LinkRow, linkOpensInWorkspace } from "../ThreadToolViews";
import { Badge } from "../ui/badge";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { LibraryFileLink, useOpenLibraryFile } from "./LibraryFileLink";
import { LibraryRowMenu } from "./LibraryRowMenu";
import { type LibraryQuestion, questionKey } from "./librarySearchStore";
import { lineLabel, LinkMentions } from "./LinkMentions";
import { type LibraryItem, ownKind, type ShownKind } from "./libraryItems.logic";

export const SHOWN_KIND: {
  readonly [Kind in ShownKind]: {
    readonly label: string;
    readonly one: string;
    readonly Icon: LucideIcon;
  };
} = {
  document: { label: "Documents", one: "Document", Icon: FileTextIcon },
  picture: { label: "Pictures", one: "Picture", Icon: ImageIcon },
  file: { label: "Files", one: "File", Icon: FileIcon },
  link: { label: "Links", one: "Link", Icon: LinkIcon },
  "pull-request": {
    label: "Pull requests",
    one: "Pull request",
    Icon: PullRequestGlyph.pullRequest,
  },
  ticket: { label: "Tickets", one: "Ticket", Icon: TicketIcon },
  thread: { label: "Related threads", one: "Thread", Icon: MessagesSquareIcon },
};

export type LibraryThing = LibraryItem<LinkRow>;

export const threadOf = (entry: ScopedLibraryEntry) =>
  scopeThreadRef(entry.environmentId, entry.threadId);

export const pictureOf = (entry: ScopedLibraryEntry) => ({
  name: entry.title,
  thread: threadOf(entry),
  ...(entry.target === undefined ? {} : { path: entry.target }),
  ...(entry.attachmentId === undefined ? {} : { attachmentId: entry.attachmentId }),
});

function kindOf({ entry, own }: LibraryThing): ShownKind {
  if (entry === undefined) return ownKind(own);
  return entry.kind === "artifact" || entry.kind === "page" ? "document" : entry.kind;
}

/** What a copy of a thing puts on the clipboard. */
export const copyValueOf = ({ entry, own }: LibraryThing) =>
  entry === undefined ? (own.copyValue ?? own.copyText) : (entry.target ?? entry.title);

const isWebUrl = (value: string | undefined): value is string =>
  value !== undefined && /^https?:/i.test(value);

/** What to open over the list. */
export type LibraryViewed =
  | { readonly kind: "picture"; readonly entry: ScopedLibraryEntry }
  | { readonly kind: "page"; readonly entry: ScopedLibraryEntry; readonly src: string };

function PictureThumbnail({ entry }: { readonly entry: ScopedLibraryEntry }) {
  const url = useAssetUrlState(entry.environmentId, pictureResource(pictureOf(entry)));
  const [broken, setBroken] = useState(false);
  return url._tag === "Success" && !broken ? (
    <img
      src={url.url}
      alt=""
      loading="lazy"
      decoding="async"
      className="size-full object-cover object-left-top"
      onError={() => setBroken(true)}
    />
  ) : (
    <ImageIcon aria-hidden className="size-4" />
  );
}

/** Mounts its picture only near the screen, since each one asks the server for an address. */
function Thumbnail({ item }: { readonly item: LibraryThing }) {
  const { entry } = item;
  const [near, setNear] = useState(false);
  const Icon =
    entry?.kind === "page"
      ? PanelsTopLeftIcon
      : entry?.format === "html"
        ? FileCodeIcon
        : SHOWN_KIND[kindOf(item)].Icon;
  const watch = useStableCallback((frame: HTMLSpanElement | null) => {
    if (!frame || entry?.kind !== "picture") return;
    const observer = new IntersectionObserver(
      ([seen]) => {
        if (!seen?.isIntersecting) return;
        observer.disconnect();
        setNear(true);
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  });
  return (
    <span
      ref={watch}
      className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-muted/40 text-muted-foreground"
    >
      {near && entry ? <PictureThumbnail entry={entry} /> : <Icon aria-hidden className="size-4" />}
    </span>
  );
}

// The whole row is the target; its menu sits above it.
const TITLE =
  "block w-full cursor-pointer truncate text-left text-sm leading-5 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring";

function WebTitle({
  href,
  source,
  threadRef,
  rowId,
  children,
}: {
  readonly href: string;
  /** Where it was found, whose computer knows its project. */
  readonly source: ScopedThreadRef;
  /** The thread it opens beside. */
  readonly threadRef: ScopedThreadRef;
  readonly rowId: string;
  readonly children: string;
}) {
  const openPrLink = useOpenPrLink(source, threadRef);
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      data-row={rowId}
      className={TITLE}
      {...(linkOpensInWorkspace(href)
        ? { onClick: (event: React.MouseEvent<HTMLAnchorElement>) => openPrLink(event, href) }
        : {})}
    >
      {children}
    </a>
  );
}

function useOpenEntry(
  entry: ScopedLibraryEntry | undefined,
  onView: (viewed: LibraryViewed) => void,
  onOpenArtifact: () => void,
  showThread: () => void,
) {
  const issueUrl = useAssetUrlIssuer(entry?.environmentId ?? null);
  const unavailable = (error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Page unavailable",
        description: error instanceof Error ? error.message : "Reconnect and try again.",
      }),
    );
  return async () => {
    if (entry?.kind === "artifact") onOpenArtifact();
    else if (entry?.kind === "picture") onView({ kind: "picture", entry });
    else if (entry?.kind === "page")
      try {
        const src = await issueUrl({
          _tag: "attachment",
          attachmentId: entry.attachmentId!,
          fileName: "page.html",
          mimeType: "text/html",
          disposition: "inline",
        });
        if (src === null) unavailable(null);
        else onView({ kind: "page", entry, src });
      } catch (error) {
        unavailable(error);
      }
    else showThread();
  };
}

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
}) {
  const { id, entry, own } = item;
  const nowMinute = useNowMinute();
  const reveal = useRevealFlagSource();
  const openThread = useOpenThread();
  const kind = kindOf(item);
  const title = own?.name ?? entry?.title ?? own!.label;
  const [showsMentions, setShowsMentions] = useState(false);
  const openFile = useOpenLibraryFile();
  // An uploaded picture is found by its message alone, and an older server names no keys.
  const mentionKeys = entry?.attachmentId === undefined ? (entry?.linkKeys ?? []) : [];
  const toggleMentions = () => setShowsMentions(!showsMentions);
  const at = entry?.at ?? own?.added;
  const showThread = () => {
    if (entry === undefined) return;
    if (entry.messageId === undefined) openThread(threadOf(entry));
    else reveal(threadOf(entry), { messageId: entry.messageId });
  };
  const open = useOpenEntry(entry, onView, onOpenArtifact, showThread);
  const target = entry?.target ?? own?.copyValue;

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
        <Thumbnail item={item} />
        <div className="min-w-0 flex-1">
          <span className="sr-only">{SHOWN_KIND[kind].one}: </span>
          {(kind === "link" || kind === "pull-request") && isWebUrl(target) ? (
            <WebTitle
              href={target}
              source={entry ? threadOf(entry) : threadRef}
              threadRef={threadRef}
              rowId={id}
            >
              {title}
            </WebTitle>
          ) : kind === "file" && entry?.target !== undefined ? (
            <LibraryFileLink
              source={threadOf(entry)}
              path={entry.target}
              range={entry.range}
              messageId={entry.messageId}
              rowId={id}
              className={TITLE}
            >
              {title}
            </LibraryFileLink>
          ) : entry ? (
            <button type="button" data-row={id} className={TITLE} onClick={() => void open()}>
              {title}
            </button>
          ) : own.kind === "thread" ? (
            <ThreadOpenLink
              thread={scopeThreadRef(
                threadRef.environmentId,
                ThreadId.make(own.key.slice("thread:".length)),
              )}
              hint={{ subagent: own.relation === "Delegated to", title }}
              data-row={id}
              className={TITLE}
            >
              {title}
            </ThreadOpenLink>
          ) : typeof own.opens === "function" ? (
            <button type="button" data-row={id} className={TITLE} onClick={own.opens}>
              {title}
            </button>
          ) : own.opens ? (
            <ThreadOpenLink thread={own.opens} data-row={id} className={TITLE}>
              {title}
            </ThreadOpenLink>
          ) : isWebUrl(own.href) ? (
            <WebTitle href={own.href} source={threadRef} threadRef={threadRef} rowId={id}>
              {title}
            </WebTitle>
          ) : (
            <span className="block truncate text-sm leading-5">{title}</span>
          )}
          <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {facts.map((fact, index) => (
              <span
                // oxlint-disable-next-line react/no-array-index-key -- the facts of a row have a fixed order
                key={index}
                className="flex min-w-0 shrink-0 gap-1 has-data-shrinks:shrink"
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
            onShowThread={showThread}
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
