import {
  addLibraryPage,
  arrangeLibrary,
  LIBRARY_PAGE_ROWS,
  type LibrarySource,
  type LibrarySources,
  NEW_LIBRARY_SOURCE,
  nextLibraryPages,
  refreshLibraryPages,
  type ScopedLibraryEntry,
} from "@weave/client-runtime/state/library";
import { linkDateBounds } from "@weave/client-runtime/state/links";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import type {
  EnvironmentId,
  LibraryKind,
  LibrarySearchInput,
  ScopedThreadRef,
} from "@weave/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { createStore } from "zustand/vanilla";

import { resolveStorage } from "../../lib/storage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { sideAreaOpenRequests, takeSideAreaFocusRequest } from "../../toolSidebarStore";
import type { LibrarySection, LibraryTile } from "../ToolSidebar.logic";
import { ALL_TIME, type ChosenRange } from "./indexedLinks.logic";
import { SHOWN_KINDS, type ShownKind } from "./libraryItems.logic";

/** What a search asks every computer for. */
export interface LibraryQuestion {
  readonly text: string;
  readonly kinds: ReadonlyArray<LibraryKind>;
  /** Null searches every thread. */
  readonly thread: ScopedThreadRef | null;
  readonly oldest: boolean;
  /** Only documents with questions the user has not answered. */
  readonly unanswered: boolean;
  /** Made or mentioned within these times. */
  readonly bounds: ChosenRange["bounds"];
}

export interface OpenedArtifact {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly artifactId: string;
}

interface LibrarySearchState {
  /** The thread the words and filters were chosen for, while only one is searched. */
  readonly thread: string | null;
  readonly scope: "thread" | "all";
  readonly text: string;
  /** Set when a command opened the search, whose field then takes focus. */
  readonly focusField: boolean;
  /** Empty shows every kind. */
  readonly kinds: ReadonlyArray<ShownKind>;
  readonly unanswered: boolean;
  readonly oldest: boolean;
  readonly range: ChosenRange;
  /** The days of a custom range, as their fields hold them. */
  readonly days: { readonly from: string; readonly until: string };
  readonly showsEveryPin: boolean;
  /** The artifact open over the list, whose place in it is kept. */
  readonly opened: OpenedArtifact | null;
  readonly scrollTop: number;
  /** The search `rows` answers, as `questionKey` spells it; an earlier one's stay until the next has some. */
  readonly answered: string | null;
  /** Where `rows` were found, as `placeKey` spells it. */
  readonly answeredIn: string | null;
  readonly rows: ReadonlyArray<ScopedLibraryEntry>;
  /** Rows found since that belong further up. */
  readonly late: number;
  /** The search `sources` belongs to. */
  readonly searched: string | null;
  readonly sources: LibrarySources;
}

const NO_FILTERS = {
  text: "",
  kinds: [],
  unanswered: false,
  range: ALL_TIME,
  days: { from: "", until: "" },
} as const;

const EMPTY: LibrarySearchState = {
  ...NO_FILTERS,
  thread: null,
  scope: "thread",
  focusField: false,
  oldest: false,
  showsEveryPin: false,
  opened: null,
  scrollTop: 0,
  answered: null,
  answeredIn: null,
  rows: [],
  late: 0,
  searched: null,
  sources: new Map(),
};

/** Waits before asking again while a server still reads older things; the last one repeats. */
const ASK_AGAIN_MS = [400, 800, 1_600, 5_000];

/** How long rows wait for every computer's page, so a slower one's need not come in above them. */
const ROWS_WITHIN_MS = 300;
/** How long later rows go to their places by themselves after the first ones, in an untouched list. */
const SORT_IN_MS = 2_000;

/** How long a range like "Last day" keeps its start. */
const RANGE_KEPT_MS = 60 * 60_000;

