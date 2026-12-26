import {
  addLibraryPage,
  type LibraryPagesByEnvironment,
  nextLibraryPage,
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
  /** The search `pages` answers, as `searchKey` spells it. */
  readonly answered: string | null;
  readonly pages: LibraryPagesByEnvironment;
  /** Environments with a request under way. */
  readonly waiting: ReadonlySet<EnvironmentId>;
  readonly failed: ReadonlySet<EnvironmentId>;
}

const EMPTY: LibrarySearchState = {
  text: "",
  focusField: false,
  show: "all",
  opened: null,
  scrollTop: 0,
  answered: null,
  pages: new Map(),
  waiting: new Set(),
  failed: new Set(),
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

/** Rows to fetch from each environment at a time. */
export const LIBRARY_PAGE_ROWS = 50;

/** One search from its first request to the last; an answer counts only while its run is current. */
interface Run {
  readonly key: string;
  readonly input: LibrarySearchInput;
  readonly controller: AbortController;
  /** Environments to be asked again shortly. */
  readonly timers: Map<EnvironmentId, number>;
}

let current: Run | null = null;

/** Ends the requests under way, here and on the servers. What was found stays for the next visit. */
export function stopLibrarySearch() {
  if (current === null) return;
  current.controller.abort();
  for (const timer of current.timers.values()) window.clearTimeout(timer);
  current = null;
  useLibrarySearchStore.setState({ waiting: new Set() });
}

const searchKey = (query: string, show: LibraryShow) => `${show}\n${query}`;

const without = <A>(set: ReadonlySet<A>, value: A) => {
  const next = new Set(set);
  next.delete(value);
  return next;
};

/** Fetches pages until `wanted` rows are here: one request may look far back and find few. */
async function request(
  run: Run,
  environmentId: EnvironmentId,
  cursor: string | null,
  wanted: number,
  asked = 0,
): Promise<void> {
  useLibrarySearchStore.setState((state) => ({
    waiting: new Set(state.waiting).add(environmentId),
    failed: without(state.failed, environmentId),
  }));
  const result = await executeAtomQuery(
    appAtomRegistry,
    orchestrationEnvironment.librarySearch({
      environmentId,
      input: { ...run.input, ...(cursor === null ? {} : { cursor }) },
    }),
    {
      label: "library search",
      reportFailure: false,
      reportDefect: true,
      refresh: true,
      signal: run.controller.signal,
    },
  );
  if (run !== current) return;
  if (result._tag === "Failure") {
    useLibrarySearchStore.setState((state) => ({
      waiting: without(state.waiting, environmentId),
      failed: new Set(state.failed).add(environmentId),
    }));
    return;
  }
  const page = result.value;
  const missing = wanted - page.entries.length;
  const goesOn = !page.looking && page.nextCursor !== null && missing > 0;
  useLibrarySearchStore.setState((state) => ({
    ...(goesOn ? {} : { waiting: without(state.waiting, environmentId) }),
    answered: run.key,
    // The earlier search's rows stay until this one's first answer replaces them.
    pages: addLibraryPage(
      state.answered === run.key ? state.pages : new Map(),
      environmentId,
      page,
      cursor === null,
    ),
  }));
  if (goesOn) return request(run, environmentId, page.nextCursor, missing);
  if (page.looking)
    run.timers.set(
      environmentId,
      window.setTimeout(
        () => {
          run.timers.delete(environmentId);
          void request(run, environmentId, null, LIBRARY_PAGE_ROWS, asked + 1);
        },
        ASK_AGAIN_MS[Math.min(asked, ASK_AGAIN_MS.length - 1)],
      ),
    );
}

/**
 * Searches the environments that have not answered this search yet, and goes on where a stopped
 * one left off; `again` asks all of them anew.
 */
export function searchLibrary(
  query: string,
  show: LibraryShow,
  environmentIds: ReadonlyArray<EnvironmentId>,
  again = false,
) {
  const key = searchKey(query, show);
  if (current?.key !== key || again) {
    stopLibrarySearch();
    current = {
      key,
      input: {
        ...(query === "" ? {} : { query }),
        ...(show === "all" ? {} : { kinds: [show] }),
      },
      controller: new AbortController(),
      timers: new Map(),
    };
    useLibrarySearchStore.setState((state) => ({
      failed: new Set(),
      ...(state.answered === key && !again ? {} : { scrollTop: 0 }),
    }));
  }
  const run = current;
  const { answered, pages, waiting, failed } = useLibrarySearchStore.getState();
  for (const environmentId of environmentIds) {
    if (waiting.has(environmentId) || failed.has(environmentId) || run.timers.has(environmentId))
      continue;
    const found = answered === key && !again ? pages.get(environmentId) : undefined;
    if (found === undefined || found.looking)
      void request(run, environmentId, null, LIBRARY_PAGE_ROWS);
    else if (found.nextCursor !== null && found.entries.length < LIBRARY_PAGE_ROWS)
      void request(run, environmentId, found.nextCursor, LIBRARY_PAGE_ROWS - found.entries.length);
  }
}

export function loadMoreLibrary() {
  const { answered, pages, waiting, failed } = useLibrarySearchStore.getState();
  if (current === null || answered !== current.key) return;
  const next = nextLibraryPage(pages);
  if (next !== null && !waiting.has(next.environmentId) && !failed.has(next.environmentId))
    void request(current, next.environmentId, next.cursor, LIBRARY_PAGE_ROWS);
}
