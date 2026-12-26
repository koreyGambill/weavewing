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
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import type { EnvironmentId, LibraryKind, LibrarySearchInput } from "@weave/contracts";
import { create } from "zustand";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { sideAreaOpenRequests, takeSideAreaFocusRequest } from "../../toolSidebarStore";

export type LibraryShow = "all" | LibraryKind;

export interface OpenedArtifact {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly artifactId: string;
}

interface LibrarySearchState {
  readonly text: string;
  /** Set when a command opened the search, whose field then takes focus. */
  readonly focusField: boolean;
  readonly show: LibraryShow;
  /** The artifact open over the list, whose place in it is kept. */
  readonly opened: OpenedArtifact | null;
  readonly scrollTop: number;
  /** The search `rows` answers, as `searchKey` spells it; an earlier one's stay until the next has some. */
  readonly answered: string | null;
  readonly rows: ReadonlyArray<ScopedLibraryEntry>;
  /** Rows found since that belong further up. */
  readonly late: number;
  /** The search `sources` belongs to. */
  readonly searched: string | null;
  readonly sources: LibrarySources;
}

const EMPTY: LibrarySearchState = {
  text: "",
  focusField: false,
  show: "all",
  opened: null,
  scrollTop: 0,
  answered: null,
  rows: [],
  late: 0,
  searched: null,
  sources: new Map(),
};

/**
 * The search over everything agents made. It outlives the view, so coming back from a result
 * finds the same text, rows and scroll position.
 */
export const useLibrarySearchStore = create<LibrarySearchState>(() => EMPTY);

export const resetLibrarySearchForTests = () => {
  stopLibrarySearch();
  useLibrarySearchStore.setState(EMPTY);
};

/** Opens the search in the side panel with the cursor in its field, over an opened artifact too. */
export function openLibrarySearch() {
  useLibrarySearchStore.setState({ focusField: true, opened: null });
  useThreadContextSidebarStore.getState().show("links", { section: "links:everything" });
  // The panel's own heading would take focus otherwise.
  takeSideAreaFocusRequest(sideAreaOpenRequests());
}

/** Waits before asking again while a server still reads older things; the last one repeats. */
const ASK_AGAIN_MS = [400, 800, 1_600, 5_000];

/** How long the first rows wait for every computer, so a slower one's need not come in above them. */
const FIRST_ROWS_WITHIN_MS = 300;
/** How long later rows go to their places by themselves after the first ones, in an untouched list. */
const SORT_IN_MS = 2_000;

