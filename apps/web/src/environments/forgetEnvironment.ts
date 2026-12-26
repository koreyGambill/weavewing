import { type EnvironmentId, resolveBrowserProfiles } from "@weave/contracts";

import { useBrowserFaviconStore } from "../browserFaviconStore";
import { useBrowserHistoryStore } from "../browserHistoryStore";
import { useClosedViewStore } from "../closedViewStore";
import { forgetExpandedDirectories } from "../components/files/fileTreeExpansion";
import { previewBridge } from "../components/preview/previewBridge";
import { useWorkspaceNavigation } from "../components/reviews/workspaceNavigation";
import { useDiffPanelStore } from "../diffPanelStore";
import { useDropdownTerminalStore } from "../dropdownTerminalStore";
import { LAST_USED_PROJECT_STORAGE_KEY, readLastUsedProjectKey } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { getClientSettings } from "../hooks/useSettings";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useUiStateStore } from "../uiStateStore";

/**
 * Deletes what this window remembers of using a server: recent threads and their titles, closed
 * views, the built-in browser's history, panel layouts and terminal tabs. Prompts the user set
 * aside name no server and were never sent, so they stay.
 */
export function forgetEnvironmentUse(environmentId: EnvironmentId): void {
  const prefix = `${environmentId}:`;
  const others = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !key.startsWith(prefix)));
  const otherKeys = (keys: ReadonlyArray<string>) => keys.filter((key) => !key.startsWith(prefix));

  useWorkspaceNavigation.setState(({ recent, stack, cursor }) => {
    const isOther = ({ ref }: (typeof recent)[number]) => ref.environmentId !== environmentId;
    return {
      recent: recent.filter(isOther),
      stack: stack.filter(isOther),
      cursor: stack.slice(0, cursor + 1).filter(isOther).length - 1,
      pendingKey: null,
    };
  });
  useClosedViewStore.setState(({ entries }) => ({
    entries: entries.filter(
      (entry) =>
        entry.threadRef.environmentId !== environmentId &&
        !(
          entry.kind === "panel-tab" &&
          "environmentId" in entry.surface &&
          entry.surface.environmentId === environmentId
        ),
    ),
  }));
  useBrowserHistoryStore.setState((state) => ({
    byProjectKey: others(state.byProjectKey),
    projectKeyByThreadKey: others(state.projectKeyByThreadKey),
    pendingVisitsByThreadKey: others(state.pendingVisitsByThreadKey),
  }));
  useBrowserFaviconStore.setState((state) => ({
    byKey: others(state.byKey),
    pendingByThreadKey: others(state.pendingByThreadKey),
  }));
  useDiffPanelStore.setState((state) => ({
    byThreadKey: others(state.byThreadKey),
    branchBaseRefByThreadKey: others(state.branchBaseRefByThreadKey),
  }));
  useTerminalUiStateStore.setState((state) => ({
    terminalUiStateByThreadKey: others(state.terminalUiStateByThreadKey),
    suppressedTerminalIdsByThreadKey: others(state.suppressedTerminalIdsByThreadKey),
  }));
  useRightPanelStore.setState((state) => ({
    byThreadKey: others(state.byThreadKey),
    threadPanelVisibilityByThreadKey: others(state.threadPanelVisibilityByThreadKey),
    userActionRevisionByThreadKey: others(state.userActionRevisionByThreadKey),
    closeRevisionByThreadKey: others(state.closeRevisionByThreadKey),
  }));
  const terminals = useDropdownTerminalStore.getState();
  for (const { id, target } of terminals.tabs)
    if (target?.environmentId === environmentId) terminals.removeTab(id);
  useUiStateStore.setState((state) => ({
    threadLastVisitedAtById: others(state.threadLastVisitedAtById),
    threadChangedFilesExpandedById: others(state.threadChangedFilesExpandedById),
    projectExpandedById: others(state.projectExpandedById),
    projectOrder: otherKeys(state.projectOrder),
    sidebarProjectScopeKeys: otherKeys(state.sidebarProjectScopeKeys),
    sidebarEnvironmentScopeIds: state.sidebarEnvironmentScopeIds.filter(
      (id) => id !== environmentId,
    ),
  }));
  forgetExpandedDirectories(prefix);
  if (readLastUsedProjectKey()?.startsWith(prefix))
    removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
}

/** Deletes the desktop browser's sign-ins and files for a server. Each server has its own. */
export async function forgetEnvironmentBrowserData(environmentId: EnvironmentId): Promise<void> {
  const bridge = previewBridge;
  if (!bridge) return;
  await Promise.all(
    resolveBrowserProfiles(getClientSettings().browserProfiles).flatMap(({ id }) => [
      bridge.clearCookies(environmentId, id),
      bridge.clearCache(environmentId, id),
    ]),
  );
}
