import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import type { DraftId } from "../composerDraftStore";
import type { LucideIcon } from "lucide-react";
import { createElement, lazy, Suspense, type ComponentType, type ReactNode } from "react";

import {
  VIEW_IDS,
  VIEW_TITLES,
  type ThreadViewId,
  type ViewId,
  type ViewLayout,
} from "../components/ToolSidebar.logic";
import { ChannelsMark, ChannelsView } from "../components/channels/ChannelsView";
import { environmentNotesOfferedAtom } from "../state/threadNotes";
import { throughputSummary } from "../state/throughput";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";
import { makeUnavailableViewsAtom } from "./viewPermissions";
import { ThroughputView } from "./throughput/ThroughputView";
import { WorkView } from "./WorkView";
import type { ArcSection } from "../components/initiative/arcSection";
import type { ContextTab, LibraryTile, WorkTab } from "../components/ToolSidebar.logic";
import { AutomationsTool } from "../components/automations/AutomationsTool";
import { ScriptsTool } from "../components/scripts/ScriptsTool";
import { WaitingTool } from "../components/questions/WaitingTool";
import { useToolSidebarStore } from "../toolSidebarStore";
import { CalendarTool } from "../components/CalendarTool";
import { GlobalViewBody } from "./GlobalViewBody";
import { VIEW_ICONS } from "./viewIcons";
import { SettingsTileSlot } from "../components/settings/settingsTile";
import { ThreadViewBody } from "./ThreadViewBody";
import {
  ChecklistCount,
  LibraryCount,
  LibraryCountHint,
  WaitingCount,
  WaitingCountHint,
} from "./threadViewCounts";
import type { ViewCountProps } from "./ViewCount";
import { viewSupportsHost } from "./viewHost.logic";

export type { ViewId, ViewLayout };
export type RegisteredViewId = ViewId;
export type ViewScope = "thread" | "global";
/** Where a view's body renders. Views live beside the conversation, never in place of it. */
export type ViewHost = "panel" | "tile";

const UsageTool = lazy(async () => ({
  default: (await import("../components/usage/UsagePage")).UsageTool,
}));
const EnvironmentNotes = lazy(async () => ({
  default: (await import("../components/notes/EnvironmentNotes")).EnvironmentNotes,
}));
const ToolSettingsView = lazy(async () => ({
  default: (await import("../components/ToolSidebar")).ToolSettingsView,
}));
const ShortcutReference = lazy(async () => ({
  default: (await import("../components/sidebar/ShortcutReferenceDialog")).ShortcutReference,
}));
// A view's code loads on first open; say so rather than show an empty pane meanwhile.
const lazyView = (view: ReactNode) =>
  createElement(
    Suspense,
    {
      fallback: createElement(
        "p",
        { role: "status", className: "p-3 text-xs text-muted-foreground" },
        "Loading…",
      ),
    },
    view,
  );
/** A draft that has no thread yet; Inspect previews its starting context. */
export interface ViewDraft {
  readonly draftId: DraftId;
  readonly threadRef: ScopedThreadRef;
}

/**
 * The thread a thread view shows, or else the selected draft. A global view gets the thread it was
 * opened beside, to offer filtering by it.
 */
export interface ViewTarget {
  readonly threadRef: ScopedThreadRef | null;
  readonly draft: ViewDraft | null;
}

/** Elements the host provides around a view: its heading's button row. */
export interface ViewSlots {
  readonly actions: HTMLDivElement | null;
}

/**
 * One view any host can show. A view takes its thread only from `target` and its layout only
 * from `layout`, never from the route or its own media queries, so every host behaves the same.
 * Hosts mount a view only while it is visible.
 */
export interface ViewDefinition {
  readonly id: RegisteredViewId;
  readonly title: string;
  readonly icon: LucideIcon;
  /** What the view shows and who writes it, for the host's about note. */
  readonly about: string;
  readonly scope: ViewScope;
  /** Below this width the view renders `compact`; a view without a compact layout omits it. */
  readonly compactBelowPx?: number;
  /** The narrowest width where the full layout is useful; hosts never place it narrower. */
  readonly minWidthPx: number;
  /**
   * The view's attention indicator, from data held by other readers. Hosts defer queries.
   */
  readonly PickerCount?: ComponentType<ViewCountProps>;
  /**
   * What `PickerCount` counts, in words: under the view's name in its rail tooltip, and as the rail
   * button's accessible description.
   */
  readonly CountHint?: ComponentType;
  /**
   * Whether a connection may use the view on an environment. Hosts, the picker and the command
   * palette leave out a view this denies, so a client without the grant never offers it.
   */
  readonly permission?: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
  /** Hosts that render this view's body; omitted means the side panel and tiles. */
  readonly hosts?: ReadonlyArray<ViewHost>;
  readonly render: (props: {
    readonly target: ViewTarget;
    readonly layout: ViewLayout;
    readonly host: ViewHost;
    readonly width: number;
    readonly slots: ViewSlots;
    readonly workTab?: WorkTab;
    readonly onWorkTabChange?: (tab: WorkTab) => void;
    /** The initiative a Work tile shows; the side panel keeps its own. */
    readonly initiative?: ArcSection | null;
    readonly onInitiativeChange?: (section: ArcSection | null) => void;
    /** Names the tile, so two of one view keep their own searches; the side panel has none. */
    readonly tileId?: string;
    /** The tile belongs to no thread, so the Library in it has every thread and nothing of one. */
    readonly threadless?: boolean;
    /** Which of a thread's Library tiles it is; the side panel is none. */
    readonly libraryTile?: LibraryTile;
    /** The Context tab a tile shows; the side panel keeps its own. */
    readonly contextTab?: ContextTab;
    readonly onContextTabChange?: (tab: ContextTab) => void;
  }) => ReactNode;
}