/** A search while a view shows it. */
interface Run {
  readonly key: string;
  readonly place: string;
  readonly input: LibrarySearchInput;
  readonly olderInput: LibrarySearchInput | null;
  /** Environments that get `olderInput`. */
  older: ReadonlyArray<EnvironmentId>;
  readonly oldest: boolean;
  /** The request under way per environment; only its answer counts. */
  readonly requests: Map<EnvironmentId, AbortController>;
  /** Environments to be asked again shortly. */
  readonly timers: Map<EnvironmentId, number>;
  /** Running until the first rows no longer wait for every computer. */
  firstRows: number | null;
  /** Running while later rows are sorted in. */
  sortingIn: number | null;
  /** The rows stay where they are from now on. */
  held: boolean;
  wanted: number;
}

/** One thread, or all of them. Rows from one place never stand in for another's. */
export const placeKey = (thread: ScopedThreadRef | null) =>
  thread === null ? "all" : `${thread.environmentId} ${thread.threadId}`;

export const questionKey = ({ text, kinds, thread, oldest, unanswered, bounds }: LibraryQuestion) =>
  JSON.stringify([
    text,
    [...kinds].sort(),
    thread && [thread.environmentId, thread.threadId],
    oldest,
    unanswered,
    bounds.since,
    bounds.until,
  ]);

const OLDER_KINDS: ReadonlyArray<LibraryKind> = ["artifact", "page", "picture", "file", "link"];

/**
 * The question as a server without `libraryFilters` knows it, or null where it would answer another
 * one. Its pull requests are among its links.
 */
export function olderInput(question: LibraryQuestion): LibrarySearchInput | null {
  const { text, thread, oldest, unanswered, bounds } = question;
  const kinds = question.kinds.filter((kind) => OLDER_KINDS.includes(kind));
  const isLimited = bounds.since !== undefined || bounds.until !== undefined;
  if (thread !== null || oldest || unanswered || isLimited || kinds.length === 0) return null;
  return { kinds, ...(text === "" ? {} : { query: text }) };
}

/** What to ask a current server for. */
export const searchInput = ({
  text,
  kinds,
  thread,
  oldest,
  unanswered,
  bounds,
}: LibraryQuestion): LibrarySearchInput => ({
  kinds,
  pullRequestsApart: true,
  ...(text === "" ? {} : { query: text }),
  ...(thread === null ? {} : { threadId: thread.threadId }),
  ...(oldest ? { order: "oldest" } : {}),
  ...(unanswered ? { unanswered } : {}),
  ...bounds,
});

/** One view's search. It outlives the view, so coming back finds the same text, rows and place. */
export type LibrarySearch = ReturnType<typeof createLibrarySearch>;