/** A search while a view shows it. */
interface Run {
  readonly key: string;
  readonly input: LibrarySearchInput;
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

let run: Run | null = null;

const searchKey = (query: string, show: LibraryShow) => `${show}\n${query}`;

const setSource = (environmentId: EnvironmentId, change: Partial<LibrarySource>) =>
  useLibrarySearchStore.setState(({ sources }) => ({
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
export function stopLibrarySearch() {
  if (run === null) return;
  const stopped = run;
  run = null;
  if (stopped.firstRows !== null) window.clearTimeout(stopped.firstRows);
  if (stopped.sortingIn !== null) window.clearTimeout(stopped.sortingIn);
  for (const environmentId of stopped.requests.keys()) setSource(environmentId, { status: "idle" });
  for (const environmentId of useLibrarySearchStore.getState().sources.keys())
    cancel(stopped, environmentId);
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
  const result = await executeAtomQuery(
    appAtomRegistry,
    orchestrationEnvironment.librarySearch({
      environmentId,
      input: { ...current.input, ...(cursor === null ? {} : { cursor }) },
    }),
    {
      label: "library search",
      reportFailure: false,
      reportDefect: true,
      refresh: true,
      signal: controller.signal,
    },
  );
  if (current.requests.get(environmentId) !== controller) return;
  current.requests.delete(environmentId);
  if (result._tag === "Failure") setSource(environmentId, { status: "failed" });
  else {
    const source = useLibrarySearchStore.getState().sources.get(environmentId)!;
    const refreshed =
      cursor === null && source.answered && !source.looking
        ? refreshLibraryPages(source, environmentId, result.value)
        : undefined;
    setSource(
      environmentId,
      refreshed ?? addLibraryPage(source, environmentId, result.value, cursor === null),
    );
    // The rows from before would hide the gap. A reader further down keeps them until they ask.
    if (refreshed === null && !current.held) useLibrarySearchStore.setState({ rows: [] });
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
  const { answered, rows: earlier, sources } = useLibrarySearchStore.getState();
  if (sources.size === 0) {
    useLibrarySearchStore.setState({ answered: null, rows: [], late: 0 });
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
  );
  useLibrarySearchStore.setState({ answered: current.key, rows, late });
  if (rows.length > 0)
    current.sortingIn ??= window.setTimeout(() => {
      current.held = true;
    }, SORT_IN_MS);
  if (rows.length + late >= current.wanted) return;
  for (const { environmentId, cursor } of nextLibraryPages(sources))
    if (!current.requests.has(environmentId)) void request(current, environmentId, cursor);
}

/**
 * Asks for the newest again, as agents go on making things. The rows shown stay, and what is new
 * joins them as late rows do.
 */
export function refreshLibrary() {
  if (run === null) return;
  for (const [environmentId, source] of useLibrarySearchStore.getState().sources)
    if (source.answered && !source.looking && !run.requests.has(environmentId))
      void request(run, environmentId, null, 0, true);
}

/** Searches these environments, and goes on where a stopped search of the same words left off. */
export function searchLibrary(
  query: string,
  show: LibraryShow,
  environmentIds: ReadonlyArray<EnvironmentId>,
) {
  const key = searchKey(query, show);
  const starts = run?.key !== key;
  if (starts) {
    stopLibrarySearch();
    useLibrarySearchStore.setState((state) => ({
      searched: key,
      ...(state.searched === key ? {} : { sources: new Map() }),
      ...(state.answered === key ? {} : { scrollTop: 0 }),
    }));
    const { answered, scrollTop } = useLibrarySearchStore.getState();
    const current: Run = {
      key,
      input: {
        ...(query === "" ? {} : { query }),
        ...(show === "all" ? {} : { kinds: [show] }),
      },
      requests: new Map(),
      timers: new Map(),
      firstRows: window.setTimeout(() => {
        current.firstRows = null;
        goOn(current);
      }, FIRST_ROWS_WITHIN_MS),
      sortingIn: null,
      // Coming back to a place in the list finds it as it was.
      held: answered === key && scrollTop > 0,
      wanted: LIBRARY_PAGE_ROWS,
    };
    run = current;
  }
  const current = run!;
  // One that dropped out is asked anew once it is back.
  const { sources } = useLibrarySearchStore.getState();
  for (const environmentId of sources.keys())
    if (!environmentIds.includes(environmentId)) cancel(current, environmentId);
  useLibrarySearchStore.setState({
    sources: new Map(environmentIds.map((id) => [id, sources.get(id) ?? NEW_LIBRARY_SOURCE])),
  });
  for (const environmentId of environmentIds) {
    const { status, answered, looking } = sources.get(environmentId) ?? NEW_LIBRARY_SOURCE;
    if (status === "idle" && (!answered || looking) && !current.timers.has(environmentId))
      void request(current, environmentId, null);
  }
  // Before any older page, as one request at a time goes to each computer.
  if (starts) refreshLibrary();
  goOn(current);
}

/** Asks the environments that failed for the newest again; older pages go on from there. */
export function retryLibrary() {
  if (run === null) return;
  for (const [environmentId, { status }] of useLibrarySearchStore.getState().sources)
    if (status === "failed") void request(run, environmentId, null);
}

export function loadMoreLibrary() {
  if (run === null) return;
  const { rows, late } = useLibrarySearchStore.getState();
  run.wanted = rows.length + late + LIBRARY_PAGE_ROWS;
  goOn(run);
}

/** The reader scrolled, clicked or moved the focus into the list, so its rows stay put. */
export function holdLibraryRows() {
  if (run !== null && useLibrarySearchStore.getState().answered === run.key) run.held = true;
}

/** Puts the rows that came late in their places, and starts again from the top. */
export function showLateLibraryRows() {
  if (run === null) return;
  useLibrarySearchStore.setState({ rows: [], scrollTop: 0 });
  goOn(run);
}
