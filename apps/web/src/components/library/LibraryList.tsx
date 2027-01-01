import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  LIBRARY_PAGE_ROWS,
  libraryRowId,
  nextLibraryPages,
  type ScopedLibraryEntry,
} from "@weave/client-runtime/state/library";
import {
  AuthOrchestrationReadScope,
  EnvironmentId,
  type LibraryCountsInput,
  type LibrarySearchInput,
  type ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import { linkDateBounds } from "@weave/client-runtime/state/links";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import { HTML_RENDER_COLUMN_WIDTH } from "@weave/shared/htmlRender";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  MessageCircleQuestionIcon,
  MoreHorizontalIcon,
  SearchIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { AsyncResult, Atom } from "effect/reactivity";

import { useStableCallback } from "../../hooks/useStableCallback";
import { environmentConnected, useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { environmentSession } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { PictureViewer } from "../initiative/GoalPictureGallery";
import { ArtifactsPanel } from "../reviews/ThreadWorkspacePanel";
import { SideToolEmpty, useSideToolCopy, useSideToolPreferences } from "../SideToolFrame";
import { type LinkRow, pullRequestKey, useThreadLinkRows } from "../ThreadToolViews";
import { CheckedLabel } from "../ToolFilterMenuTrigger";
import { librarySection, type LibraryTile } from "../ToolSidebar.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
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
  MenuTrigger,
} from "../ui/menu";
import { Toggle } from "../ui/toggle";
import {
  ALL_TIME,
  type ChosenRange,
  customRange,
  isInverted,
  type RangeChoice,
} from "./indexedLinks.logic";
import {
  copyLine,
  countedToo,
  countOf,
  libraryItems,
  searchedKinds,
  SHOWN_KINDS,
  type ShownKind,
} from "./libraryItems.logic";
import { PinButton, PinnedThings, usePins } from "./LibraryPins";
import { pinnable, pinnedName, type ShownPin, shownPins } from "./libraryPins.logic";
import { LibraryRow } from "./LibraryRow";
import {
  copyLineOf,
  type LibraryThing,
  type LibraryViewed,
  pictureOf,
  SHOWN_KIND,
  threadOf,
  titleOf,
} from "./LibraryThing";
import {
  createLibrarySearch,
  type LibraryQuestion,
  librarySearchOf,
  olderInput,
  placeKey,
  questionKey,
  searchInput,
} from "./librarySearchStore";

const splitIds = (key: string) =>
  key
    .split("\n")
    .filter(Boolean)
    .map((id) => EnvironmentId.make(id));

/** Which computers this device may search, and which said no. The others have yet to say. */
const rightsAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const ids = splitIds(key);
    return {
      allowed: new Set(
        ids.filter((id) => get(orchestrationEnvironment.librarySearch.permissionAtom(id))),
      ),
      refused: new Set(
        ids.filter((id) =>
          sessionDeniesScope(
            get(environmentSession.sessionStateAtom(id)),
            AuthOrchestrationReadScope,
          ),
        ),
      ),
    };
  }),
);

/** Which saved computers can be searched now for this, and why the others are missing. */
function useLibraryComputers(question: LibraryQuestion) {
  const only = question.thread?.environmentId ?? null;
  const { environments } = useEnvironments();
  const all = environments.filter(({ entry }) => entry.enabled);
  const enabled = all.filter(({ environmentId }) => only === null || environmentId === only);
  const connected = enabled.filter(environmentConnected);
  const known = connected.filter(({ serverConfig }) => serverConfig !== null);
  const isCurrent = ({ serverConfig }: (typeof environments)[number]) =>
    serverConfig?.environment.capabilities.libraryFilters === true;
  const canAnswer = ({ serverConfig }: (typeof environments)[number]) =>
    olderInput(question) !== null && serverConfig?.environment.capabilities.librarySearch === true;
  const supported = known.filter((computer) => isCurrent(computer) || canAnswer(computer));
  const { allowed, refused } = useAtomValue(
    rightsAtom(supported.map(({ environmentId }) => environmentId).join("\n")),
  );
  const searched = supported.filter(({ environmentId }) => allowed.has(environmentId));
  return {
    /** Whatever is searched, as things pinned everywhere come from each of them. */
    all,
    searched,
    /** Asked only what they know. */
    older: searched.filter((computer) => !isCurrent(computer)),
    offline: enabled.filter((environment) => !environmentConnected(environment)),
    outdated: known.filter((computer) => !isCurrent(computer) && !canAnswer(computer)),
    refused: supported.filter(({ environmentId }) => refused.has(environmentId)),
    isAsking: supported.some(
      ({ environmentId }) => !allowed.has(environmentId) && !refused.has(environmentId),
    ),
  };
}