export function createLibrarySearch(startKinds: ReadonlyArray<ShownKind> = []) {
  const start = { ...NO_FILTERS, kinds: startKinds };
  const store = createStore<LibrarySearchState>(() => ({ ...EMPTY, ...start }));
  let run: Run | null = null;

  const setSource = (environmentId: EnvironmentId, change: Partial<LibrarySource>) =>
    store.setState(({ sources }) => ({
      sources: new Map(sources).set(environmentId, {
        ...(sources.get(environmentId) ?? NEW_LIBRARY_SOURCE),
        ...change,
      }),
    }));

  function cancel(current: Run, environmentId: EnvironmentId) {
    current.requests.get(environmentId)?.abort();
    current.requests.delete(environmentId);
    window.clearTimeout(current.timers.get(environmentId));
    current.timers.delete(environmentId);
  }

  /** Ends the requests under way, here and on the servers. What was found stays for the next visit. */
  function stop() {
    if (run === null) return;
    const stopped = run;
    run = null;
    if (stopped.firstRows !== null) window.clearTimeout(stopped.firstRows);
    if (stopped.sortingIn !== null) window.clearTimeout(stopped.sortingIn);
    for (const environmentId of stopped.requests.keys())
      setSource(environmentId, { status: "idle" });
    for (const environmentId of store.getState().sources.keys()) cancel(stopped, environmentId);
  }

  async function request(
    current: Run,
    environmentId: EnvironmentId,
    cursor: string | null,
    asked = 0,
    quiet = false,
  ) {
    const controller = new AbortController();
    current.requests.set(environmentId, controller);
    if (!quiet) setSource(environmentId, { status: "waiting" });
    // The first page has its own wait, for all computers together.
    const waited =
      cursor === null
        ? undefined
        : window.setTimeout(() => {
            setSource(environmentId, { status: "slow" });
            goOn(current);
          }, ROWS_WITHIN_MS);
    controller.signal.addEventListener("abort", () => window.clearTimeout(waited));
    const result = await executeAtomQuery(
      appAtomRegistry,
      orchestrationEnvironment.librarySearch({
        environmentId,
        input: {
          ...(current.older.includes(environmentId)
            ? (current.olderInput ?? current.input)
            : current.input),
          ...(cursor === null ? {} : { cursor }),
        },
      }),
      {
        label: "library search",
        reportFailure: false,
        reportDefect: true,
        refresh: true,
        signal: controller.signal,
      },
    );
    window.clearTimeout(waited);
    if (current.requests.get(environmentId) !== controller) return;
    current.requests.delete(environmentId);
    if (result._tag === "Failure") setSource(environmentId, { status: "failed" });
    else {
      const source = store.getState().sources.get(environmentId)!;
      const refreshed =
        cursor === null && source.answered && !source.looking && !current.oldest
          ? refreshLibraryPages(source, environmentId, result.value)
          : undefined;
      setSource(
        environmentId,
        refreshed ?? addLibraryPage(source, environmentId, result.value, cursor === null),
      );
      // The rows from before would hide the gap. A reader further down keeps them until they ask.
      if (refreshed === null && !current.held) store.setState({ rows: [] });
      if (result.value.looking)
        current.timers.set(
          environmentId,
          window.setTimeout(
            () => {
              current.timers.delete(environmentId);
              void request(current, environmentId, null, asked + 1, quiet);
            },
            ASK_AGAIN_MS[Math.min(asked, ASK_AGAIN_MS.length - 1)],
          ),
        );
    }
    goOn(current);
  }

  /** Shows what is here, and fetches more until there are as many rows as wanted. */
  function goOn(current: Run) {
    const { answered, rows: earlier, sources } = store.getState();
    if (sources.size === 0) {
      store.setState({ answered: null, rows: [], late: 0 });
      return;
    }
    if (answered !== current.key) {
      const first = [...sources.values()].filter((source) => !source.answered);
      const waiting = first.filter(({ status }) => status !== "failed").length;
      if (waiting > 0 && (current.firstRows !== null || first.length === sources.size)) return;
    }
    const { rows, late } = arrangeLibrary(
      sources,
      answered === current.key ? earlier : [],
      current.held,
      current.oldest,
    );
    store.setState({ answered: current.key, answeredIn: current.place, rows, late });
    if (rows.length > 0)
      current.sortingIn ??= window.setTimeout(() => {
        current.held = true;
      }, SORT_IN_MS);
    if (rows.length + late >= current.wanted) return;
    for (const { environmentId, cursor } of nextLibraryPages(sources, current.oldest))
      if (!current.requests.has(environmentId)) void request(current, environmentId, cursor);
  }

  /**
   * Asks for the newest again, as agents go on making things. The rows shown stay, and what is new
   * joins them as late rows do. With the oldest first, what is new comes at the end, unasked.
   */
  function refresh() {
    if (run?.oldest !== true) askAgain();
  }

  /** Asks from the start in either order, so that what is gone goes. The other rows keep their place. */
  function askAgain() {
    if (run === null) return;
    for (const [environmentId, source] of store.getState().sources)
      if (
        source.answered &&
        !source.looking &&
        source.status !== "offline" &&
        !run.requests.has(environmentId)
      )
        void request(run, environmentId, null, 0, true);
  }

  /**
   * Searches these environments, and goes on where a stopped search of the same question left off.
   * What those in `offline` found before stays listed, and those in `older` are asked what they know.
   */
  function search(
    question: LibraryQuestion,
    environmentIds: ReadonlyArray<EnvironmentId>,
    offline: ReadonlyArray<EnvironmentId> = [],
    older: ReadonlyArray<EnvironmentId> = [],
  ) {
    const key = questionKey(question);
    const starts = run?.key !== key;
    if (starts) {
      stop();
      store.setState((state) => ({
        searched: key,
        ...(state.searched === key ? {} : { sources: new Map() }),
        ...(state.answered === key ? {} : { scrollTop: 0 }),
      }));
      const { answered, scrollTop } = store.getState();
      const { thread, oldest } = question;
      const current: Run = {
        key,
        place: placeKey(thread),
        input: searchInput(question),
        olderInput: olderInput(question),
        older,
        oldest,
        requests: new Map(),
        timers: new Map(),
        firstRows: window.setTimeout(() => {
          current.firstRows = null;
          goOn(current);
        }, ROWS_WITHIN_MS),
        sortingIn: null,
        // Coming back to a place in the list finds it as it was.
        held: answered === key && scrollTop > 0,
        wanted: LIBRARY_PAGE_ROWS,
      };
      run = current;
    }
    const current = run!;
    current.older = older;
    const { sources } = store.getState();
    for (const environmentId of sources.keys())
      if (!environmentIds.includes(environmentId)) cancel(current, environmentId);
    store.setState({
      sources: new Map([
        ...environmentIds.map((id) => [id, sources.get(id) ?? NEW_LIBRARY_SOURCE] as const),
        ...offline.flatMap((id) => {
          const source = sources.get(id);
          return source && source.entries.length > 0
            ? [[id, { ...source, status: "offline" }] as const]
            : [];
        }),
      ]),
    });
    for (const environmentId of environmentIds) {
      const { status, answered, looking } = sources.get(environmentId) ?? NEW_LIBRARY_SOURCE;
      const isBack = status === "offline";
      if (
        (isBack || (status === "idle" && (!answered || looking))) &&
        !current.timers.has(environmentId)
      )
        void request(current, environmentId, null);
    }
    // Before any older page, as one request at a time goes to each computer.
    if (starts) refresh();
    goOn(current);
  }

  /** Asks the environments that failed for the newest again; older pages go on from there. */
  function retry() {
    if (run === null) return;
    for (const [environmentId, { status }] of store.getState().sources)
      if (status === "failed") void request(run, environmentId, null);
  }

  function loadMore() {
    if (run === null) return;
    const { rows, late } = store.getState();
    run.wanted = rows.length + late + LIBRARY_PAGE_ROWS;
    goOn(run);
  }

  /** The reader scrolled, clicked or moved the focus into the list, so its rows stay put. */
  function hold() {
    if (run !== null && store.getState().answered === run.key) run.held = true;
  }

  /** Puts the rows that came late in their places, and starts again from the top. */
  function showLate() {
    if (run === null) return;
    store.setState({ rows: [], scrollTop: 0 });
    goOn(run);
  }

  /** The words and filters for one thread do not follow the reader to the next. */
  function visit(thread: string) {
    const state = store.getState();
    if (state.thread === thread) return;
    store.setState(state.scope === "thread" ? { ...start, thread, opened: null } : { thread });
  }

  /** Counts "Last day" and the like back from now, for a search that starts anew. */
  function renewRange() {
    const { choice, bounds } = store.getState().range;
    if (choice === "all" || choice === "custom") return;
    const renewed = linkDateBounds(choice, Date.now());
    // Within an hour it is the same search, whose rows and place are kept.
    if (Date.parse(renewed.since!) - Date.parse(bounds.since!) < RANGE_KEPT_MS) return;
    store.setState({ range: { choice, bounds: renewed } });
  }

  /** Shows this thread's things of a kind, or a document of any thread over them. */
  function openAt(section: LibrarySection, opened: OpenedArtifact | null) {
    store.setState({ ...NO_FILTERS, scope: "thread", kinds: SECTION_KINDS[section], opened });
  }

  return {
    store,
    search,
    stop,
    refresh,
    askAgain,
    retry,
    loadMore,
    hold,
    showLate,
    visit,
    renewRange,
    openAt,
    clear: () => store.setState(NO_FILTERS),
    reset: () => {
      stop();
      store.setState(EMPTY);
    },
  };
}

