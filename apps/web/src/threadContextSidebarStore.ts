import type { ScopedThreadRef } from "@weave/contracts";
import { openThreadQuestions } from "./components/questions/openThreadQuestions";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";
import type { TodoFilter } from "./components/reviews/todoList.logic";
import { viewSpansThreads, type ViewId, type ViewSectionId } from "./components/ToolSidebar.logic";
import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  openerThreadScope,
  setPanelThreadScope,
  type PanelThreadScope,
} from "./panelThreadScope";
import {
  adoptRetiredRailSelection,
  readSideAreaContext,
  useToolSidebarStore,
} from "./toolSidebarStore";

export interface ShowTarget {
  /**
   * The thread the view is for. The side panel follows it when it already follows that thread,
   * and otherwise locks to it.
   */
  readonly thread?: ScopedThreadRef;
  /** The opener is navigating to `thread`; arriving there keeps the view open. */
  readonly arriving?: boolean;
  readonly artifactId?: string;
  /** The thread the artifact belongs to, when the request is not about one thread. */
  readonly artifactThread?: ScopedThreadRef;
  readonly environmentId?: string;
  /** The section of a merged view to expand and scroll to. */
  readonly section?: ViewSectionId;
}

/** The automation the Automations view shows in detail; it outlives switching threads. */
export interface AutomationSelection {
  readonly environmentId: string;
  readonly taskId: string;
}

/** What each view remembers between openings: filters, scopes and the item it opens on. */
interface ThreadContextSidebarState {
  todoFilter: TodoFilter;
  todoShowClosed: boolean;
  /** All lists open follow-ups and your todos across the environment's threads. */
  todoScope: "thread" | "all";
  environmentSelection: { thread: ScopedThreadRef; id: string } | null;
  /** The artifact the Artifacts view opens on, for its thread only; null lists them all. */
  artifactSelection: { thread: ScopedThreadRef | null; id: string } | null;
  automationSelection: AutomationSelection | null;
  /** Whether Automations shows its rules or their run history. */
  automationTab: "rules" | "runs";
  setAutomationTab: (tab: "rules" | "runs") => void;
  selectAutomation: (selection: AutomationSelection | null) => void;
  /** Sections of merged views the viewer collapsed; every other section is expanded. */
  collapsedSections: ReadonlyArray<ViewSectionId>;
  toggleSection: (section: ViewSectionId) => void;
  /** Opens a view in the side panel on the item `target` names. */
  show: (view: ViewId, target?: ShowTarget) => void;
  selectArtifact: (thread: ScopedThreadRef, id: string | null) => void;
  setTodoFilter: (filter: TodoFilter) => void;
  setTodoShowClosed: (show: boolean) => void;
  setTodoScope: (scope: "thread" | "all") => void;
  selectEnvironment: (thread: ScopedThreadRef, id: string | null) => void;
}

/**
 * The scope an opener of Automations sets. One that opens a rule, chosen just before, lists every
 * rule so that rule is among them; one that names a thread lists that thread's rules.
 */
function automationsOpenerScope(
  target: ShowTarget,
  state: Pick<ThreadContextSidebarState, "automationSelection">,
): PanelThreadScope {
  if (target.thread === undefined)
    return state.automationSelection === null ? CURRENT_THREAD_SCOPE : ALL_THREADS_SCOPE;
  // Automations spans threads, so it stays on the thread the side area follows now.
  return openerThreadScope(target.thread, readSideAreaContext().selected);
}

export const useThreadContextSidebarStore = create<ThreadContextSidebarState>()(
  persist(
    (set, get) => ({
      todoFilter: "all",
      todoShowClosed: false,
      todoScope: "thread",
      environmentSelection: null,
      artifactSelection: null,
      automationSelection: null,
      automationTab: "rules",
      setAutomationTab: (automationTab) => set({ automationTab }),
      collapsedSections: [],
      toggleSection: (section) =>
        set((state) => ({
          collapsedSections: state.collapsedSections.includes(section)
            ? state.collapsedSections.filter((entry) => entry !== section)
            : [...state.collapsedSections, section],
        })),
      // Opening one automation shows it among the rules, not the run history.
      selectAutomation: (automationSelection) =>
        set(
          automationSelection === null
            ? { automationSelection }
            : { automationSelection, automationTab: "rules" },
        ),
      show: (view, target = {}) => {
        const { section } = target;
        if (view === "checklist" && section === "checklist:answers") {
          const thread = target.thread ?? readSideAreaContext().selected;
          if (thread) openThreadQuestions(thread, target.arriving, { tab: "answers" });
          else useToolSidebarStore.getState().dispatch({ type: "show", view: "questions" });
          return;
        }
        set((state) => ({
          ...(section
            ? {
                collapsedSections: state.collapsedSections.filter((entry) => entry !== section),
              }
            : {}),
          ...(view === "links" && section === "links:artifacts"
            ? {
                artifactSelection: target.artifactId
                  ? {
                      thread: target.thread ?? target.artifactThread ?? null,
                      id: target.artifactId,
                    }
                  : null,
              }
            : {}),
          ...(section === "work-map:map"
            ? {
                environmentSelection:
                  target.thread && target.environmentId
                    ? { thread: target.thread, id: target.environmentId }
                    : null,
              }
            : {}),
        }));
        // A view that spans threads names a thread only to filter by it, not to show it.
        useToolSidebarStore.getState().dispatch({
          type: "show",
          view,
          ...(section ? { section } : {}),
          ...(target.thread && !viewSpansThreads(view)
            ? {
                thread: target.thread,
                arriving: target.arriving === true,
              }
            : {}),
        });
        if (view === "automations")
          setPanelThreadScope(view, automationsOpenerScope(target, get()));
      },
      selectArtifact: (thread, id) => set({ artifactSelection: id ? { thread, id } : null }),
      setTodoFilter: (todoFilter) => set({ todoFilter }),
      setTodoShowClosed: (todoShowClosed) => set({ todoShowClosed }),
      setTodoScope: (todoScope) => set({ todoScope }),
      selectEnvironment: (thread, id) => set({ environmentSelection: id ? { thread, id } : null }),
    }),
    {
      name: "weave:thread-context-sidebar",
      version: 3,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
      partialize: ({ todoFilter, todoShowClosed, todoScope, collapsedSections }) => ({
        todoFilter,
        todoShowClosed,
        todoScope,
        collapsedSections,
      }),
      // v0 stored the retired right panel's { open, view }; v1 and v2 the left rail's view and last
      // tool. The side panel shows views now, so it takes the selection and the rail's fields go.
      migrate: (persisted, version) => {
        const { view, lastTool, hidden, ...rest } = (persisted ?? {}) as {
          view?: unknown;
          lastTool?: unknown;
          hidden?: unknown;
        };
        adoptRetiredRailSelection(
          version === 0
            ? { lastTool: view ?? "checklist" }
            : {
                view,
                lastTool,
                hidden:
                  version === 1 && Array.isArray(hidden)
                    ? hidden.map((id) => (id === "status" ? "inbox" : id))
                    : hidden,
              },
        );
        return rest as Partial<ThreadContextSidebarState>;
      },
    },
  ),
);