const listed = (names: ReadonlyArray<string>) => new Intl.ListFormat("en").format(names);
const labels = (computers: ReadonlyArray<{ readonly label: string }>) =>
  listed(computers.map(({ label }) => label));

const RANGES: ReadonlyArray<{ readonly value: RangeChoice; readonly label: string }> = [
  { value: "all", label: "All time" },
  { value: "1d", label: "Last day" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "custom", label: "Custom range" },
];

/** What the thread itself lists, beside what the search finds. */
interface OwnRows {
  readonly rows: ReadonlyArray<LinkRow>;
  readonly failed: boolean;
  readonly refresh: () => void;
}

const NO_ROWS: ReadonlyArray<LinkRow> = [];
const NOTHING_OWN: OwnRows = { rows: NO_ROWS, failed: false, refresh: () => {} };
/** What a pin and the row of the same thing have in common. */
const nameOfPin = ({ environmentId, pin }: ShownPin) => pinnedName(environmentId, pin.key);

const NO_ENTRIES: ReadonlyArray<ScopedLibraryEntry> = [];

/** What the thread itself lists: its tickets, pull requests, environments and related threads. */
function ThreadRows({
  threadRef,
  copy,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly copy: (value: string, key?: string) => void;
  readonly children: (own: OwnRows) => ReactNode;
}) {
  const { rows, marks, workspace, threadWorkMap } = useThreadLinkRows(threadRef, copy);
  return children({
    rows,
    failed: marks.error !== null || workspace.error !== null,
    refresh: () => {
      marks.refresh();
      workspace.refresh();
      threadWorkMap.refresh();
    },
  });
}

/**
 * The Library: what agents made or pointed to in this thread, or in any thread of any connected
 * computer. A result opens over the list, which keeps its words and its place.
 */