function threadView<Id extends ThreadViewId>(
  id: Id,
  about: string,
  PickerCount?: ViewDefinition["PickerCount"],
  CountHint?: ViewDefinition["CountHint"],
): ViewDefinition & { readonly id: Id } {
  const title = VIEW_TITLES[id];
  return {
    id,
    title,
    icon: VIEW_ICONS[id],
    about,
    ...(PickerCount ? { PickerCount } : {}),
    ...(CountHint ? { CountHint } : {}),
    scope: "thread",
    minWidthPx: 280,
    render: ({ target, host, tileId, threadless, libraryTile, contextTab, onContextTabChange }) =>
      createElement(ThreadViewBody, {
        view: id,
        title,
        target,
        host: host === "tile" ? "tile" : "panel",
        tileId,
        threadless,
        libraryTile,
        contextTab,
        onContextTabChange,
      }),
  };
}

const DEFINITIONS: { readonly [Id in RegisteredViewId]: ViewDefinition & { readonly id: Id } } = {
  checklist: threadView(
    "checklist",
    "Your bookmarks and personal to-dos. Add, organize, and check off to-dos here.",
    ChecklistCount,
  ),
  links: threadView(
    "links",
    "The Library lists what agents made or pointed to, in this thread or in all of them: documents and pages, with any questions they ask you to answer there, pictures, files, links, pull requests, tickets and related threads. Search it, choose a kind, and pin what you need often.",
    LibraryCount,
    LibraryCountHint,
  ),
  details: threadView(
    "details",
    "What the thread carries and spends: its history and handoff, its brief, its overrides, and what the agent loaded and spent on context and usage. Overrides holds the rare, temporary exceptions that apply here, each with a scope and an end date and a way to end it early, then any permanent guidance from before overrides, which you can withdraw once it lives at its source. It also keeps their history, what a new thread receives, and what an agent proposed for you to confirm. Its workspace, branch and environments are in Work, and its automations in Automations.",
  ),
  inbox: {
    id: "inbox",
    title: VIEW_TITLES.inbox,
    icon: VIEW_ICONS.inbox,
    about:
      "Scrollback for reports from automations and agents, with Alerts for high-priority posts.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: ChannelsMark,
    render: ({ target }) => createElement(ChannelsView, { threadRef: target.threadRef }),
  },
  questions: {
    id: "questions",
    title: VIEW_TITLES.questions,
    icon: VIEW_ICONS.questions,
    about:
      "Collaboration with agents in every thread and project: questions to decide, tracked answers to read, and tasks only you can do. Open a row to answer it there; an answer goes into its thread's composer. Agents ask with question_ask; you answer here. A thread's overrides and proposed guidance are in its Context.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: WaitingCount,
    CountHint: WaitingCountHint,
    // The thread on screen only aims the answer footer.
    render: ({ target, host }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.questions, flush: true },
        createElement(WaitingTool, {
          threadRef: target.threadRef,
          active: false,
          // Escape closes the side panel that hosts the view; a tile closes from its own control.
          onClose: () => {
            if (host === "panel") useToolSidebarStore.getState().dispatch({ type: "close" });
          },
        }),
      ),
  },
  automations: {
    id: "automations",
    title: VIEW_TITLES.automations,
    icon: VIEW_ICONS.automations,
    about:
      "Rules that act on their own: each runs an agent when its trigger fires, on a schedule, a webhook or an event such as a turn ending. See when each fires next and how its last run went, pause or edit it, run it now, and open its runs. Beside a thread, it offers that thread an idle work check-in.",
    scope: "global",
    minWidthPx: 280,
    render: ({ target }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.automations, flush: true },
        createElement(AutomationsTool, { threadRef: target.threadRef }),
      ),
  },
  scripts: {
    id: "scripts",
    title: VIEW_TITLES.scripts,
    icon: VIEW_ICONS.scripts,
    about:
      "Your own script files, run on their computer without a model. Choose the folders to look in; a file is listed when a line at its top says “Weavewing: Name”, or when you add it. Run and stop a script here, and see what it printed.",
    scope: "global",
    minWidthPx: 280,
    render: ({ target }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.scripts, flush: true },
        createElement(ScriptsTool, { threadRef: target.threadRef }),
      ),
  },
  calendar: {
    id: "calendar",
    title: VIEW_TITLES.calendar,
    icon: VIEW_ICONS.calendar,
    about:
      "Each day's events from the iCal calendars this environment subscribes to, with the automation runs scheduled that day. Manage the automations themselves in Automations, and add or remove calendars under Settings → Calendar.",
    scope: "global",
    minWidthPx: 280,
    render: () =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.calendar, flush: true },
        createElement(CalendarTool),
      ),
  },
  throughput: {
    id: "throughput",
    title: VIEW_TITLES.throughput,
    icon: VIEW_ICONS.throughput,
    about:
      "This server's load against its cores and Sparkwing's estimate of the CPU outside the scheduler, how long admitted jobs wait and run, how often the project's default branch moves, and the health of Sparkwing's controller. A source it cannot read says why.",
    scope: "global",
    compactBelowPx: 520,
    minWidthPx: 280,
    permission: (environmentId) => throughputSummary.permissionAtom(environmentId),
    render: ({ target, layout, width }) => createElement(ThroughputView, { target, layout, width }),
  },
  "work-map": {
    id: "work-map",
    title: VIEW_TITLES["work-map"],
    icon: VIEW_ICONS["work-map"],
    about:
      "Workmap draws each arc as a lane of its threads, with their subagents, goals, open questions and what each waits on, as a canvas or a list; settled threads stay hidden until you show them. Arc lists every arc with its goals and, beside the list, how the chosen arc or goal is going. Environments shows this thread's workspace, branch, changes, servers and Xwing environments above the work in flight across environments; Activity shows the threads it is related to and when it and its delegates ran; Pull requests checks reviews and checks; and Bitwing, where this connection may read it, shows the tickets this thread links, the group tree, search across every ticket and each ticket's description and comments, read-only.",
    scope: "global",
    compactBelowPx: 520,
    minWidthPx: 280,
    render: (props) => createElement(WorkView, props),
  },
  settings: {
    id: "settings",
    title: VIEW_TITLES.settings,
    icon: VIEW_ICONS.settings,
    about: "Configure Weavewing and its connected computers.",
    scope: "global",
    hosts: ["tile"],
    minWidthPx: 0,
    render: ({ target }) => createElement(SettingsTileSlot, { owner: target.threadRef }),
  },
  usage: {
    id: "usage",
    title: VIEW_TITLES.usage,
    icon: VIEW_ICONS.usage,
    about: "Agent usage, costs, and provider limits.",
    scope: "global",
    hosts: ["panel", "tile"],
    minWidthPx: 0,
    render: () => lazyView(createElement(UsageTool)),
  },
  notes: {
    id: "notes",
    title: VIEW_TITLES.notes,
    icon: VIEW_ICONS.notes,
    about: "One page of your own notes for this computer, kept as a Markdown file on it.",
    scope: "global",
    hosts: ["tile"],
    minWidthPx: 280,
    permission: environmentNotesOfferedAtom,
    render: () =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.notes, flush: true },
        lazyView(createElement(EnvironmentNotes)),
      ),
  },
  "tool-settings": {
    id: "tool-settings",
    title: VIEW_TITLES["tool-settings"],
    icon: VIEW_ICONS["tool-settings"],
    about: "Set tool visibility, order, and appearance.",
    scope: "global",
    hosts: ["panel", "tile"],
    minWidthPx: 0,
    render: () => lazyView(createElement(ToolSettingsView)),
  },
  "shortcut-reference": {
    id: "shortcut-reference",
    title: VIEW_TITLES["shortcut-reference"],
    icon: VIEW_ICONS["shortcut-reference"],
    about: "Search and edit keyboard shortcuts.",
    scope: "global",
    hosts: ["panel", "tile"],
    minWidthPx: 0,
    render: () => lazyView(createElement(ShortcutReference)),
  },
};

export const VIEW_DEFINITIONS: ReadonlyArray<ViewDefinition> = VIEW_IDS.map(
  (id) => DEFINITIONS[id],
);

/** The side area's picker, in its order: the views the panel can host. */
export const PANEL_VIEW_DEFINITIONS: ReadonlyArray<ViewDefinition & { readonly id: ViewId }> =
  VIEW_IDS.map((id) => DEFINITIONS[id]).filter((entry) => viewSupportsHost(entry, "panel"));

/** Whether a tile can host the side panel's view. */
export function canPromoteToTile(definition: ViewDefinition): boolean {
  return viewSupportsHost(definition, "tile");
}

export function viewDefinition<Id extends RegisteredViewId>(id: Id) {
  return DEFINITIONS[id];
}

const unavailableViewsAtom = makeUnavailableViewsAtom(VIEW_DEFINITIONS);

/**
 * The views this connection may not use on the environment a global view beside `threadRef` reads.
 * Pass the thread on screen, not a side-panel lock: global views ignore a lock.
 */
export function useUnavailableViews(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<RegisteredViewId> {
  return useAtomValue(unavailableViewsAtom(useGlobalViewEnvironmentId(threadRef)));
}