/** What a reader chose, without what the servers answered to it. */
function chosenIn({ store }: LibrarySearch) {
  const { thread, scope, text, kinds, unanswered, oldest, range, days, opened } = store.getState();
  return { thread, scope, text, kinds, unanswered, oldest, range, days, opened };
}

/** Whether a tile already shows what the side panel does. */
export function tileShowsPanelSearch(tile: string, startsAt: LibraryTile): boolean {
  const shown = (search: LibrarySearch) => JSON.stringify({ ...chosenIn(search), thread: null });
  return shown(librarySearchOf(tile, startsAt)) === shown(librarySearchOf(null));
}

/**
 * Gives one view's search to another, which asks for it anew. Null is the side panel's.
 * `everyThread` is for a view that looks in all threads, whatever its search says.
 */
export const carryLibrarySearch = (from: string | null, to: string | null, everyThread = false) =>
  librarySearchOf(to).store.setState({
    ...chosenIn(librarySearchOf(from)),
    ...(everyThread ? { scope: "all" } : {}),
  });

const SECTION_KINDS: { readonly [Section in LibrarySection]: ReadonlyArray<ShownKind> } = {
  "links:everything": [],
  "links:links": [],
  "links:artifacts": ["document"],
  "links:threads": ["thread"],
  "links:tickets": ["ticket"],
  "links:pull-requests": ["pull-request"],
};

