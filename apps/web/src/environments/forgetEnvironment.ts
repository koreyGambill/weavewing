import type { EnvironmentId } from "@weave/contracts";

import { useDropdownCloses } from "../dropdownCloses";
import { useBrowserFaviconStore } from "../browserFaviconStore";
import { useBrowserHistoryStore } from "../browserHistoryStore";
import { useClosedViewStore } from "../closedViewStore";
import { useChannelDrafts } from "../components/channels/channelDrafts";
import { forgetExpandedDirectories } from "../components/files/fileTreeExpansion";
import { forgetPullRequestDetailSnapshots } from "../components/pullRequest/pullRequestDetail.logic";
import {
  readPullRequestListPreferences,
  writePullRequestListPreferences,
} from "../components/pullRequest/pullRequestListPreferences";
import { useWorkspaceNavigation } from "../components/reviews/workspaceNavigation";
import { useDiffPanelStore } from "../diffPanelStore";
import { useDropdownTerminalStore } from "../dropdownTerminalStore";
import { LAST_USED_PROJECT_STORAGE_KEY, readLastUsedProjectKey } from "../hooks/useHandleNewThread";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { useRightPanelStore } from "../rightPanelStore";
import { keptPins } from "../state/libraryPins";
import { forgetPullRequestListAnswers } from "../state/pullRequests";
import { useTerminalThemeMatches } from "../terminalThemeRules";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useUiStateStore } from "../uiStateStore";

/** Stores that name servers in their values. The others name the server in the key. */
const USE_STORAGE_KEYS = [
  "weave-workspace-navigation",
  "weave:closed-views:v2",
  "weave:browser-history:v1",
  "weave:browser-favicons:v1",
  "weave:diff-panel-state:v1",
  "weave:terminal-state:v1",
  "weave:terminal-theme-matches",
  "weave:right-panel-state:v2",
  "weave:library-pins:v1",
  "weave:dropdown-terminal-tabs",
  "weave:dropdown-page-closes:v1",
  "weave:ui-state:v1",
  "weave.fileTreeExpandedDirectories",
  "weave.pullRequests.preferences",
  LAST_USED_PROJECT_STORAGE_KEY,
];

/** What the user wrote or chose for a server. It stays while the server stays listed. */
const USER_MADE_KEY_PREFIXES = [
  "weave:workmap-checklist-starters:",
  "weave:tab-names:",
  "weave:tab-themes:",
  "weave:tile-themes:",
];
const isUserMade = (key: string) => USER_MADE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));

/** Such as a thread's tab names or a project's checklist starters. */
function isKeyOfEnvironment(key: string, environmentId: EnvironmentId): boolean {
  // Pull request trust belongs to the pairing, and removing the server ends it.
  if (!key.startsWith("weave") || key.startsWith("weave:github-routing:")) return false;
  return (
    key.includes(`:${environmentId}:`) ||
    key.endsWith(`:${environmentId}`) ||
    key.includes(JSON.stringify(environmentId))
  );
}

/** Whether `forgetEnvironmentUse` would find something to delete while the server stays listed. */
export function remembersEnvironmentUse(environmentId: EnvironmentId): boolean {
  return Object.keys(localStorage).some(
    (key) =>
      (isKeyOfEnvironment(key, environmentId) && !isUserMade(key)) ||
      ((USE_STORAGE_KEYS.includes(key) || key.startsWith("weave.pullRequests.listScope:")) &&
        (localStorage.getItem(key) ?? "").includes(environmentId)),
  );
}

/**
 * Deletes what this window remembers of using a server: recent threads and their titles, closed
 * views, the pins last read, the built-in browser's history, panel layouts, terminal tabs and the pull requests it
 * kept. Tab names, tile themes and checklist starters are the user's own, so they go only when the
 * server is removed. Prompts the user set aside name no server and were never sent, so they stay.
 */
export function forgetEnvironmentUse(
  environmentId: EnvironmentId,
  { removed }: { readonly removed: boolean },
): void {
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
  useDropdownCloses.setState(({ pages, devices }) => ({
    pages: pages.filter((page) => page.environmentId !== environmentId),
    devices: devices.filter((device) => device.environmentId !== environmentId),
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
  keptPins.setState(({ lists }) => ({
    lists: Object.fromEntries(
      Object.entries(lists).filter(([key]) => !key.startsWith(`${environmentId} `)),
    ),
  }));
  if (removed) useChannelDrafts.setState(({ drafts }) => ({ drafts: others(drafts) }));
  forgetExpandedDirectories(prefix);
  useTerminalThemeMatches.setState((state) => others(state), true);
  const {
    environmentId: listed,
    projectId: _projectId,
    host: _host,
    ...preferences
  } = readPullRequestListPreferences();
  if (listed === environmentId) writePullRequestListPreferences(preferences);
  forgetPullRequestDetailSnapshots(localStorage, environmentId);
  forgetPullRequestListAnswers(localStorage, environmentId);
  for (const key of Object.keys(localStorage))
    if (isKeyOfEnvironment(key, environmentId) && (removed || !isUserMade(key)))
      removeLocalStorageItem(key);
  if (readLastUsedProjectKey()?.startsWith(prefix))
    removeLocalStorageItem(LAST_USED_PROJECT_STORAGE_KEY);
}
