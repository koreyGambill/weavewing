import { executeAtomQuery, runAtomCommand } from "@weave/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";
import { beginPreviewSessionClose, readThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { environmentSession, sessionHasScope } from "~/state/session";
import { environmentShell } from "~/state/shell";

interface ClosingPage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string;
  /** The server run that named the tab; the next one gives the same names to other pages. */
  readonly serverEpoch: string | null;
}

const isClosingPage = (value: unknown): value is ClosingPage => {
  const page = value as ClosingPage | null;
  return (
    typeof page?.environmentId === "string" &&
    typeof page.threadId === "string" &&
    typeof page.tabId === "string" &&
    (page.serverEpoch === null || typeof page.serverEpoch === "string")
  );
};

/** Pages of the drop-down whose tile is gone and whose server has not closed them yet. */
export const useDropdownPageCloses = create<{ readonly pages: ReadonlyArray<ClosingPage> }>()(
  persist((): { readonly pages: ReadonlyArray<ClosingPage> } => ({ pages: [] }), {
    name: "weave:dropdown-page-closes:v1",
    version: 1,
    storage: createJSONStorage(() => resolveStorage(globalThis.localStorage)),
    merge: (persisted, current) => {
      const pages = (persisted as { pages?: unknown } | undefined)?.pages;
      return Array.isArray(pages) ? { pages: pages.filter(isClosingPage) } : current;
    },
  }),
);

export const isPageClosing = (
  pages: ReadonlyArray<ClosingPage>,
  { environmentId, threadId }: ScopedThreadRef,
  serverEpoch: string | null,
  tabId: string,
) =>
  pages.some(
    (page) =>
      page.environmentId === environmentId &&
      page.threadId === threadId &&
      page.tabId === tabId &&
      (page.serverEpoch === null || serverEpoch === null || page.serverEpoch === serverEpoch),
  );

/** Whether the environment is connected and lets this client close pages. */
const canCloseAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentShell.stateValueAtom(environmentId)).status === "live" &&
      sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthPreviewOperateScope,
      ),
  ).pipe(Atom.withLabel(`dropdown-page-closes:${environmentId}`)),
);

const forget = (closed: ClosingPage) =>
  useDropdownPageCloses.setState(({ pages }) => ({
    pages: pages.filter((page) => page !== closed),
  }));

const isInTile = ({ tabId, ...ref }: ClosingPage) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.some(
    (surface) => surface.kind === "preview" && surface.resourceId === tabId,
  );

/** Closes the page on its server; one that fails stays remembered for the next connection. */
async function closeOnServer(page: ClosingPage) {
  const { environmentId, threadId, tabId, serverEpoch } = page;
  const listed = await executeAtomQuery(
    appAtomRegistry,
    previewEnvironment.list({ environmentId, input: { threadId } }),
    { refresh: true, reportFailure: false },
  );
  if (listed._tag !== "Success") return;
  // A restarted server lost the page and may have given its name to another one.
  const isSameRun = serverEpoch === null || listed.value.serverEpoch === serverEpoch;
  const isOpen = listed.value.sessions.some((session) => session.tabId === tabId);
  if (isSameRun && isOpen && !isInTile(page)) {
    const closed = await runAtomCommand(
      appAtomRegistry,
      previewEnvironment.close,
      { environmentId, input: { threadId, tabId } },
      { reportFailure: false },
    );
    if (closed._tag !== "Success") return;
  }
  forget(page);
}

const closeAll = (environmentId: EnvironmentId) => {
  for (const page of useDropdownPageCloses.getState().pages)
    if (page.environmentId === environmentId) void closeOnServer(page);
};

/**
 * Closes a drop-down page whose tile is gone. It leaves the window at once, and its server closes it
 * now or, while that computer is away or refuses, when it is connected again.
 */
export function closeDropdownPage(ref: ScopedThreadRef, tabId: string) {
  const { serverEpoch } = readThreadPreviewState(ref);
  const page: ClosingPage = { ...ref, tabId, serverEpoch };
  const { pages } = useDropdownPageCloses.getState();
  if (!isPageClosing(pages, ref, serverEpoch, tabId))
    useDropdownPageCloses.setState({ pages: [...pages, page] });
  beginPreviewSessionClose(ref, tabId);
  if (appAtomRegistry.get(canCloseAtom(ref.environmentId))) closeAll(ref.environmentId);
}

/** App-lifetime: finishes remembered closes at the start and each time their computer is back. */
export function startDropdownPageCloses(): () => void {
  const watched = new Map<EnvironmentId, () => void>();
  const watch = () => {
    const waiting = new Set(
      useDropdownPageCloses.getState().pages.map(({ environmentId }) => environmentId),
    );
    for (const [environmentId, stop] of watched) {
      if (waiting.has(environmentId)) continue;
      watched.delete(environmentId);
      stop();
    }
    for (const environmentId of waiting) {
      if (watched.has(environmentId)) continue;
      watched.set(
        environmentId,
        appAtomRegistry.subscribe(canCloseAtom(environmentId), (canClose) => {
          if (canClose) closeAll(environmentId);
        }),
      );
    }
  };
  watch();
  for (const environmentId of watched.keys())
    if (appAtomRegistry.get(canCloseAtom(environmentId))) closeAll(environmentId);
  const unsubscribe = useDropdownPageCloses.subscribe(watch);
  return () => {
    unsubscribe();
    for (const stop of watched.values()) stop();
  };
}