const PANEL = "panel";
const searches = new Map<string, LibrarySearch>();

/** Tiles whose kinds are remembered; the ones changed longest ago are forgotten first. */
const REMEMBERED_TILES = 200;

/** The kinds each tile shows, so that a reload keeps them. Its text and place start fresh. */
const useTileKinds = create(
  persist<{ readonly byTile: Readonly<Record<string, ReadonlyArray<ShownKind>>> }>(
    () => ({ byTile: {} }),
    {
      name: "weave:library-tile-kinds",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
    },
  ),
);

function rememberKinds(tile: string, kinds: ReadonlyArray<ShownKind>) {
  const { [tile]: _earlier, ...others } = useTileKinds.getState().byTile;
  const kept = Object.entries(others).slice(1 - REMEMBERED_TILES);
  useTileKinds.setState({ byTile: { ...Object.fromEntries(kept), [tile]: kinds } });
}

/** The search of a view, by the tile it is in, or of the side panel. */
export function librarySearchOf(tile: string | null, startsAt?: LibraryTile): LibrarySearch {
  const known = searches.get(tile ?? PANEL);
  if (known) return known;
  const remembered = tile === null ? undefined : useTileKinds.getState().byTile[tile];
  const search = createLibrarySearch(
    remembered?.filter((kind) => SHOWN_KINDS.includes(kind)) ??
      (startsAt ? SECTION_KINDS[startsAt] : undefined),
  );
  if (tile !== null)
    search.store.subscribe(({ kinds }, before) => {
      if (kinds !== before.kinds) rememberKinds(tile, kinds);
    });
  searches.set(tile ?? PANEL, search);
  return search;
}

/** Forgets every search, as a reload does, and what tiles remember over one unless `reloads`. */
export const resetLibrarySearchForTests = (reloads = false) => {
  const { byTile } = useTileKinds.getState();
  for (const search of searches.values()) search.reset();
  searches.clear();
  useTileKinds.setState({ byTile: reloads ? byTile : {} });
};

/** The tile the side panel's Library opens as, which starts on documents where the panel shows only those. */
export function libraryTileOfPanel(): LibraryTile {
  const { kinds, opened } = librarySearchOf(null).store.getState();
  return opened !== null || (kinds.length === 1 && kinds[0] === "document")
    ? "links:artifacts"
    : "links:everything";
}

/** Opens the search of every thread in the side panel with the cursor in its field, over an opened artifact too. */
export function openLibrarySearch() {
  librarySearchOf(null).store.setState({ scope: "all", focusField: true, opened: null });
  useThreadContextSidebarStore.getState().show("links");
  // The panel's own heading would take focus otherwise.
  takeSideAreaFocusRequest(sideAreaOpenRequests());
}
