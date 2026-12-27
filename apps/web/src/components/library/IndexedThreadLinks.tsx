import { Tabs } from "@base-ui/react/tabs";
import { useRouter } from "@tanstack/react-router";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { linkDateBounds } from "@weave/client-runtime/state/links";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type LinkEntry,
  type LinkKind,
  type LinksOccurrencesInput,
  type LinksOccurrencesResult,
  type LinksSearchInput,
  type ScopedThreadRef,
  type ThreadMark,
} from "@weave/contracts";
import { webLinkService, type WebLinkService } from "@weave/shared/workspaceMarks";
import { LinkIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { LibraryFileLink, useOpenLibraryFile } from "./LibraryFileLink";
import {
  SideToolCopyButton,
  SideToolEmpty,
  SideToolStrip,
  SideToolTabs,
  SideToolTime,
  SideToolUtcToggle,
  useSideToolCopy,
  useSideToolPreferences,
} from "../SideToolFrame";
import { selectLinks } from "../threadToolFilters.logic";
import {
  ALL_TIME,
  pinnedTicketFilter,
  customRange,
  hasBounds,
  isInverted,
  withinRange,
  type ChosenRange,
  type RangeChoice,
} from "./indexedLinks.logic";
import {
  ExternalToolLink,
  PullRequestToolLink,
  LinkRowsTable,
  LinkTableRow,
  linkClass,
  linkOpensInWorkspace,
  pullRequestKey,
  useLinksReveal,
  useThreadLinkRows,
  WorkspaceLinkMenuItem,
  type LinkRow,
} from "../ThreadToolViews";
import { ToolHeaderButton } from "../threadToolsHost";
import { CheckedLabel, ToolFilterMenuTrigger } from "../ToolFilterMenuTrigger";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "../ui/menu";

const PAGE_SIZE = 50;

export type LibraryLinksPosition = {
  readonly threadKey: string;
  readonly scope: Scope;
  readonly search: string;
  readonly kinds: ReadonlyArray<KindFilter>;
  readonly preset: ChosenRange;
  readonly customDays: typeof NO_DAYS;
  readonly pages: { readonly base: string; readonly cursors: ReadonlyArray<string> };
  readonly scrollTop: number;
};
/** How long to wait before searching again while the server is still indexing older messages. */
const INDEXING_RETRY_MS = 2_000;

/** What the list can be narrowed to: the index's link kinds, and this thread's own rows. */
type KindFilter = LinkKind | "thread";

const KINDS: ReadonlyArray<{ readonly value: KindFilter; readonly label: string }> = [
  { value: "github", label: "GitHub" },
  { value: "linear", label: "Linear" },
  { value: "slack", label: "Slack" },
  { value: "notion", label: "Notion" },
  { value: "web", label: "Other web links" },
  { value: "file", label: "Files" },
  { value: "ticket", label: "Tickets" },
  { value: "thread", label: "Related threads" },
];

const KIND_SERVICE: Record<LinkKind, string> = {
  ticket: "Bitwing",
  github: "GitHub",
  linear: "Linear",
  slack: "Slack",
  notion: "Notion",
  web: "Web",
  file: "File",
};

const SERVICE_KIND: Record<WebLinkService, LinkKind> = {
  GitHub: "github",
  Linear: "linear",
  Slack: "slack",
  Notion: "notion",
  Other: "web",
};

const RANGES: ReadonlyArray<{ readonly value: RangeChoice; readonly label: string }> = [
  { value: "1d", label: "Last day" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom range" },
];

const SCOPES = [
  { value: "thread", label: "This thread" },
  { value: "all", label: "All threads" },
] as const;
type Scope = (typeof SCOPES)[number]["value"];

const NO_DAYS = { from: "", until: "" };

function isLinkKind(kind: KindFilter): kind is LinkKind {
  return kind !== "thread";
}

function isWebUrl(value: string | undefined): value is string {
  return value !== undefined && /^https?:\/\//iu.test(value);
}

/** A web link as the index and a thread's annotations both spell it. */
function sameLink(url: string) {
  return url.replace(/\/+$/u, "");
}

/** Which kind filter a row of this thread's own links answers to, if any. */
function ownRowKind(row: LinkRow): KindFilter | null {
  switch (row.kind) {
    case "ticket":
    case "thread":
    case "file":
      return row.kind;
    case "pull-request":
      return "github";
    default:
      // Annotations carry no service, so the link's host decides, as the index decides it.
      return isWebUrl(row.copyValue) ? SERVICE_KIND[webLinkService(row.copyValue)] : null;
  }
}

/** What an indexed row duplicates among this thread's own rows: a pull request or an annotation. */
function duplicateKeys(target: string) {
  const pr = pullRequestKey(target);
  return pr === null ? [sameLink(target)] : [sameLink(target), pr];
}

function isInvalidCursor(failure: unknown) {
  return (
    typeof failure === "object" &&
    failure !== null &&
    "reason" in failure &&
    failure.reason === "invalid-cursor"
  );
}

/**
 * Links read from the environment's links index: this thread's or every thread's, filtered by
 * kind, text and time on the server and read a page at a time as the list scrolls. This thread's
 * own tickets, pull requests, environments, related threads and annotated links lead the list.
 */
export function IndexedThreadLinks(props: {
  threadRef: ScopedThreadRef;
  followsPanelReveal: boolean;
}) {
  const { environmentId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canSearch = useAtomValue(
    orchestrationEnvironment.linksSearch.permissionAtom(environmentId),
  );
  if (!canRead || !canSearch)
    return <SideToolEmpty icon={<LinkIcon />}>This connection cannot read links.</SideToolEmpty>;
  return <IndexedLinksList {...props} />;
}

function IndexedLinksList({
  threadRef,
  followsPanelReveal,
}: {
  threadRef: ScopedThreadRef;
  followsPanelReveal: boolean;
}) {
  const { environmentId } = threadRef;
  const canReadSources = useAtomValue(
    orchestrationEnvironment.linksOccurrences.permissionAtom(environmentId),
  );
  const router = useRouter();
  const threadKey = scopedThreadKey(threadRef);
  const remembered = router.history.location.state.libraryFileReturn?.links;
  const saved = remembered?.threadKey === threadKey ? remembered : undefined;
  const preferences = useSideToolPreferences();
  const { copy, isCopied } = useSideToolCopy();
  const theme = useRenderedAppearance();
  const [scope, setScope] = useState<Scope>(saved?.scope ?? "thread");
  const [search, setSearch] = useState(saved?.search ?? "");
  const query = useDebouncedValue(search.trim(), 250);
  const [kinds, setKinds] = useState<ReadonlyArray<KindFilter>>(saved?.kinds ?? []);
  const [preset, setPreset] = useState<ChosenRange>(saved?.preset ?? ALL_TIME);
  const [customDays, setCustomDays] = useState(saved?.customDays ?? NO_DAYS);
  const [laterPages, setLaterPages] = useState<{
    readonly base: string;
    readonly cursors: ReadonlyArray<string>;
    /** When the first page was asked for again; its old cursor waits for the new one. */
    readonly restartedAfter?: number;
  }>(saved?.pages ?? { base: "", cursors: [] });
  const list = useRef<HTMLDivElement>(null);
  const returnScroll = useRef(saved?.scrollTop ?? 0);
  const openFile = useOpenLibraryFile(() => ({
    threadKey,
    scope,
    search,
    kinds,
    preset,
    customDays,
    pages: { base: laterPages.base, cursors: laterPages.cursors },
    scrollTop: list.current ? (scrollParent(list.current)?.scrollTop ?? 0) : 0,
  }));
  const restoreScroll = useCallback((node: HTMLDivElement | null) => {
    list.current = node;
    if (!node || returnScroll.current === 0) return;
    const scroller = scrollParent(node);
    if (!scroller) return;
    const observer = new ResizeObserver(() => {
      if (scroller.scrollHeight - scroller.clientHeight < returnScroll.current) return;
      scroller.scrollTop = returnScroll.current;
      returnScroll.current = 0;
      observer.disconnect();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLinksReveal(followsPanelReveal, (threads) => {
    setScope("thread");
    setSearch("");
    setKinds(threads ? ["thread"] : []);
    setPreset(ALL_TIME);
    setCustomDays(NO_DAYS);
  });
  const own = useThreadLinkRows(threadRef, false, copy);
  const order = preferences.sort === "oldest" ? "oldest" : "newest";
  // Custom days follow the shown time zone, so they are read again whenever it changes.
  const range: ChosenRange =
    preset.choice === "custom"
      ? {
          choice: "custom",
          bounds: customRange(customDays.from, customDays.until, preferences.utc),
        }
      : preset;
  const inverted = isInverted(range);
  const serverKinds = kinds.filter(isLinkKind);
  // Only related threads come exclusively from the thread workspace.
  const searchesIndex = !inverted && (kinds.length === 0 || serverKinds.length > 0);
  const input: LinksSearchInput = {
    scope: scope === "thread" ? { _tag: "thread", threadId: threadRef.threadId } : { _tag: "all" },
    order,
    limit: PAGE_SIZE,
    ...(query ? { query } : {}),
    ...(serverKinds.length ? { kinds: serverKinds } : {}),
    ...range.bounds,
  };
  const first = useEnvironmentQuery(
    searchesIndex ? orchestrationEnvironment.linksSearch({ environmentId, input }) : null,
  );
  const indexReady = !searchesIndex || first.data !== null;
  const entriesOnFirstPage = searchesIndex ? (first.data?.entries ?? []) : [];
  const nextCursor = searchesIndex ? (first.data?.nextCursor ?? null) : null;

  // A later page's cursor belongs to the first page it followed, so a new first page restarts them.
  const pagesBase = `${JSON.stringify(input)}\n${nextCursor ?? ""}`;
  const laterCursors = nextCursor && laterPages.base === pagesBase ? laterPages.cursors : [];
  const more = (cursor: string) =>
    setLaterPages((current) => {
      const cursors = current.base === pagesBase ? current.cursors : [];
      return {
        base: pagesBase,
        cursors: cursors.includes(cursor) ? cursors : [...cursors, cursor],
      };
    });
  const restart = () => {
    setLaterPages({ base: "", cursors: [], restartedAfter: first.dataUpdatedAt });
    first.refresh();
  };
  const restarting =
    laterPages.restartedAfter !== undefined &&
    first.error === null &&
    first.dataUpdatedAt <= laterPages.restartedAfter;

  const { refresh: refreshFirst } = first;
  // Searching again restarts later pages, so a reader who has scrolled into them refreshes by hand.
  const retryIndexing =
    first.data?.indexing === true &&
    !first.isPending &&
    first.error === null &&
    laterCursors.length === 0;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- retry timer: nothing tells the client when the server finishes indexing older messages
  useEffect(() => {
    if (!retryIndexing) return;
    const timer = window.setTimeout(refreshFirst, INDEXING_RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [refreshFirst, retryIndexing]);

  const shell = useThreadShell(threadRef);
  const settledRun =
    scope === "thread" && shell !== null && shell.latestRun?.completedAt !== null
      ? `${shell.latestRun?.runId ?? ""}:${shell.itemCount}`
      : null;
  const seenRun = useRef(settledRun);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- search this thread's links again once a run settles, since nothing pushes index changes to the client
  useEffect(() => {
    if (settledRun === null || settledRun === seenRun.current) return;
    seenRun.current = settledRun;
    refreshFirst();
  }, [refreshFirst, settledRun]);

  const matchesKind = (row: LinkRow) => {
    if (kinds.length === 0) return true;
    const kind = ownRowKind(row);
    return kind !== null && kinds.includes(kind);
  };
  const onFirstPage = new Set(entriesOnFirstPage.map((entry) => sameLink(entry.target)));
  const ownRows =
    scope === "thread" && indexReady
      ? selectLinks(own.rows, {
          tab: "all",
          service: "all",
          search: query,
          sort: order,
        }).filter(
          (row) =>
            withinRange(row.added, range) &&
            matchesKind(row) &&
            // An annotated web link the first page holds is named on its indexed row instead.
            !(
              row.kind === "mark" &&
              isWebUrl(row.copyValue) &&
              onFirstPage.has(sameLink(row.copyValue))
            ),
        )
      : [];
  // Indexed rows this thread already lists, by pull request or annotated link.
  const shownOwn = new Set(
    ownRows.flatMap((row) => (isWebUrl(row.copyValue) ? duplicateKeys(row.copyValue) : [])),
  );
  const isPinnedTicket = pinnedTicketFilter(ownRows);
  const isShownOwn = (entry: LinkEntry) =>
    isPinnedTicket(entry) || duplicateKeys(entry.target).some((key) => shownOwn.has(key));
  const entries = entriesOnFirstPage.filter((entry) => !isShownOwn(entry));
  const annotations = new Map(
    own.annotations.filter((mark) => isWebUrl(mark.url)).map((mark) => [sameLink(mark.url), mark]),
  );
  const context: IndexedRowContext = {
    input,
    threadRef,
    showThread: scope === "all",
    annotations,
    isShownOwn,
    utc: preferences.utc,
    theme,
    copy,
    isCopied,
    canReadSources,
    restart,
    openFile,
  };

  const filtered = query !== "" || kinds.length > 0 || hasBounds(range);
  const complete = indexReady && nextCursor === null;
  const copyLabel = filtered ? "Copy shown links" : "Copy all links";
  const copyText = [
    ...ownRows.map((row) => row.copyText),
    ...entries.map((entry) => entry.target),
  ].join("\n");
  const copyLinks = () => copy(copyText, "all");
  const canCopy = complete && copyText !== "";
  // Later pages load only as the list scrolls, so copying waits for a list that fits on one page.
  const copyHint = !indexReady
    ? "Loading links…"
    : complete
      ? copyLabel
      : "Narrow the list to one page to copy its links";

  const chooseRange = (choice: RangeChoice) =>
    setPreset(
      choice === "custom"
        ? { choice, bounds: {} }
        : { choice, bounds: linkDateBounds(choice, Date.now()) },
    );
  const clearFilters = () => {
    setSearch("");
    setKinds([]);
    setPreset(ALL_TIME);
    setCustomDays(NO_DAYS);
  };
  const refresh = () => {
    // A preset range is measured from now again, which is already a fresh search.
    if (preset.choice === "all" || preset.choice === "custom") restart();
    else chooseRange(preset.choice);
    own.marks.refresh();
    own.workspace.refresh();
    own.threadWorkMap.refresh();
  };

  const emptyMessage = inverted
    ? "Pick a From day on or before the Until day."
    : filtered
      ? "No links match these filters."
      : scope === "thread"
        ? "Tickets, pull requests, links and files from this thread appear here."
        : "Links from every thread in this environment appear here.";
  const selectScope = (value: unknown) => setScope(value === "all" ? "all" : "thread");
  const hasRows = ownRows.length > 0 || entries.length > 0;
  const loadingIndex = searchesIndex && first.data === null && first.error === null;
  return (
    <Tabs.Root className="@container/side-tool min-w-0" value={scope} onValueChange={selectScope}>
      <SideToolStrip
        name="Links"
        views={
          <SideToolTabs label="Link scope" value={scope} onChange={selectScope} tabs={SCOPES} />
        }
        search={{ label: "Search links", value: search, onChange: setSearch }}
        filter={
          <Menu>
            <ToolFilterMenuTrigger
              label="Link filters"
              tooltip="Kind, time and order"
              active={kinds.length > 0 || hasBounds(range)}
            />
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>Kind</MenuGroupLabel>
                {KINDS.map((kind) => (
                  <MenuCheckboxItem
                    key={kind.value}
                    checked={kinds.includes(kind.value)}
                    onCheckedChange={(checked) =>
                      setKinds((current) =>
                        checked
                          ? [...current, kind.value]
                          : current.filter((entry) => entry !== kind.value),
                      )
                    }
                  >
                    {kind.label}
                  </MenuCheckboxItem>
                ))}
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Mentioned</MenuGroupLabel>
                <MenuRadioGroup
                  value={preset.choice}
                  onValueChange={(value) => {
                    const choice = RANGES.find((entry) => entry.value === value);
                    if (choice) chooseRange(choice.value);
                  }}
                >
                  {RANGES.map((entry) => (
                    <MenuRadioItem key={entry.value} value={entry.value}>
                      <CheckedLabel>{entry.label}</CheckedLabel>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Order</MenuGroupLabel>
                <MenuRadioGroup
                  value={order}
                  onValueChange={(value) =>
                    preferences.setSort(value === "oldest" ? "oldest" : "newest")
                  }
                >
                  <MenuRadioItem value="newest">
                    <CheckedLabel>Newest first</CheckedLabel>
                  </MenuRadioItem>
                  <MenuRadioItem value="oldest">
                    <CheckedLabel>Oldest first</CheckedLabel>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
            </MenuPopup>
          </Menu>
        }
        actions={
          <>
            <SideToolUtcToggle utc={preferences.utc} onChange={preferences.setUtc} />
            <SideToolCopyButton
              label={copyLabel}
              tooltip={copyHint}
              copied={isCopied("all")}
              disabled={!canCopy}
              onCopy={copyLinks}
            />
            <ToolHeaderButton label="Refresh links" onClick={refresh}>
              <RefreshCwIcon />
            </ToolHeaderButton>
          </>
        }
        overflowActions={
          <>
            <MenuCheckboxItem checked={preferences.utc} onCheckedChange={preferences.setUtc}>
              Show times in UTC
            </MenuCheckboxItem>
            <MenuItem disabled={!canCopy} onClick={copyLinks}>
              {isCopied("all") ? "Copied" : copyHint}
            </MenuItem>
            <MenuItem onClick={refresh}>Refresh links</MenuItem>
          </>
        }
      />
      <Tabs.Panel value={scope} ref={restoreScroll}>
        {preset.choice === "custom" ? (
          <div
            role="group"
            aria-label="Custom range"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-2 py-1.5 text-xs text-muted-foreground"
          >
            <label className="flex items-center gap-1.5">
              From
              <Input
                type="date"
                size="sm"
                className="w-auto"
                value={customDays.from}
                max={customDays.until || undefined}
                aria-invalid={inverted || undefined}
                onChange={(event) => {
                  const from = event.currentTarget.value;
                  setCustomDays((current) => ({ ...current, from }));
                }}
              />
            </label>
            <label className="flex items-center gap-1.5">
              Until
              <Input
                type="date"
                size="sm"
                className="w-auto"
                value={customDays.until}
                min={customDays.from || undefined}
                aria-invalid={inverted || undefined}
                onChange={(event) => {
                  const until = event.currentTarget.value;
                  setCustomDays((current) => ({ ...current, until }));
                }}
              />
            </label>
            <span className="text-muted-foreground">
              {preferences.utc ? "UTC days" : "Local days"}
            </span>
          </div>
        ) : null}
        {searchesIndex && first.data?.indexing && first.error === null ? (
          <div role="status" className="flex items-center gap-2 border-b px-2 py-1.5 text-xs">
            <span className="min-w-0 flex-1 text-muted-foreground">
              Still indexing older messages, so some links may be missing.
            </span>
            <Button size="xs" variant="outline" disabled={first.isPending} onClick={restart}>
              Refresh
            </Button>
          </div>
        ) : null}
        {searchesIndex && first.error ? (
          <div role="alert" className="flex items-center gap-2 px-2 py-1.5 text-xs">
            <span className="min-w-0 flex-1">{first.error}</span>
            <Button size="xs" variant="outline" onClick={restart}>
              Retry
            </Button>
          </div>
        ) : null}
        {own.marks.error || own.workspace.error ? (
          <div role="alert" className="flex items-center gap-2 px-2 py-1.5 text-xs">
            <span className="min-w-0 flex-1">Could not load this thread's own links.</span>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                own.marks.refresh();
                own.workspace.refresh();
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {hasRows ? (
          <LinkRowsTable
            label={scope === "thread" ? "Thread links" : "Links in all threads"}
            utc={preferences.utc}
          >
            {ownRows.map((row) => (
              <LinkTableRow
                key={row.key}
                row={row}
                utc={preferences.utc}
                copied={isCopied(row.key)}
                copy={copy}
              />
            ))}
            {entries.map((entry) => (
              <IndexedLinkTableRow key={entry.key} entry={entry} context={context} />
            ))}
            {loadingIndex ? <StatusRow>Loading links…</StatusRow> : null}
            {laterCursors.map((cursor, index) => (
              <LinkPage
                key={cursor}
                cursor={cursor}
                context={context}
                onMore={index === laterCursors.length - 1 ? more : null}
              />
            ))}
            {nextCursor &&
            laterCursors.length === 0 &&
            !first.isPending &&
            first.error === null &&
            !restarting ? (
              <MoreLinksRow onMore={() => more(nextCursor)} />
            ) : null}
          </LinkRowsTable>
        ) : loadingIndex ? (
          <SideToolEmpty icon={<LinkIcon />}>Loading links…</SideToolEmpty>
        ) : searchesIndex && first.error ? null : (
          <SideToolEmpty
            icon={<LinkIcon />}
            action={
              filtered ? (
                <Button size="xs" variant="outline" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : null
            }
          >
            {emptyMessage}
          </SideToolEmpty>
        )}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

interface IndexedRowContext {
  readonly input: LinksSearchInput;
  readonly threadRef: ScopedThreadRef;
  readonly showThread: boolean;
  /** This thread's annotations of web links, by link. */
  readonly annotations: ReadonlyMap<string, ThreadMark>;
  /** Whether this thread's own rows already list the link, so its indexed row is left out. */
  readonly isShownOwn: (entry: LinkEntry) => boolean;
  readonly utc: boolean;
  readonly theme: ReturnType<typeof useRenderedAppearance>;
  readonly copy: (value: string, key?: string) => void;
  readonly isCopied: (key: string) => boolean;
  readonly canReadSources: boolean;
  /** Searches from the first page again, as a page whose cursor has expired needs. */
  readonly restart: () => void;
  readonly openFile: ReturnType<typeof useOpenLibraryFile>;
}

function StatusRow({ children }: { children: string }) {
  return (
    <tr className="hover:bg-transparent">
      <td colSpan={5} className="text-muted-foreground">
        <span role="status">{children}</span>
      </td>
    </tr>
  );
}

function LinkPage({
  cursor,
  context,
  onMore,
}: {
  readonly cursor: string;
  readonly context: IndexedRowContext;
  readonly onMore: ((cursor: string) => void) | null;
}) {
  const page = useEnvironmentQuery(
    orchestrationEnvironment.linksSearch({
      environmentId: context.threadRef.environmentId,
      input: { ...context.input, cursor },
    }),
  );
  if (page.error !== null || !page.data) {
    if (!page.error) return <StatusRow>Loading more links…</StatusRow>;
    const expired = isInvalidCursor(page.failure);
    return (
      <tr className="hover:bg-transparent">
        <td colSpan={5} className="text-muted-foreground">
          <span role="alert" className="flex items-center gap-2">
            <span className="min-w-0 flex-1">Could not load more links.</span>
            <Button
              size="xs"
              variant="outline"
              onClick={expired ? context.restart : () => page.refresh()}
            >
              {expired ? "Search again" : "Retry"}
            </Button>
          </span>
        </td>
      </tr>
    );
  }
  const next = page.data.nextCursor;
  return (
    <>
      {page.data.entries
        .filter((entry) => !context.isShownOwn(entry))
        .map((entry) => (
          <IndexedLinkTableRow key={entry.key} entry={entry} context={context} />
        ))}
      {onMore && next ? <MoreLinksRow onMore={() => onMore(next)} /> : null}
    </>
  );
}

/** The nearest ancestor that scrolls, so the next page is asked for before its end is reached. */
function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/u.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/** Asks for the next page as this row nears the visible part of the list, or on request. */
function MoreLinksRow({ onMore }: { onMore: () => void }) {
  const cell = useRef<HTMLTableCellElement>(null);
  const requestMore = useStableCallback(onMore);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- An IntersectionObserver asks for the next page as the end of the list scrolls near.
  useEffect(() => {
    const target = cell.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) requestMore();
      },
      { root: scrollParent(target), rootMargin: "400px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [requestMore]);
  return (
    <tr className="hover:bg-transparent">
      <td ref={cell} colSpan={5}>
        <Button size="xs" variant="ghost-muted" onClick={requestMore}>
          Load more links
        </Button>
      </td>
    </tr>
  );
}

function IndexedLinkTableRow({ entry, context }: { entry: LinkEntry; context: IndexedRowContext }) {
  const [open, setOpen] = useState(false);
  const row = indexedLinkRow(entry, context, {
    sourcesOpen: open,
    toggleSources: () => setOpen((value) => !value),
  });
  const { cursor: _cursor, ...filter } = context.input;
  return (
    <LinkTableRow
      row={
        open
          ? {
              ...row,
              detail: (
                <LinkSources
                  // Source cursors belong to the filter they came from.
                  key={JSON.stringify(filter)}
                  input={context.input}
                  linkKey={entry.key}
                  environmentId={context.threadRef.environmentId}
                  utc={context.utc}
                />
              ),
            }
          : row
      }
      utc={context.utc}
      copied={context.isCopied(row.key)}
      copy={context.copy}
    />
  );
}

/** A Links table row for one indexed link, named by the thread's annotation when it has one. */
function indexedLinkRow(
  entry: LinkEntry,
  context: IndexedRowContext,
  options: {
    readonly sourcesOpen: boolean;
    readonly toggleSources: () => void;
  },
): LinkRow {
  const { threadRef, showThread, copy } = context;
  const annotation = context.annotations.get(sameLink(entry.target));
  const label = annotation?.name ?? entry.label;
  const messageLabel = annotation === undefined && label !== entry.target ? label : undefined;
  const service = KIND_SERVICE[entry.kind];
  const ticket = entry.kind === "ticket";
  const file = entry.file;
  const copyLabel = file ? "Copy path" : ticket ? "Copy ticket ID" : "Copy link";
  const source = entry.latest;
  const threadFile = file
    ? {
        source: scopeThreadRef(threadRef.environmentId, source.threadId),
        path: file.panelPath,
        range: file.ranges[0],
      }
    : null;
  const pullRequest =
    !file && !ticket && sourceControlClients.parseChangeRequestUrl(entry.target) !== null;
  const inWorkspace = !file && !ticket && linkOpensInWorkspace(entry.target);
  // A link nobody named has only its address, which then stands alone.
  const unnamed = !file && !ticket && !annotation?.description && label === entry.target;
  const shownLabel =
    unnamed || messageLabel !== undefined
      ? entry.target.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "")
      : label;
  const link =
    file && threadFile ? (
      <div className="flex min-w-0 items-center gap-1.5">
        <PierreEntryIcon
          pathValue={file.basename}
          kind="file"
          theme={context.theme}
          className="mt-0.5 size-3.5 shrink-0"
        />
        <LibraryFileLink
          {...threadFile}
          openFile={context.openFile}
          messageId={source.messageId}
          className={`${linkClass} text-left`}
          label={file.basename}
        >
          <MiddleTruncate value={file.basename} title={file.panelPath} />
        </LibraryFileLink>
      </div>
    ) : ticket ? (
      <span className="block font-mono">
        <MiddleTruncate value={label} />
      </span>
    ) : inWorkspace ? (
      <PullRequestToolLink href={entry.target} threadRef={threadRef}>
        {shownLabel}
      </PullRequestToolLink>
    ) : (
      <ExternalToolLink href={entry.target}>{shownLabel}</ExternalToolLink>
    );
  const mentions = `${entry.occurrenceCount} ${entry.occurrenceCount === 1 ? "mention" : "mentions"}${
    entry.threadCount > 1 ? ` in ${entry.threadCount} threads` : ""
  }`;
  const title = annotation?.description ? (
    annotation.description
  ) : file ? (
    <>
      <MiddleTruncate value={file.panelPath} />
      {/* A name such as `index.ts:12` says nothing the row does not already show. */}
      {messageLabel && !messageLabel.startsWith(file.basename) ? (
        <div className="truncate">{messageLabel}</div>
      ) : null}
      {showThread ? (
        <div className="truncate text-muted-foreground">{source.threadTitle}</div>
      ) : null}
    </>
  ) : showThread ? (
    messageLabel ? (
      <>
        <div>{messageLabel}</div>
        <div className="truncate text-muted-foreground">{source.threadTitle}</div>
      </>
    ) : (
      source.threadTitle
    )
  ) : ticket ? undefined : (
    (messageLabel ?? entry.target)
  );
  const kind = ticket ? "ticket" : file ? "file" : pullRequest ? "pull-request" : "mark";
  return {
    key: `indexed:${entry.key}`,
    kind,
    service,
    label,
    link:
      unnamed && showThread ? (
        <>
          {link}
          <div className="truncate text-muted-foreground">{source.threadTitle}</div>
        </>
      ) : (
        link
      ),
    title: unnamed ? undefined : title,
    added: entry.lastSeenAt,
    state: context.canReadSources ? (
      <Button
        size="micro"
        variant="ghost-muted"
        aria-expanded={options.sourcesOpen}
        aria-label={`${options.sourcesOpen ? "Hide" : "Show"} sources: ${mentions}`}
        onClick={options.toggleSources}
      >
        <Badge size="sm" variant="outline">
          {service}
        </Badge>
        <span className="tabular-nums">{entry.occurrenceCount}</span>
      </Button>
    ) : (
      <Badge size="sm" variant="outline" title={mentions}>
        {service}
      </Badge>
    ),
    search: [],
    copyText: entry.target,
    copyLabel,
    menu: (
      <>
        <MenuItem onClick={() => copy(entry.target)}>{copyLabel}</MenuItem>
        {label !== entry.target ? <MenuItem onClick={() => copy(label)}>Copy name</MenuItem> : null}
        {threadFile ? (
          <MenuItem onClick={() => void context.openFile(threadFile, source.messageId)}>
            Open file
          </MenuItem>
        ) : null}
        {file || ticket ? null : inWorkspace ? (
          <WorkspaceLinkMenuItem href={entry.target} threadRef={threadRef}>
            Open link
          </WorkspaceLinkMenuItem>
        ) : (
          <MenuItem render={<a href={entry.target} target="_blank" rel="noreferrer" />}>
            Open link
          </MenuItem>
        )}
        {context.canReadSources ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={options.toggleSources}>
              {options.sourcesOpen ? "Hide sources" : `Show sources (${mentions})`}
            </MenuItem>
          </>
        ) : null}
      </>
    ),
  };
}

/** Where one link was mentioned, in the list's order, a page at a time. */
function LinkSources({
  input,
  linkKey,
  environmentId,
  utc,
}: {
  input: LinksSearchInput;
  linkKey: string;
  environmentId: EnvironmentId;
  utc: boolean;
}) {
  const [later, setLater] = useState<{
    readonly cursors: ReadonlyArray<string>;
    /** When the first page was asked for again; its old cursor waits for the new one. */
    readonly restartedAfter?: number;
  }>({ cursors: [] });
  const { cursor: _cursor, ...filter } = input;
  const firstInput: LinksOccurrencesInput = { ...filter, key: linkKey };
  const first = useEnvironmentQuery(
    orchestrationEnvironment.linksOccurrences({ environmentId, input: firstInput }),
  );
  const restart = () => {
    setLater({ cursors: [], restartedAfter: first.dataUpdatedAt });
    first.refresh();
  };
  const firstSettled =
    !first.isPending &&
    first.error === null &&
    (later.restartedAfter === undefined || first.dataUpdatedAt > later.restartedAfter);
  const more = (next: string) =>
    setLater((current) =>
      current.cursors.includes(next) ? current : { cursors: [...current.cursors, next] },
    );
  return (
    <ul aria-label="Sources" className="space-y-0.5 py-0.5">
      <LinkSourcesPage
        page={first}
        input={firstInput}
        environmentId={environmentId}
        utc={utc}
        restart={restart}
        onMore={later.cursors.length === 0 && firstSettled ? more : null}
      />
      {later.cursors.map((cursor, index) => (
        <LaterLinkSourcesPage
          key={cursor}
          environmentId={environmentId}
          input={{ ...firstInput, cursor }}
          utc={utc}
          restart={restart}
          onMore={index === later.cursors.length - 1 ? more : null}
        />
      ))}
    </ul>
  );
}

function LaterLinkSourcesPage(props: {
  environmentId: EnvironmentId;
  input: LinksOccurrencesInput;
  utc: boolean;
  restart: () => void;
  onMore: ((cursor: string) => void) | null;
}) {
  const page = useEnvironmentQuery(
    orchestrationEnvironment.linksOccurrences({
      environmentId: props.environmentId,
      input: props.input,
    }),
  );
  return <LinkSourcesPage page={page} {...props} />;
}

function LinkSourcesPage({
  page,
  environmentId,
  input,
  utc,
  restart,
  onMore,
}: {
  page: EnvironmentQueryView<LinksOccurrencesResult, unknown>;
  environmentId: EnvironmentId;
  input: LinksOccurrencesInput;
  utc: boolean;
  restart: () => void;
  onMore: ((cursor: string) => void) | null;
}) {
  if (page.error !== null || !page.data) {
    if (!page.error)
      return (
        <li className="text-muted-foreground" role="status">
          Loading sources…
        </li>
      );
    const expired = isInvalidCursor(page.failure) && input.cursor !== undefined;
    return (
      <li role="alert" className="flex items-center gap-2">
        <span className="min-w-0 flex-1">Could not load sources.</span>
        <Button size="micro" variant="outline" onClick={expired ? restart : () => page.refresh()}>
          {expired ? "Start again" : "Retry"}
        </Button>
      </li>
    );
  }
  if (input.cursor === undefined && page.data.occurrences.length === 0)
    return <li className="text-muted-foreground">No mentions remain under these filters.</li>;
  const next = page.data.nextCursor;
  return (
    <>
      {page.data.occurrences.map(({ source, range }) => (
        <li
          key={`${source.messageId}:${range?.line ?? ""}-${range?.endLine ?? ""}`}
          className="flex min-w-0 items-center gap-1.5"
        >
          <ThreadOpenLink
            thread={{ environmentId, threadId: source.threadId }}
            className="min-w-0 flex-1 truncate text-primary hover:underline"
          >
            {source.threadTitle}
          </ThreadOpenLink>
          {range ? (
            <span className="shrink-0 font-mono text-muted-foreground">
              L{range.line}
              {range.endLine ? `–${range.endLine}` : ""}
            </span>
          ) : null}
          <span className="shrink-0 text-muted-foreground">
            {source.role === "user" ? "You" : "Agent"}
          </span>
          <span className="shrink-0 text-muted-foreground">
            <SideToolTime value={source.occurredAt} utc={utc} />
          </span>
        </li>
      ))}
      {onMore && next ? (
        <li>
          <Button size="micro" variant="ghost-muted" onClick={() => onMore(next)}>
            More sources
          </Button>
        </li>
      ) : null}
    </>
  );
}
