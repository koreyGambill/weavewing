import {
  addLibraryPage,
  type LibraryPagesByEnvironment,
  nextLibraryPages,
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
  search = "";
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

/** Whether a view shows the search. Nobody else needs it to go on. */
let shown = false;

export function showLibrarySearch() {
  shown = true;
  return () => {
    shown = false;
  };
}

/** The search under way; an answer to an earlier one is dropped. */
let search = "";

const searchKey = (query: string, show: LibraryShow) => `${show}\n${query}`;

const without = <A>(set: ReadonlySet<A>, value: A) => {
  const next = new Set(set);
  next.delete(value);
  return next;
};

/** Fetches the first page again once more of it may be known, unless the reader has gone past it. */
function askAgain(
  key: string,
  environmentId: EnvironmentId,
  input: LibrarySearchInput,
  asked: number,
) {
  window.setTimeout(
    () => {
      const page = useLibrarySearchStore.getState().pages.get(environmentId);
      if (shown && search === key && page?.looking === true && page.onlyFirst)
        void request(key, environmentId, input, asked + 1);
    },
    ASK_AGAIN_MS[Math.min(asked, ASK_AGAIN_MS.length - 1)],
  );
}

async function request(
  key: string,
  environmentId: EnvironmentId,
  input: LibrarySearchInput,
  asked = 0,
) {
  useLibrarySearchStore.setState((state) => ({
    waiting: new Set(state.waiting).add(environmentId),
    failed: without(state.failed, environmentId),
  }));
  const result = await executeAtomQuery(
    appAtomRegistry,
    orchestrationEnvironment.librarySearch({ environmentId, input }),
    { label: "library search", reportFailure: false, reportDefect: true, refresh: true },
  );
  if (search !== key) return;
  useLibrarySearchStore.setState((state) => ({
    waiting: without(state.waiting, environmentId),
    ...(result._tag === "Failure"
      ? { failed: new Set(state.failed).add(environmentId) }
      : {
          answered: key,
          // The earlier search's rows stay until this one's first answer replaces them.
          pages: addLibraryPage(
            state.answered === key ? state.pages : new Map(),
            environmentId,
            result.value,
            input.cursor === undefined,
          ),
        }),
  }));
  if (result._tag === "Success" && result.value.looking && input.cursor === undefined)
    askAgain(key, environmentId, input, asked);
}

const inputOf = (query: string, show: LibraryShow): LibrarySearchInput => ({
  ...(query === "" ? {} : { query }),
  ...(show === "all" ? {} : { kinds: [show] }),
});

/** Searches the environments that have not answered this search yet; `again` asks all of them. */
export function searchLibrary(
  query: string,
  show: LibraryShow,
  environmentIds: ReadonlyArray<EnvironmentId>,
  again = false,
) {
  const key = searchKey(query, show);
  if (search !== key || again) {
    search = key;
    useLibrarySearchStore.setState((state) => ({
      waiting: new Set(),
      failed: new Set(),
      ...(state.answered === key && !again ? {} : { scrollTop: 0 }),
    }));
  }
  const { answered, pages, waiting, failed } = useLibrarySearchStore.getState();
  for (const environmentId of environmentIds) {
    const has = answered === key && pages.has(environmentId);
    if (again || !(has || waiting.has(environmentId) || failed.has(environmentId)))
      void request(key, environmentId, inputOf(query, show));
  }
}

export function loadMoreLibrary(query: string, show: LibraryShow) {
  const key = searchKey(query, show);
  const { answered, pages, waiting, failed } = useLibrarySearchStore.getState();
  if (search !== key || answered !== key) return;
  for (const { environmentId, cursor } of nextLibraryPages(pages))
    if (!waiting.has(environmentId) && !failed.has(environmentId))
      void request(key, environmentId, { ...inputOf(query, show), cursor });
}