export function LibraryList({
  threadRef,
  tile,
  startsAt,
  everyThread = false,
}: {
  readonly threadRef: ScopedThreadRef;
  /** The tile it is in, or null in the side panel; each keeps a search of its own. */
  readonly tile: string | null;
  readonly startsAt?: LibraryTile | undefined;
  /** No thread is beside it, so it looks in every thread and offers no choice. */
  readonly everyThread?: boolean;
}) {
  const search = librarySearchOf(tile, startsAt);
  const chosenScope = useStore(search.store, (state) => state.scope);
  const scope = everyThread ? "all" : chosenScope;
  const { copy } = useSideToolCopy();
  const here = scopedThreadKey(threadRef);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the search outlives this view, so it learns here that another thread is shown
  useLayoutEffect(() => {
    search.visit(here);
    search.renewRange();
  }, [search, here]);
  // Held while the app is still on its way to the thread it was asked for.
  const requested = useToolSidebarStore((state) =>
    tile === null && state.view === "links" && state.arrival === null
      ? librarySection(state.revealSection)
      : null,
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a link or button elsewhere asked for a kind or a document, answered once
  useLayoutEffect(() => {
    if (requested === null) return;
    const { revealDocument } = useToolSidebarStore.getState();
    search.openAt(
      requested,
      revealDocument
        ? { ...(revealDocument.thread ?? threadRef), artifactId: revealDocument.id }
        : null,
    );
    useToolSidebarStore.getState().consumeRevealSection(requested);
  }, [requested, search, threadRef]);
  const body = (own: OwnRows) => (
    <LibraryBody
      search={search}
      threadRef={threadRef}
      everyThread={everyThread}
      ownRows={own}
      copy={copy}
    />
  );
  return scope === "thread" ? (
    <ThreadRows threadRef={threadRef} copy={copy}>
      {body}
    </ThreadRows>
  ) : (
    body(NOTHING_OWN)
  );
}

function LibraryBody({
  search,
  threadRef,
  everyThread,
  ownRows,
  copy,
}: {
  readonly search: ReturnType<typeof librarySearchOf>;
  readonly threadRef: ScopedThreadRef;
  readonly everyThread: boolean;
  readonly ownRows: OwnRows;
  readonly copy: (value: string) => void;
}) {
  const { store } = search;
  const { rows: own } = ownRows;
  const {
    scope: chosenScope,
    text,
    focusField,
    kinds,
    unanswered,
    oldest,
    range: chosen,
    days,
    showsEveryPin,
    opened,
    answered,
    answeredIn,
    rows: found,
    late,
    sources,
  } = useStore(store);
  const preferences = useSideToolPreferences();
  const field = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a command elsewhere asked for the cursor, once the field exists
  useEffect(() => {
    if (!focusField || !field.current) return;
    field.current.focus();
    field.current.select();
    store.setState({ focusField: false });
  }, [focusField, store]);
  const query = useDebouncedValue(text.trim(), 120);
  const scope = everyThread ? "all" : chosenScope;
  const inThread = scope === "thread";
  // Custom days follow the time zone shown, so they are read again whenever it changes.
  const range: ChosenRange =
    chosen.choice === "custom"
      ? { choice: "custom", bounds: customRange(days.from, days.until, preferences.utc) }
      : chosen;
  // It ends before it starts, so it is not worth asking for.
  const holdsNothing = isInverted(range);
  const question: LibraryQuestion = {
    text: query,
    kinds: searchedKinds(kinds),
    thread: inThread ? threadRef : null,
    oldest,
    unanswered,
    bounds: range.bounds,
  };
  const computers = useLibraryComputers(question);
  const key = questionKey(question);
  // The last answer stays until the next one is here, unless it is another thread's.
  const rows = answeredIn === placeKey(question.thread) && !holdsNothing ? found : NO_ENTRIES;
  const searchedIds = computers.searched.map(({ environmentId }) => environmentId).join("\n");
  const olderIds = computers.older.map(({ environmentId }) => environmentId).join("\n");
  const offlineIds = computers.offline.map(({ environmentId }) => environmentId).join("\n");
  const ask = useStableCallback(() =>
    holdsNothing
      ? search.search(question, [])
      : search.search(question, splitIds(searchedIds), splitIds(offlineIds), splitIds(olderIds)),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks each computer once the typed text settles, and again when another one connects
  useEffect(ask, [ask, key, searchedIds, offlineIds, olderIds]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window focus listener: agents went on making things meanwhile
  useEffect(() => {
    window.addEventListener("focus", search.refresh);
    return () => window.removeEventListener("focus", search.refresh);
  }, [search]);
  const searchedNow = splitIds(searchedIds);
  const lastRunEnd = useAtomValue(environmentThreadShells.threadShellsAtom, (shells) =>
    shells.reduce((last, { environmentId, id, latestRun }) => {
      const isListed = inThread
        ? environmentId === threadRef.environmentId && id === threadRef.threadId
        : searchedNow.includes(environmentId);
      const end = latestRun?.completedAt ?? "";
      return isListed && end > last ? end : last;
    }, ""),
  );
  const place = placeKey(question.thread);
  const seenRunEnd = useRef({ place, lastRunEnd });
  const refreshOwn = useStableCallback(ownRows.refresh);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a run that ends may have made things, and no server says so
  useEffect(() => {
    const seen = seenRunEnd.current;
    seenRunEnd.current = { place, lastRunEnd };
    if (seen.place !== place || seen.lastRunEnd === lastRunEnd) return;
    search.refresh();
    refreshOwn();
  }, [search, place, lastRunEnd, refreshOwn]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the servers stop searching once this view is gone
  useEffect(() => search.stop, [search]);
  const questions = [...sources.values()].reduce(
    (total, source) => total + (source.unanswered?.questions ?? 0),
    0,
  );
  // Waits with the rows that came late, as it would push the others down.
  const [showsQuestions, setShowsQuestions] = useState(questions > 0);
  if (late === 0 && showsQuestions !== questions > 0) setShowsQuestions(questions > 0);
  const [viewed, setViewed] = useState<LibraryViewed | null>(null);
  const pins = usePins(question.thread, computers.all);

  // The row an artifact was opened from: focus moves to the way back, and then to the row again.
  const openedFrom = useRef<string | null>(null);
  const focusWayBack = useStableCallback((button: HTMLButtonElement | null) => {
    if (openedFrom.current !== null) button?.focus();
  });

  const focusOpenedFrom = useStableCallback((list: HTMLElement | null) => {
    if (openedFrom.current === null) return;
    const row = list?.querySelector<HTMLElement>(`[data-row="${CSS.escape(openedFrom.current)}"]`);
    if (!row) return;
    openedFrom.current = null;
    row.focus({ preventScroll: true });
  });

  // Stable, so that a redraw leaves the list alone: the browser may not have reported a scroll yet.
  const keepPlace = useStableCallback((list: HTMLElement | null) => {
    if (!list) return;
    list.scrollTop = store.getState().scrollTop;
    focusOpenedFrom(list);
    return store.subscribe(({ scrollTop, searched }, before) => {
      const isSet = scrollTop !== before.scrollTop || searched !== before.searched;
      if (isSet && list.scrollTop !== scrollTop) list.scrollTop = scrollTop;
    });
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
          onClick={() => {
            store.setState({ opened: null });
            // An answer given meanwhile changes what waits.
            search.askAgain();
          }}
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

  const settled = answered === key && query === text.trim();
  const more =
    settled &&
    [...sources.values()].some(
      ({ nextCursor, status }) =>
        nextCursor !== null && status !== "failed" && status !== "offline",
    );
  const missing = [
    ...(computers.offline.length > 0
      ? [`${labels(computers.offline)} ${computers.offline.length === 1 ? "is" : "are"} offline.`]
      : []),
    ...(computers.outdated.length > 0
      ? [`${labels(computers.outdated)} must be updated first.`]
      : []),
    ...(computers.refused.length > 0
      ? [`This device may not read threads on ${labels(computers.refused)}.`]
      : []),
  ];
  const failed = computers.searched.filter(
    ({ environmentId }) => sources.get(environmentId)?.status === "failed",
  );
  // A rare word takes several requests to fill the first rows.
  const looking =
    settled &&
    [...sources.values()].some(
      (source) =>
        source.looking || (source.status === "waiting" && rows.length < LIBRARY_PAGE_ROWS),
    );
  const pinned = shownPins(pins, { text: query, kinds, unanswered, range });
  const pinByName = new Map(pins.map((shown) => [nameOfPin(shown), shown.pin]));
  const pinnedNames = new Set(pinned.map(nameOfPin));
  const nameOfItem = (item: LibraryThing) => {
    const { environmentId, thing } = pinnable(item, threadRef, titleOf(item), pullRequestKey);
    return pinnedName(environmentId, thing.key);
  };
  const listedItems = libraryItems(rows, unanswered ? NO_ROWS : own, {
    rowId: libraryRowId,
    pullRequestKey,
    text: query,
    kinds,
    range,
    oldest,
    // With no server to search, this is all there is to list.
    complete: (settled && !more && !looking) || computers.searched.length === 0,
  });
  // A thing whose pin shows at the top is not listed again below. The search may leave the pin out
  // and still find the thing, by a document's text or its thread's name.
  const items = listedItems.filter((item) => !pinnedNames.has(nameOfItem(item)));
  const listedNames = new Set([...pinnedNames, ...listedItems.map(nameOfItem)]);
  // Asked once this thread's own results are all here.
  const looksElsewhere =
    inThread &&
    query !== "" &&
    question.kinds.length > 0 &&
    settled &&
    !more &&
    !looking &&
    listedNames.size > 0;
  const shown = pinned.length + items.length;
  const isFiltered = query !== "" || kinds.length > 0 || unanswered || range.choice !== "all";
  const setScope = (next: "thread" | "all") =>
    store.setState({
      scope: next,
      // Related threads are related to this one.
      ...(next === "all" ? { kinds: kinds.filter((kind) => kind !== "thread") } : {}),
    });
  const many = computers.searched.length > 1;
  const keepsPins = new Set(
    computers.all.flatMap(({ environmentId, serverConfig }) =>
      serverConfig?.environment.capabilities.libraryPins === true ? [environmentId] : [],
    ),
  );

  return (
    <div className="@container/side-tool flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 space-y-1.5 border-b px-2.5 pt-2 pb-2 *:mx-auto *:max-w-4xl">
        <div className="flex items-center gap-1">
          <InputGroup className="min-w-0 flex-1">
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              ref={field}
              type="search"
              size="sm"
              aria-label="Search the Library"
              placeholder={inThread ? "Search this thread" : "Search all threads"}
              value={text}
              onChange={(event) => {
                search.renewRange();
                store.setState({ text: event.currentTarget.value });
              }}
              // The panel around it closes on the next one.
              onKeyDown={(event) => {
                if (event.key !== "Escape" || text === "") return;
                event.preventDefault();
                store.setState({ text: "" });
              }}
            />
          </InputGroup>
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost-muted" aria-label="Library options" />}
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>Order</MenuGroupLabel>
                <MenuRadioGroup
                  value={oldest ? "oldest" : "newest"}
                  onValueChange={(value) => store.setState({ oldest: value === "oldest" })}
                >
                  <MenuRadioItem value="newest">
                    <CheckedLabel>Newest first</CheckedLabel>
                  </MenuRadioItem>
                  <MenuRadioItem value="oldest">
                    <CheckedLabel>Oldest first</CheckedLabel>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Time</MenuGroupLabel>
                <MenuRadioGroup
                  value={range.choice}
                  onValueChange={(value) => {
                    const next = RANGES.find((entry) => entry.value === value)?.value;
                    if (next === undefined) return;
                    store.setState({
                      // Fixed now, so later pages belong to the same search.
                      range: {
                        choice: next,
                        bounds: next === "custom" ? {} : linkDateBounds(next, Date.now()),
                      },
                    });
                  }}
                >
                  {RANGES.map(({ value, label }) => (
                    <MenuRadioItem key={value} value={value}>
                      <CheckedLabel>{label}</CheckedLabel>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuItem
                disabled={shown === 0}
                onClick={() =>
                  copy(
                    [
                      ...pinned.map(({ pin }) =>
                        copyLine(
                          pin.title,
                          pin.target,
                          own.find((row) => row.kind === "ticket" && row.label === pin.target)
                            ?.about,
                        ),
                      ),
                      ...items.map(copyLineOf),
                    ].join("\n"),
                  )
                }
              >
                Copy the {shown} shown
              </MenuItem>
              <MenuItem
                onClick={() => {
                  search.renewRange();
                  search.askAgain();
                  ownRows.refresh();
                }}
              >
                Look for new things
              </MenuItem>
              <MenuCheckboxItem checked={preferences.utc} onCheckedChange={preferences.setUtc}>
                Show times in UTC
              </MenuCheckboxItem>
            </MenuPopup>
          </Menu>
        </div>
        <div className="flex min-w-0 items-center gap-1">
          {everyThread ? null : (
            <div role="group" aria-label="Where to look" className="flex shrink-0 gap-0.5">
              {(["thread", "all"] as const).map((value) => (
                <Toggle
                  key={value}
                  size="segmented"
                  variant="segmented"
                  pressed={scope === value}
                  onPressedChange={() => setScope(value)}
                >
                  {value === "thread" ? "This thread" : "All threads"}
                </Toggle>
              ))}
            </div>
          )}
          <KindsMenu
            kinds={kinds}
            unanswered={unanswered}
            threadRef={inThread ? threadRef : null}
            searchedIds={computers.searched
              .filter((computer) => !computers.older.includes(computer))
              .map(({ environmentId }) => environmentId)
              .join("\n")}
            own={own}
            onChange={(next) => {
              search.renewRange();
              store.setState({ kinds: next, unanswered: false });
            }}
          />
        </div>
      </div>
      {range.choice === "all" ? null : (
        <RangeBar
          range={range}
          days={days}
          utc={preferences.utc}
          onDays={(next) => store.setState({ days: next })}
          onClear={() => store.setState({ range: ALL_TIME, days: { from: "", until: "" } })}
        />
      )}
      {missing.length > 0 ? (
        <p role="status" className="shrink-0 border-b px-3 py-1.5 text-xs text-muted-foreground">
          Not searched: {missing.join(" ")}
        </p>
      ) : null}
      {computers.older.length > 0 ? (
        <p role="status" className="shrink-0 px-3 pt-1.5 text-xs text-muted-foreground">
          {labels(computers.older)} {computers.older.length === 1 ? "needs" : "need"} an update for
          tickets, pull requests and counts.
        </p>
      ) : null}
      {failed.length > 0 ? (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">Could not search {labels(failed)}.</span>
          <Button size="xs" variant="outline" onClick={search.retry}>
            Retry
          </Button>
        </div>
      ) : null}
      {ownRows.failed && computers.offline.length === 0 ? (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">Could not load this thread's own links.</span>
          <Button size="xs" variant="outline" onClick={ownRows.refresh}>
            Retry
          </Button>
        </div>
      ) : null}
      {showsQuestions || unanswered ? (
        <button
          type="button"
          aria-pressed={unanswered}
          className="mx-auto flex w-full max-w-4xl shrink-0 cursor-pointer items-center gap-2 px-3 pt-2 pb-1 text-start text-xs font-medium text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => store.setState({ unanswered: !unanswered, kinds: [] })}
        >
          <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {questions === 0
              ? "No questions in documents wait for you"
              : questions === 1
                ? "1 question in a document waits for you"
                : `${questions} questions in documents wait for you`}
          </span>
          {unanswered && <CheckIcon aria-hidden className="size-3.5" />}
        </button>
      ) : null}
      {pinned.length > 0 ? (
        <PinnedThings
          pins={pinned}
          threadRef={threadRef}
          saysWhere={inThread}
          every={showsEveryPin}
          onEvery={(showsEveryPin) => store.setState({ showsEveryPin })}
          listRef={focusOpenedFrom}
          onView={setViewed}
          onOpenArtifact={({ environmentId, pin }) => {
            openedFrom.current = `pin:${pin.pinId}`;
            store.setState({
              opened: { environmentId, threadId: pin.threadId, artifactId: pin.artifactId! },
            });
          }}
        />
      ) : null}
      {items.length > 0 || more || looksElsewhere ? (
        <ul
          aria-label="Results"
          aria-busy={!settled || undefined}
          className="min-h-0 flex-1 overflow-y-auto px-1 py-1 *:mx-auto *:max-w-4xl"
          ref={keepPlace}
          onPointerDown={search.hold}
          onFocus={search.hold}
          onScroll={({ currentTarget: { scrollTop } }) => {
            // A new search puts the list back to its top, which nobody scrolled to.
            if (scrollTop > 0) search.hold();
            store.setState({ scrollTop });
          }}
        >
          {items.map((item) => (
            <LibraryRow
              key={item.id}
              item={item}
              threadRef={threadRef}
              showsThread={!inThread}
              computer={
                many && item.entry
                  ? (computers.searched.find(
                      ({ environmentId }) => environmentId === item.entry.environmentId,
                    )?.label ?? null)
                  : null
              }
              utc={preferences.utc}
              question={question}
              copy={copy}
              pinButton={
                keepsPins.has(item.entry?.environmentId ?? threadRef.environmentId) ? (
                  <PinButton
                    {...pinnable(item, threadRef, titleOf(item), pullRequestKey)}
                    pin={pinByName.get(nameOfItem(item))}
                    threadRef={threadRef}
                  />
                ) : null
              }
              onView={setViewed}
              onOpenArtifact={() => {
                const { entry } = item;
                if (entry?.artifactId === undefined) return;
                openedFrom.current = item.id;
                store.setState({
                  opened: {
                    environmentId: entry.environmentId,
                    threadId: entry.threadId,
                    artifactId: entry.artifactId,
                  },
                });
              }}
            />
          ))}
          {more ? <MoreResults onMore={search.loadMore} /> : null}
          {looksElsewhere ? (
            <MoreElsewhere
              question={question}
              isListed={(item) => listedNames.has(nameOfItem(item))}
              onShow={() => setScope("all")}
            />
          ) : null}
        </ul>
      ) : holdsNothing ? (
        <SideToolEmpty icon={<SearchIcon />}>
          Choose an end that comes after the start to see what is in between.
        </SideToolEmpty>
      ) : !settled || looking ? (
        <SideToolEmpty icon={<SearchIcon />}>
          {computers.searched.length === 0 && !computers.isAsking
            ? "No connected computer can be searched."
            : "Searching…"}
        </SideToolEmpty>
      ) : failed.length > 0 || pinned.length > 0 ? null : inThread && query !== "" ? (
        <Elsewhere question={{ ...question, thread: null }} onShow={() => setScope("all")} />
      ) : (
        <SideToolEmpty
          icon={<SearchIcon />}
          action={
            isFiltered ? (
              <Button size="xs" variant="outline" onClick={search.clear}>
                Clear search
              </Button>
            ) : null
          }
        >
          {query !== ""
            ? missing.length === 0
              ? `Nothing matches “${query}”.`
              : `Nothing matches “${query}” on ${labels(computers.searched)}.`
            : unanswered
              ? "Every question in a document has its answer."
              : kinds.length > 0
                ? "Nothing of this kind yet."
                : inThread
                  ? "What agents make or point to in this thread appears here."
                  : "What agents make in any thread appears here."}
        </SideToolEmpty>
      )}
      {/* Below the list, so that they move no row when a run ends. */}
      {looking ? (
        <p role="status" className="shrink-0 border-t px-3 py-1.5 text-xs text-muted-foreground">
          Still going through your messages and documents, so some things may be missing.
        </p>
      ) : null}
      {settled && late > 0 ? (
        <div className="flex shrink-0 items-center gap-2 border-t px-3 py-1.5 text-xs">
          <span role="status" className="min-w-0 flex-1">
            {late === 1 ? "1 more result has arrived." : `${late} more results have arrived.`}
          </span>
          <Button size="xs" variant="outline" onClick={search.showLate}>
            Show
          </Button>
        </div>
      ) : null}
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
    </div>
  );
}

/** Says that a time range hides things, which its menu alone would not. */
function RangeBar({
  range,
  days,
  utc,
  onDays,
  onClear,
}: {
  readonly range: ChosenRange;
  readonly days: { readonly from: string; readonly until: string };
  readonly utc: boolean;
  readonly onDays: (days: { readonly from: string; readonly until: string }) => void;
  readonly onClear: () => void;
}) {
  const invalid = isInverted(range) || undefined;
  return (
    <div
      role="group"
      aria-label="Time range"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground"
    >
      {range.choice === "custom" ? (
        <>
          <label className="flex items-center gap-1.5">
            From
            <Input
              type="date"
              size="sm"
              className="w-auto"
              value={days.from}
              max={days.until || undefined}
              aria-invalid={invalid}
              onChange={(event) => onDays({ ...days, from: event.currentTarget.value })}
            />
          </label>
          <label className="flex items-center gap-1.5">
            Until
            <Input
              type="date"
              size="sm"
              className="w-auto"
              value={days.until}
              min={days.from || undefined}
              aria-invalid={invalid}
              onChange={(event) => onDays({ ...days, until: event.currentTarget.value })}
            />
          </label>
          <span>
            {invalid ? "The range ends before it starts" : utc ? "UTC days" : "Local days"}
          </span>
        </>
      ) : (
        <span>{RANGES.find(({ value }) => value === range.choice)?.label}</span>
      )}
      <Button size="xs" variant="ghost-muted" className="ms-auto" onClick={onClear}>
        Show all time
      </Button>
    </div>
  );
}

/** What the other threads have for words this thread does not. */
function Elsewhere({
  question,
  onShow,
}: {
  readonly question: LibraryQuestion;
  readonly onShow: () => void;
}) {
  const [search] = useState(createLibrarySearch);
  const { answered, rows, sources } = useStore(search.store);
  const computers = useLibraryComputers(question);
  const ids = computers.searched.map(({ environmentId }) => environmentId).join("\n");
  const older = computers.older.map(({ environmentId }) => environmentId).join("\n");
  const key = questionKey(question);
  const ask = useStableCallback(() => search.search(question, splitIds(ids), [], splitIds(older)));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the servers once this thread had nothing
  useEffect(ask, [ask, key, ids, older]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the servers stop searching once the offer is gone
  useEffect(() => search.stop, [search]);
  const found = answered === key ? rows.length : 0;
  const more = nextLibraryPages(sources).length > 0;
  const searching = answered !== key || (found === 0 && more);
  return (
    <SideToolEmpty
      icon={<SearchIcon />}
      action={
        found > 0 ? (
          <Button size="xs" variant="outline" onClick={onShow}>
            Show {found}
            {more ? "+" : ""} from all threads
          </Button>
        ) : null
      }
    >
      Nothing in this thread matches “{question.text}”.
      {found > 0 || searching ? null : " No other thread has it either."}
    </SideToolEmpty>
  );
}

/** The first page each computer finds in all its threads; null until all of them answered. */
const firstPagesAtom = Atom.family((key: string) => {
  const { ids, input } = JSON.parse(key) as { ids: string; input: LibrarySearchInput };
  return Atom.make((get) => {
    const pages = splitIds(ids).map((environmentId) => ({
      environmentId,
      page: AsyncResult.getOrElse(
        get(orchestrationEnvironment.librarySearch({ environmentId, input })),
        () => null,
      ),
    }));
    return pages.every(({ page }) => page !== null) ? pages : null;
  }).pipe(Atom.setIdleTTL(0));
});

/**
 * Says at the end of this thread's results that the others have more. It asks for one page, which
 * costs what the search before it did; an exact number could take dozens.
 */
function MoreElsewhere({
  question,
  isListed,
  onShow,
}: {
  readonly question: LibraryQuestion;
  readonly isListed: (item: LibraryThing) => boolean;
  readonly onShow: () => void;
}) {
  const all = { ...question, thread: null };
  const { searched, older } = useLibraryComputers(all);
  const ids = searched
    .filter((computer) => !older.includes(computer))
    .map(({ environmentId }) => environmentId)
    .join("\n");
  const pages = useAtomValue(firstPagesAtom(JSON.stringify({ ids, input: searchInput(all) })));
  const others = (pages ?? []).flatMap(({ environmentId, page }) =>
    page!.entries.filter(
      (entry) => !isListed({ id: entry.key, entry: { ...entry, environmentId }, own: undefined }),
    ),
  );
  const isAll = (pages ?? []).every(({ page }) => page!.nextCursor === null);
  if (others.length === 0 && isAll) return null;
  return (
    <li className="px-2 py-1">
      <Button size="xs" variant="ghost-muted" onClick={onShow}>
        {others.length === 0
          ? "Search all threads"
          : `${others.length}${isAll ? "" : "+"} more in all threads`}
      </Button>
    </li>
  );
}

/** How many things of each kind these computers hold; null until all of them said. */
const countsAtom = Atom.family((key: string) => {
  const { ids, input } = JSON.parse(key) as { ids: string; input: LibraryCountsInput };
  return Atom.make((get) => {
    const answers = splitIds(ids).map((environmentId) =>
      AsyncResult.getOrElse(
        get(orchestrationEnvironment.libraryCounts({ environmentId, input })),
        () => null,
      ),
    );
    return answers.every((answer) => answer !== null) ? answers : null;
  }).pipe(Atom.setIdleTTL(0));
});

function KindsMenu({
  kinds,
  unanswered,
  threadRef,
  searchedIds,
  own,
  onChange,
}: {
  readonly kinds: ReadonlyArray<ShownKind>;
  readonly unanswered: boolean;
  /** Null while every thread is searched. */
  readonly threadRef: ScopedThreadRef | null;
  readonly searchedIds: string;
  readonly own: ReadonlyArray<LinkRow>;
  readonly onChange: (kinds: ReadonlyArray<ShownKind>) => void;
}) {
  const label = unanswered
    ? "Documents"
    : kinds.length === 0
      ? "Everything"
      : kinds.length === 1
        ? SHOWN_KIND[kinds[0]!].label
        : `${kinds.length} kinds`;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            className="ms-auto min-w-0"
            aria-label={`Kinds: ${label}`}
          />
        }
      >
        <span className="truncate">{label}</span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => onChange([])}>Everything</MenuItem>
        <MenuSeparator />
        {/* Mounted with the menu, so the servers count only for someone who looks. */}
        <KindChoices {...{ kinds, threadRef, searchedIds, own, onChange }} />
      </MenuPopup>
    </Menu>
  );
}

function KindChoices({
  kinds,
  threadRef,
  searchedIds,
  own,
  onChange,
}: {
  readonly kinds: ReadonlyArray<ShownKind>;
  readonly threadRef: ScopedThreadRef | null;
  readonly searchedIds: string;
  readonly own: ReadonlyArray<LinkRow>;
  readonly onChange: (kinds: ReadonlyArray<ShownKind>) => void;
}) {
  const input: LibraryCountsInput =
    threadRef === null ? {} : { threadId: threadRef.threadId, also: countedToo(own) };
  const counts = useAtomValue(countsAtom(JSON.stringify({ ids: searchedIds, input })));
  const count = (kind: ShownKind) =>
    kind === "thread"
      ? own.filter((thing) => thing.kind === "thread").length
      : counts === null
        ? 0
        : counts.reduce((total, answer) => total + countOf(answer, kind), 0);
  return SHOWN_KINDS.filter((kind) => kind !== "thread" || threadRef !== null).map((kind) => {
    const { label, Icon } = SHOWN_KIND[kind];
    return (
      <MenuCheckboxItem
        key={kind}
        checked={kinds.includes(kind)}
        onCheckedChange={(checked) =>
          onChange(checked ? [...kinds, kind] : kinds.filter((other) => other !== kind))
        }
      >
        <span className="flex items-center gap-2">
          <Icon aria-hidden className="size-3.5 text-muted-foreground" />
          {label}
          <span className="ms-auto ps-4 text-xs text-muted-foreground tabular-nums">
            {count(kind) || ""}
          </span>
        </span>
      </MenuCheckboxItem>
    );
  });
}

/** Asks for the next page as the end of the list scrolls near, or on request. */
function MoreResults({ onMore }: { readonly onMore: () => void }) {
  const requestMore = useStableCallback(onMore);
  return (
    <li
      ref={(row) => {
        if (!row) return;
        const observer = new IntersectionObserver(
          // A busy browser reports several places at once, the latest last.
          (places) => {
            if (places.at(-1)?.isIntersecting) requestMore();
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
