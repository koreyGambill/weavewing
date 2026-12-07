import { DROPDOWN_TERMINAL_THREAD_ID, type EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  newDropdownTerminalTabId,
  nextDropdownTerminalSessionName,
  restoreDropdownTerminalTabs,
} from "./dropdownTerminal.logic";
import { resolveStorage } from "./lib/storage";

export interface DropdownTerminalTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly external: boolean;
}

export interface DropdownWorkspaceTab {
  readonly id: string;
  readonly label: string;
  readonly themeId?: string | undefined;
}

export function dropdownWorkspaces(session: DropdownTerminalTab): readonly DropdownWorkspaceTab[] {
  return session.workspaces ?? [{ id: session.id, label: "Tab" }];
}

export function activeDropdownWorkspace(session: DropdownTerminalTab): DropdownWorkspaceTab {
  const workspaces = dropdownWorkspaces(session);
  return workspaces.find(({ id }) => id === session.activeWorkspaceId) ?? workspaces[0]!;
}

/**
 * A drop-down tab keeps its own tiles and shells on one machine. Its `id` is the thread id its
 * terminals are keyed under, so the server keeps each tab's shells and history apart.
 */
export interface DropdownTerminalTab {
  readonly id: string;
  readonly name: string | null;
  readonly themeId?: string | undefined;
  readonly workspaces?: readonly DropdownWorkspaceTab[];
  readonly activeWorkspaceId?: string;
  readonly accent?: string | undefined;
  readonly terminalThemes?: Readonly<Record<string, string>>;
  /**
   * The machine as last seen, so a tab still names it while disconnected or after a restart.
   * Null until the first tab is shown on the default machine.
   */
  readonly target: DropdownTerminalTarget | null;
}

// The first tab keeps the id the drop-down used before tabs, so its shells and layout carry over.
const FIRST_TAB: DropdownTerminalTab = {
  id: DROPDOWN_TERMINAL_THREAD_ID,
  name: nextDropdownTerminalSessionName([]),
  target: null,
};

interface DropdownTerminalState {
  open: boolean;
  expanded: boolean;
  tabs: readonly DropdownTerminalTab[];
  activeTabId: string;
  movingWorkspaceCounts: Readonly<Record<string, number>>;
  /** Opens a tab on `target` after the active one and shows it. */
  addTab: (target: DropdownTerminalTarget | null, tabId?: string, name?: string) => string;
  selectTab: (tabId: string) => void;
  renameTab: (tabId: string, name: string) => void;
  addWorkspace: (sessionId: string) => void;
  renameWorkspace: (sessionId: string, workspaceId: string, label: string) => void;
  selectWorkspace: (sessionId: string, workspaceId: string) => void;
  setWorkspaceTheme: (sessionId: string, workspaceId: string, themeId: string | undefined) => void;
  removeWorkspace: (sessionId: string, workspaceId: string) => void;
  setTerminalTheme: (tabId: string, terminalId: string, themeId: string | undefined) => void;
  setSessionAccent: (tabId: string, accent: string | undefined) => void;
  setTabTheme: (tabId: string, themeId: string | undefined) => void;
  setTabTarget: (tabId: string, target: DropdownTerminalTarget) => void;
  /** Forgets a tab whose terminals are gone; an empty list keeps the machine picker available. */
  removeTab: (tabId: string) => void;
  toggle: () => void;
  close: () => void;
  toggleExpanded: () => void;
}

// What had focus before the drop-down opened; hiding hands focus back to it.
let returnFocus: HTMLElement | null = null;

export function activeDropdownTerminalTab(
  state: Pick<DropdownTerminalState, "tabs" | "activeTabId">,
): DropdownTerminalTab | null {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? state.tabs[0] ?? null;
}

