import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { ScopedLibraryEntry } from "@weave/client-runtime/state/library";
import type { ScopedThreadRef } from "@weave/contracts";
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
import { type MouseEvent, useState } from "react";

import { useAssetUrlIssuer, useAssetUrlState } from "../../assets/assetUrls";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { useRevealFlagSource } from "../flags/threadFlags-web-state";
import { pictureResource } from "../initiative/GoalPictureGallery";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { ThreadOpenLink, useOpenThread } from "../ThreadOpenLink";
import { type LinkRow, linkOpensInWorkspace } from "../ThreadToolViews";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { LibraryFileLink } from "./LibraryFileLink";
import { copyLine, type LibraryItem, ownKind, placeOf, type ShownKind } from "./libraryItems.logic";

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

export const titleOf = ({ entry, own }: LibraryThing) => own?.name ?? entry?.title ?? own!.label;

export const threadOf = (entry: ScopedLibraryEntry) =>
  scopeThreadRef(entry.environmentId, entry.threadId);

export const pictureOf = (entry: ScopedLibraryEntry) => ({
  name: entry.title,
  thread: threadOf(entry),
  ...(entry.target === undefined ? {} : { path: entry.target }),
  ...(entry.attachmentId === undefined ? {} : { attachmentId: entry.attachmentId }),
});

export function kindOf({ entry, own }: LibraryThing): ShownKind {
  if (entry === undefined) return ownKind(own);
  return entry.kind === "artifact" || entry.kind === "page" ? "document" : entry.kind;
}

export const thingPlaceOf = (item: LibraryThing) =>
  placeOf(
    kindOf(item),
    titleOf(item),
    item.entry?.target ?? item.own?.copyValue,
    item.entry?.pullRequest?.repository,
  );

/** The line for a thing in a copy of the list. */
export const copyLineOf = (item: LibraryThing) => {
  const { entry, own } = item;
  return copyLine(
    titleOf(item),
    entry === undefined ? (own.copyValue ?? own.copyText) : entry.target,
    kindOf(item) === "ticket" ? own?.about : undefined,
  );
};

const isWebUrl = (value: string | undefined): value is string =>
  value !== undefined && /^https?:/i.test(value);

/** What to open over the list. */
export type LibraryViewed =
  | { readonly kind: "picture"; readonly entry: ScopedLibraryEntry }
  | { readonly kind: "page"; readonly entry: ScopedLibraryEntry; readonly src: string };

/** An address that failed is not tried again, but a new one is, as after a reconnect. */
function PictureThumbnail({
  entry,
  failedUrl,
  onFail,
}: {
  readonly entry: ScopedLibraryEntry;
  readonly failedUrl: string | null;
  readonly onFail: (url: string) => void;
}) {
  const url = useAssetUrlState(entry.environmentId, pictureResource(pictureOf(entry)));
  return url._tag === "Success" && url.url !== failedUrl ? (
    <img
      src={url.url}
      alt=""
      loading="lazy"
      decoding="async"
      className="size-full object-cover object-left-top"
      onError={() => onFail(url.url)}
    />
  ) : (
    <ImageIcon aria-hidden className="size-4" />
  );
}

/** Mounts its picture only near the screen, since each one asks the server for an address. */
export function ThingIcon({
  kind,
  entry,
  small = false,
}: {
  readonly kind: ShownKind;
  readonly entry: ScopedLibraryEntry | undefined;
  readonly small?: boolean;
}) {
  const [near, setNear] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const theme = useRenderedAppearance();
  const Icon =
    entry?.kind === "page"
      ? PanelsTopLeftIcon
      : entry?.format === "html"
        ? FileCodeIcon
        : SHOWN_KIND[kind].Icon;
  const watch = useStableCallback((frame: HTMLSpanElement | null) => {
    if (!frame || entry?.kind !== "picture") return;
    const observer = new IntersectionObserver(
      // A busy browser reports several places at once, the latest last.
      (places) => {
        if (!places.at(-1)?.isIntersecting) return;
        setNear(true);
        // Scrolled back to, so a failure that has passed by now does not stay.
        setFailedUrl(null);
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  });
  return (
    <span
      ref={watch}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-muted/40 text-muted-foreground",
        small ? "size-6" : "size-9",
      )}
    >
      {near && entry ? (
        <PictureThumbnail entry={entry} failedUrl={failedUrl} onFail={setFailedUrl} />
      ) : kind === "file" && entry?.target !== undefined ? (
        <PierreEntryIcon
          pathValue={entry.target}
          kind="file"
          theme={theme}
          className={small ? "size-3.5" : "size-4"}
        />
      ) : (
        <Icon aria-hidden className={small ? "size-3.5" : "size-4"} />
      )}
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
        ? { onClick: (event: MouseEvent<HTMLAnchorElement>) => openPrLink(event, href) }
        : {})}
    >
      {children}
    </a>
  );
}

/** Goes to the message that names a thing, or to its thread where that is not recorded. */
export function useShowEntry() {
  const reveal = useRevealFlagSource();
  const openThread = useOpenThread();
  return (entry: ScopedLibraryEntry) => {
    if (entry.messageId === undefined) openThread(threadOf(entry));
    else reveal(threadOf(entry), { messageId: entry.messageId });
  };
}

function useOpenEntry(
  entry: ScopedLibraryEntry | undefined,
  onView: (viewed: LibraryViewed) => void,
  onOpenArtifact: () => void,
) {
  const show = useShowEntry();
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
    else if (entry) show(entry);
  };
}

/** A thing's name, which opens it: over the list, in the app, or in the browser. */
export function ThingTitle({
  id,
  title,
  kind,
  entry,
  threadRef,
  href,
  opens,
  hint,
  onView,
  onOpenArtifact,
}: {
  readonly id: string;
  readonly title: string;
  readonly kind: ShownKind;
  readonly entry: ScopedLibraryEntry | undefined;
  /** The thread the Library is open on. */
  readonly threadRef: ScopedThreadRef;
  readonly href?: string | undefined;
  /** A thread or a place in the app, for what no search lists. */
  readonly opens?: ScopedThreadRef | (() => void) | undefined;
  readonly hint?: { readonly subagent: boolean; readonly title: string };
  readonly onView: (viewed: LibraryViewed) => void;
  readonly onOpenArtifact: () => void;
}) {
  const open = useOpenEntry(entry, onView, onOpenArtifact);
  const address = kind === "link" || kind === "pull-request" ? (entry?.target ?? href) : href;
  if (typeof opens === "function")
    return (
      <button type="button" data-row={id} className={TITLE} onClick={opens}>
        {title}
      </button>
    );
  if (opens)
    return (
      <ThreadOpenLink thread={opens} {...(hint ? { hint } : {})} data-row={id} className={TITLE}>
        {title}
      </ThreadOpenLink>
    );
  if ((entry === undefined || kind === "link" || kind === "pull-request") && isWebUrl(address))
    return (
      <WebTitle
        href={address}
        source={entry ? threadOf(entry) : threadRef}
        threadRef={threadRef}
        rowId={id}
      >
        {title}
      </WebTitle>
    );
  if (entry === undefined) return <span className="block truncate text-sm leading-5">{title}</span>;
  if (kind === "file" && entry.target !== undefined)
    return (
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
    );
  return (
    <button type="button" data-row={id} className={TITLE} onClick={() => void open()}>
      {title}
    </button>
  );
}
