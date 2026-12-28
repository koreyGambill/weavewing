import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  LIBRARY_PAGE_ROWS,
  libraryRowId,
  nextLibraryPages,
  type ScopedLibraryEntry,
} from "@weave/client-runtime/state/library";
import { EnvironmentId, type LibraryKind, type ScopedThreadRef, ThreadId } from "@weave/contracts";
import { HTML_RENDER_COLUMN_WIDTH } from "@weave/shared/htmlRender";
import { indexedLinkTitle } from "@weave/shared/messageLinks";
import {
  ChevronLeftIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  LinkIcon,
  type LucideIcon,
  MessageSquareIcon,
  PanelsTopLeftIcon,
  TicketIcon,
  SearchIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { Atom } from "effect/reactivity";

import { useAssetUrlIssuer, useAssetUrlState } from "../../assets/assetUrls";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { environmentConnected, useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { formatElapsedDurationLabel } from "../../timestampFormat";
import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { useRevealFlagSource } from "../flags/threadFlags-web-state";
import { pictureResource, PictureViewer } from "../initiative/GoalPictureGallery";
import { ArtifactsPanel } from "../reviews/ThreadWorkspacePanel";
import { SideToolEmpty, SideToolTabs } from "../SideToolFrame";
import { ThreadGlyph } from "../ThreadGlyph";
import { useOpenThread } from "../ThreadOpenLink";
import { ExternalToolLink, linkOpensInWorkspace, PullRequestToolLink } from "../ThreadToolViews";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { LibraryFileLink } from "./LibraryFileLink";
import {
  holdLibraryRows,
  type LibraryShow,
  loadMoreLibrary,
  refreshLibrary,
  retryLibrary,
  searchLibrary,
  showLateLibraryRows,
  stopLibrarySearch,
  useLibrarySearchStore,
} from "./librarySearchStore";

const SHOW: ReadonlyArray<{ readonly value: LibraryShow; readonly label: string }> = [
  { value: "all", label: "All" },
  { value: "artifact", label: "Artifacts" },
  { value: "page", label: "Pages" },
  { value: "picture", label: "Pictures" },
  { value: "file", label: "Files" },
  { value: "link", label: "Links" },
];

const KIND: Record<LibraryKind, { readonly label: string; readonly Icon: LucideIcon }> = {
  artifact: { label: "Artifact", Icon: FileTextIcon },
  page: { label: "Page", Icon: PanelsTopLeftIcon },
  picture: { label: "Picture", Icon: ImageIcon },
  file: { label: "File", Icon: FileIcon },
  link: { label: "Link", Icon: LinkIcon },
  "pull-request": { label: "Pull request", Icon: LinkIcon },
  ticket: { label: "Ticket", Icon: TicketIcon },
};

const threadOf = (entry: ScopedLibraryEntry) => scopeThreadRef(entry.environmentId, entry.threadId);

const pictureOf = (entry: ScopedLibraryEntry) => ({
  name: entry.title,
  thread: threadOf(entry),
  ...(entry.target === undefined ? {} : { path: entry.target }),
  ...(entry.attachmentId === undefined ? {} : { attachmentId: entry.attachmentId }),
});

/** Which saved computers can be searched now, and why the others are missing. */
function useLibraryComputers() {
  const { environments } = useEnvironments();
  const enabled = environments.filter(({ entry }) => entry.enabled);
  const connected = enabled.filter(environmentConnected);
  const supported = connected.filter(
    ({ serverConfig }) => serverConfig?.environment.capabilities.librarySearch === true,
  );
  const supportedKey = supported.map(({ environmentId }) => environmentId).join("\n");
  const allowed = useAtomValue(allowedAtom(supportedKey));
  const names = (group: typeof environments) => group.map(({ label }) => label);
  return {
    searched: supported.filter(({ environmentId }) => allowed.has(environmentId)),
    offline: names(enabled.filter((environment) => !environmentConnected(environment))),
    outdated: names(
      connected.filter(
        ({ serverConfig }) =>
          serverConfig !== null && serverConfig.environment.capabilities.librarySearch !== true,
      ),
    ),
    refused: names(supported.filter(({ environmentId }) => !allowed.has(environmentId))),
  };
}

const allowedAtom = Atom.family((key: string) =>
  Atom.make(
    (get) =>
      new Set(
        splitIds(key).filter((id) =>
          get(orchestrationEnvironment.librarySearch.permissionAtom(id)),
        ),
      ),
  ),
);

const splitIds = (key: string) =>
  key
    .split("\n")
    .filter(Boolean)
    .map((id) => EnvironmentId.make(id));

const listed = (names: ReadonlyArray<string>) => new Intl.ListFormat("en").format(names);

/**
 * Everything agents made or pointed to in any thread of any connected computer: one search,
 * newest first. A result opens over the list, which keeps its text and scroll position.
 */
export function LibraryEverything({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { text, focusField, show, opened, answered, rows, late, sources } = useLibrarySearchStore();
  const field = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a command elsewhere asked for the cursor, once the field exists
  useEffect(() => {
    if (!focusField || !field.current) return;
    field.current.focus();
    field.current.select();
    useLibrarySearchStore.setState({ focusField: false });
  }, [focusField]);
  const query = useDebouncedValue(text.trim(), 120);
  const computers = useLibraryComputers();
  const searched = computers.searched.map(({ environmentId }) => environmentId);
  const searchedKey = searched.join("\n");
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks each computer once the typed text settles, and again when another one connects
  useEffect(() => {
    searchLibrary(query, show, splitIds(searchedKey));
  }, [query, show, searchedKey]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window focus listener: agents went on making things meanwhile
  useEffect(() => {
    window.addEventListener("focus", refreshLibrary);
    return () => window.removeEventListener("focus", refreshLibrary);
  }, []);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the servers stop searching once this view is gone
  useEffect(() => stopLibrarySearch, []);
  const [viewed, setViewed] = useState<
    | { readonly kind: "picture"; readonly entry: ScopedLibraryEntry }
    | { readonly kind: "page"; readonly entry: ScopedLibraryEntry; readonly src: string }
    | null
  >(null);

  // The row an artifact was opened from: focus moves to the way back, and then to the row again.
  const openedFrom = useRef<string | null>(null);
  const focusWayBack = useStableCallback((button: HTMLButtonElement | null) => {
    if (openedFrom.current !== null) button?.focus();
  });

  if (opened !== null) {
    const thread = scopeThreadRef(opened.environmentId, ThreadId.make(opened.threadId));
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-2.5 py-2">
        <Button
          ref={focusWayBack}
          variant="ghost"
          size="xs"
          className="self-start"
          onClick={() => useLibrarySearchStore.setState({ opened: null })}
        >
          <ChevronLeftIcon />
          Back to results
        </Button>
        <ArtifactsPanel
          key={opened.artifactId}
          inSidebar
          threadRef={thread}
          selectedId={opened.artifactId}
          workspaceMutationId={null}
          composerDraftTarget={thread}
        />
      </div>
    );
  }

  const settled = answered === `${show}\n${query}` && query === text.trim();
  const more = settled && nextLibraryPages(sources).length > 0;
  const missing = [
    ...(computers.offline.length > 0
      ? [`${listed(computers.offline)} ${computers.offline.length === 1 ? "is" : "are"} offline.`]
      : []),
    ...(computers.outdated.length > 0
      ? [`${listed(computers.outdated)} must be updated first.`]
      : []),
    ...(computers.refused.length > 0
      ? [`This device may not read threads on ${listed(computers.refused)}.`]
      : []),
  ];
  const failedNames = computers.searched
    .filter(({ environmentId }) => sources.get(environmentId)?.status === "failed")
    .map(({ label }) => label);
  // A rare word takes several requests to fill the first rows.
  const looking =
    settled &&
    [...sources.values()].some(
      (source) =>
        source.looking || (source.status === "waiting" && rows.length < LIBRARY_PAGE_ROWS),
    );
  const selectShow = (value: unknown) => {
    const next = SHOW.find((entry) => entry.value === value);
    if (next) useLibrarySearchStore.setState({ show: next.value });
  };

  return (
    <Tabs.Root
      value={show}
      onValueChange={selectShow}
      className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2 pb-1.5">
        <InputGroup className="min-w-40 flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            ref={field}
            type="search"
            size="sm"
            aria-label="Search everything agents made"
            placeholder="Search all threads"
            value={text}
            onChange={(event) =>
              useLibrarySearchStore.setState({ text: event.currentTarget.value })
            }
          />
        </InputGroup>
        <SideToolTabs label="Kind" tabs={SHOW} value={show} onChange={selectShow} />
      </div>
      <Tabs.Panel value={show} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
        {missing.length > 0 ? (
          <p role="status" className="shrink-0 border-b px-3 py-1.5 text-xs text-muted-foreground">
            Not searched: {missing.join(" ")}
          </p>
        ) : null}
        {failedNames.length > 0 ? (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs"
          >
            <span className="min-w-0 flex-1">Could not search {listed(failedNames)}.</span>
            <Button size="xs" variant="outline" onClick={retryLibrary}>
              Retry
            </Button>
          </div>
        ) : null}
        {looking ? (
          <p role="status" className="shrink-0 border-b px-3 py-1.5 text-xs text-muted-foreground">
            Still going through your messages and documents, so some things may be missing.
          </p>
        ) : null}
        {settled && late > 0 ? (
          <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
            <span role="status" className="min-w-0 flex-1">
              {late === 1 ? "1 more result has arrived." : `${late} more results have arrived.`}
            </span>
            <Button size="xs" variant="outline" onClick={showLateLibraryRows}>
              Show
            </Button>
          </div>
        ) : null}
        {rows.length > 0 ? (
          <ul
            aria-label="Results"
            aria-busy={!settled || undefined}
            className="min-h-0 flex-1 overflow-y-auto px-1 py-1"
            ref={(list) => {
              if (!list) return;
              list.scrollTop = useLibrarySearchStore.getState().scrollTop;
              if (openedFrom.current === null) return;
              list
                .querySelector<HTMLElement>(`[data-row="${CSS.escape(openedFrom.current)}"]`)
                ?.focus({ preventScroll: true });
              openedFrom.current = null;
            }}
            onPointerDown={holdLibraryRows}
            onFocus={holdLibraryRows}
            onScroll={({ currentTarget: { scrollTop } }) => {
              // A new search puts the list back to its top, which nobody scrolled to.
              if (scrollTop > 0) holdLibraryRows();
              useLibrarySearchStore.setState({ scrollTop });
            }}
          >
            {rows.map((entry) => (
              <LibraryRow
                key={libraryRowId(entry)}
                entry={entry}
                threadRef={threadRef}
                computer={
                  computers.searched.length > 1
                    ? (computers.searched.find(
                        ({ environmentId }) => environmentId === entry.environmentId,
                      )?.label ?? null)
                    : null
                }
                onView={setViewed}
                onOpenArtifact={() => {
                  openedFrom.current = libraryRowId(entry);
                  useLibrarySearchStore.setState({
                    opened: {
                      environmentId: entry.environmentId,
                      threadId: entry.threadId,
                      artifactId: entry.artifactId!,
                    },
                  });
                }}
              />
            ))}
            {more ? <MoreResults onMore={loadMoreLibrary} /> : null}
          </ul>
        ) : !settled || looking ? (
          <SideToolEmpty icon={<SearchIcon />}>
            {searched.length === 0 ? "No connected computer can be searched." : "Searching…"}
          </SideToolEmpty>
        ) : failedNames.length > 0 ? null : (
          <SideToolEmpty
            icon={<SearchIcon />}
            action={
              query !== "" || show !== "all" ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => useLibrarySearchStore.setState({ text: "", show: "all" })}
                >
                  Clear search
                </Button>
              ) : null
            }
          >
            {query === ""
              ? "What agents make in any thread appears here."
              : missing.length === 0
                ? `Nothing matches “${query}”.`
                : `Nothing matches “${query}” on ${listed(computers.searched.map(({ label }) => label))}.`}
          </SideToolEmpty>
        )}
      </Tabs.Panel>
      {viewed?.kind === "picture" ? (
        <PictureViewer
          files={[pictureOf(viewed.entry)]}
          index={0}
          environmentId={viewed.entry.environmentId}
          onClose={() => setViewed(null)}
        />
      ) : null}
      {viewed?.kind === "page" ? (
        <HtmlRenderDialog
          src={viewed.src}
          htmlRender={{
            attachmentId: viewed.entry.attachmentId!,
            title: viewed.entry.title,
            height: HTML_RENDER_COLUMN_WIDTH,
          }}
          threadRef={threadOf(viewed.entry)}
          onClose={() => setViewed(null)}
        />
      ) : null}
    </Tabs.Root>
  );
}

/** Asks for the next page as the end of the list scrolls near, or on request. */
function MoreResults({ onMore }: { readonly onMore: () => void }) {
  const requestMore = useStableCallback(onMore);
  return (
    <li
      ref={(row) => {
        if (!row) return;
        const observer = new IntersectionObserver(
          ([entry]) => {
            if (entry?.isIntersecting) requestMore();
          },
          { root: row.parentElement, rootMargin: "600px 0px" },
        );
        observer.observe(row);
        return () => observer.disconnect();
      }}
      className="px-2 py-1"
    >
      <Button size="xs" variant="ghost-muted" onClick={requestMore}>
        Show more
      </Button>
    </li>
  );
}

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
function Thumbnail({ entry }: { readonly entry: ScopedLibraryEntry }) {
  const [near, setNear] = useState(false);
  const { Icon } = KIND[entry.kind];
  const watch = useStableCallback((frame: HTMLSpanElement | null) => {
    if (!frame || entry.kind !== "picture") return;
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
      {near ? <PictureThumbnail entry={entry} /> : <Icon aria-hidden className="size-4" />}
    </span>
  );
}

function LibraryRow({
  entry,
  threadRef,
  computer,
  onView,
  onOpenArtifact,
}: {
  readonly entry: ScopedLibraryEntry;
  /** The thread the Library is open on. */
  readonly threadRef: ScopedThreadRef;
  /** Named only while several computers are searched. */
  readonly computer: string | null;
  readonly onView: (
    viewed:
      | { readonly kind: "picture"; readonly entry: ScopedLibraryEntry }
      | { readonly kind: "page"; readonly entry: ScopedLibraryEntry; readonly src: string },
  ) => void;
  readonly onOpenArtifact: () => void;
}) {
  const nowMinute = useNowMinute();
  const thread = threadOf(entry);
  const issueUrl = useAssetUrlIssuer(entry.environmentId);
  const reveal = useRevealFlagSource();
  const openThread = useOpenThread();
  const unavailable = (title: string, error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: error instanceof Error ? error.message : "Reconnect and try again.",
      }),
    );
  // Where a document or page came up is not recorded, and a guess could show the wrong message.
  const threadLabel = entry.messageId === undefined ? "Open thread" : "Show in conversation";
  const showThread = () => {
    if (entry.messageId === undefined) openThread(thread);
    else reveal(thread, { messageId: entry.messageId });
  };
  const open = async () => {
    switch (entry.kind) {
      case "artifact":
        onOpenArtifact();
        return;
      case "picture":
        onView({ kind: "picture", entry });
        return;
      case "page": {
        try {
          const src = await issueUrl({
            _tag: "attachment",
            attachmentId: entry.attachmentId!,
            fileName: "page.html",
            mimeType: "text/html",
            disposition: "inline",
          });
          if (src === null) unavailable("Page unavailable", null);
          else onView({ kind: "page", entry, src });
        } catch (error) {
          unavailable("Page unavailable", error);
        }
        return;
      }
      default:
        return;
    }
  };
  const elapsed = formatElapsedDurationLabel(entry.at, minuteTickMs(nowMinute));
  const bareAddress =
    entry.kind === "link" && entry.title === indexedLinkTitle("web", entry.target!);
  return (
    <li className="group/row relative flex h-13 min-w-0 items-center gap-2.5 rounded-md px-2 [contain-intrinsic-size:auto_52px] [content-visibility:auto] hover:bg-muted/50">
      <Thumbnail entry={entry} />
      <div className="min-w-0 flex-1">
        {entry.kind === "link" ? (
          <div className="min-w-0 truncate text-sm leading-5">
            {linkOpensInWorkspace(entry.target!) ? (
              <PullRequestToolLink
                href={entry.target!}
                threadRef={threadRef}
                monospace={bareAddress}
              >
                {entry.title}
              </PullRequestToolLink>
            ) : (
              <ExternalToolLink href={entry.target!} monospace={bareAddress}>
                {entry.title}
              </ExternalToolLink>
            )}
          </div>
        ) : entry.kind === "file" && entry.target !== undefined ? (
          <LibraryFileLink
            source={thread}
            path={entry.target}
            range={entry.range}
            messageId={entry.messageId}
            rowId={libraryRowId(entry)}
            className="block w-full truncate text-left text-sm leading-5 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            {entry.title}
          </LibraryFileLink>
        ) : (
          <button
            type="button"
            data-row={libraryRowId(entry)}
            className="block w-full truncate text-left text-sm leading-5 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
            onClick={() => void open()}
          >
            {entry.title}
          </button>
        )}
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <ThreadGlyph
            threadId={entry.threadId}
            seed={entry.glyphSeed}
            decorative
            className="size-3.5 shrink-0"
          />
          <span className="sr-only">{KIND[entry.kind].label}, made in</span>
          <span className="min-w-0 truncate">{entry.threadTitle}</span>
          {computer === null ? null : (
            <span className="hidden max-w-2/5 shrink-0 truncate @min-[420px]/side-tool:inline">
              · {computer}
            </span>
          )}
          <span className="shrink-0">· {elapsed}</span>
        </div>
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={`${threadLabel}: ${entry.title}`}
              className="relative z-[1] shrink-0"
              onClick={showThread}
            />
          }
        >
          <MessageSquareIcon />
        </TooltipTrigger>
        <TooltipPopup>{threadLabel}</TooltipPopup>
      </Tooltip>
    </li>
  );
}