export const useDropdownTerminalStore = create<DropdownTerminalState>()(
  persist(
    (set, get) => ({
      open: false,
      expanded: false,
      tabs: [FIRST_TAB],
      activeTabId: FIRST_TAB.id,
      movingWorkspaceCounts: {},
      addTab: (target, tabId = newDropdownTerminalTabId(), name) => {
        set((state) => {
          const tab: DropdownTerminalTab = {
            id: tabId,
            name: name?.trim() || nextDropdownTerminalSessionName(state.tabs),
            target,
          };
          const index = state.tabs.findIndex((entry) => entry.id === state.activeTabId);
          const tabs = [...state.tabs];
          tabs.splice(index < 0 ? tabs.length : index + 1, 0, tab);
          return { tabs, activeTabId: tab.id };
        });
        return tabId;
      },
      selectTab: (activeTabId) => {
        if (get().tabs.some((tab) => tab.id === activeTabId)) set({ activeTabId });
      },
      renameTab: (tabId, name) =>
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === tabId ? { ...tab, name: name.trim() || tab.name } : tab,
          ),
        })),
      setSessionAccent: (tabId, accent) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, accent } : tab)),
        })),
      setTabTheme: (tabId, themeId) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, themeId } : tab)),
        })),
      addWorkspace: (sessionId) =>
        set((state) => ({
          tabs: state.tabs.map((session) => {
            if (session.id !== sessionId) return session;
            const workspaces = dropdownWorkspaces(session);
            const id = newDropdownTerminalTabId();
            return {
              ...session,
              activeWorkspaceId: id,
              workspaces: [...workspaces, { id, label: "Tab" }],
            };
          }),
        })),
      renameWorkspace: (sessionId, workspaceId, label) =>
        set((state) => ({
          tabs: state.tabs.map((session) =>
            session.id === sessionId
              ? {
                  ...session,
                  workspaces: dropdownWorkspaces(session).map((workspace) =>
                    workspace.id === workspaceId
                      ? { ...workspace, label: label.trim() || workspace.label }
                      : workspace,
                  ),
                }
              : session,
          ),
        })),
      selectWorkspace: (sessionId, workspaceId) =>
        set((state) => ({
          activeTabId: sessionId,
          tabs: state.tabs.map((session) =>
            session.id === sessionId ? { ...session, activeWorkspaceId: workspaceId } : session,
          ),
        })),
      setWorkspaceTheme: (sessionId, workspaceId, themeId) =>
        set((state) => ({
          tabs: state.tabs.map((session) =>
            session.id === sessionId
              ? {
                  ...session,
                  workspaces: dropdownWorkspaces(session).map((workspace) =>
                    workspace.id === workspaceId ? { ...workspace, themeId } : workspace,
                  ),
                }
              : session,
          ),
        })),
      removeWorkspace: (sessionId, workspaceId) => {
        const session = get().tabs.find(({ id }) => id === sessionId);
        if (!session) return;
        const workspaces = dropdownWorkspaces(session);
        const index = workspaces.findIndex(({ id }) => id === workspaceId);
        if (index < 0) return;
        const remaining = workspaces.filter(({ id }) => id !== workspaceId);
        if (remaining.length === 0) {
          get().removeTab(sessionId);
          return;
        }
        set((state) => ({
          tabs: state.tabs.map((entry) =>
            entry.id === sessionId
              ? {
                  ...entry,
                  workspaces: remaining,
                  activeWorkspaceId:
                    activeDropdownWorkspace(entry).id === workspaceId
                      ? remaining[Math.min(index, remaining.length - 1)]!.id
                      : activeDropdownWorkspace(entry).id,
                }
              : entry,
          ),
        }));
      },
      setTerminalTheme: (tabId, terminalId, themeId) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => {
            if (tab.id !== tabId) return tab;
            const terminalThemes = { ...tab.terminalThemes };
            if (themeId) terminalThemes[terminalId] = themeId;
            else delete terminalThemes[terminalId];
            return { ...tab, terminalThemes };
          }),
        })),
      setTabTarget: (tabId, target) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === tabId ? { ...tab, target } : tab)),
        })),
      removeTab: (tabId) => {
        const { tabs, activeTabId } = get();
        const index = tabs.findIndex((tab) => tab.id === tabId);
        if (index < 0) return;
        const remaining = tabs.filter((tab) => tab.id !== tabId);
        set({
          tabs: remaining,
          activeTabId:
            activeTabId === tabId
              ? (remaining[Math.min(index, remaining.length - 1)]?.id ?? "")
              : activeTabId,
        });
      },
      toggle: () => {
        if (get().open) {
          get().close();
          return;
        }
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        set({ open: true });
      },
      close: () => {
        if (!get().open) return;
        // Focus the user moved elsewhere while it was open stays where they put it.
        const active = document.activeElement;
        const focusInPanel =
          active === null ||
          active === document.body ||
          active.closest("[data-dropdown-terminal]") !== null;
        set({ open: false });
        const target = returnFocus;
        returnFocus = null;
        if (focusInPanel && target?.isConnected) target.focus({ preventScroll: true });
      },
      toggleExpanded: () => set((state) => ({ expanded: !state.expanded })),
    }),
    {
      name: "t3code:dropdown-terminal-tabs",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ tabs: state.tabs, activeTabId: state.activeTabId }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as { tabs?: unknown; activeTabId?: unknown };
        const tabs = restoreDropdownTerminalTabs(saved.tabs) ?? current.tabs;
        return {
          ...current,
          tabs,
          activeTabId: tabs.find((tab) => tab.id === saved.activeTabId)?.id ?? tabs[0]?.id ?? "",
        };
      },
    },
  ),
);
