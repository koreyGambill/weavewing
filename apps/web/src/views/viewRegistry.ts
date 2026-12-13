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
import { bitwingTickets } from "../state/bitwing";
import { throughputSummary } from "../state/throughput";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";
import { makeUnavailableViewsAtom } from "./viewPermissions";
import { ThroughputView } from "./throughput/ThroughputView";
import { WorkView } from "./WorkView";
import { WorkmapView } from "./workmap/WorkmapView";
import type { WorkTab } from "../components/ToolSidebar.logic";
import { AutomationsTool } from "../components/automations/AutomationsTool";
import { WaitingTool } from "../components/questions/WaitingTool";
import { useToolSidebarStore } from "../toolSidebarStore";
import { CalendarTool } from "../components/CalendarTool";
import { GlobalViewBody } from "./GlobalViewBody";
import { VIEW_ICONS } from "./viewIcons";
import { SettingsTileSlot } from "../components/settings/settingsTile";
import { ThreadViewBody } from "./ThreadViewBody";
import { ThreadRecordCount } from "../components/threadRecord/ThreadRecordCount";
import { ArtifactsCount, ChecklistCount, LinksCount, WaitingCount } from "./threadViewCounts";
import type { ViewCountProps } from "./ViewCount";
import { viewSupportsHost } from "./viewPage.logic";

export type { ViewId, ViewLayout };
export type RegisteredViewId = ViewId;
export type ViewScope = "thread" | "global";
export type ViewHost = "panel" | "tile" | "page";
/** Where a global view opens full size: the shared view page or a route of its own. */
export type ViewPage = "/view/$viewId";

const InitiativeTool = lazy(async () => ({
  default: (await import("../components/initiative/InitiativePage")).InitiativeTool,
}));

const BitwingTool = lazy(async () => ({
  default: (await import("../components/bitwing/BitwingTool")).BitwingTool,
}));

const UsageTool = lazy(async () => ({
  default: (await import("../components/usage/UsagePage")).UsageTool,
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

/** Elements the host provides around a view: its heading's button row and a Details element. */
export interface ViewSlots {
  readonly actions: HTMLDivElement | null;
  /** Receives the element the conversation's details card moves into, for the host to claim. */
  readonly setDetails: (element: HTMLDivElement | null) => void;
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
   * Whether a connection may use the view on an environment. Hosts, the picker and the command
   * palette leave out a view this denies, so a client without the grant never offers it.
   */
  readonly permission?: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
  /** The route that shows a global view full size; hosts narrower than `minWidthPx` link to it. */
  readonly page?: ViewPage;
  /**
   * Hosts that render this view's body; omitted means panel and tile, plus the shared page when
   * `page` is "/view/$viewId".
   */
  readonly hosts?: ReadonlyArray<ViewHost>;
  readonly render: (props: {
    readonly target: ViewTarget;
    readonly layout: ViewLayout;
    readonly host: ViewHost;
    readonly width: number;
    readonly slots: ViewSlots;
    readonly workTab?: WorkTab;
    readonly onWorkTabChange?: (tab: WorkTab) => void;
    /** Returns from a page to where it was opened, with the view in the side panel. */
    readonly onOpenInSidePanel?: () => void;
  }) => ReactNode;
}

function threadView<Id extends ThreadViewId>(
  id: Id,
  about: string,
  PickerCount?: ViewDefinition["PickerCount"],
): ViewDefinition & { readonly id: Id } {
  const title = VIEW_TITLES[id];
  return {
    id,
    title,
    icon: VIEW_ICONS[id],
    about,
    ...(PickerCount ? { PickerCount } : {}),
    scope: "thread",
    minWidthPx: 280,
    render: ({ target, slots, host }) =>
      createElement(ThreadViewBody, {
        view: id,
        title,
        target,
        slots,
        host: host === "tile" ? "tile" : "panel",
      }),
  };
}

const DEFINITIONS: { readonly [Id in RegisteredViewId]: ViewDefinition & { readonly id: Id } } = {
  initiative: {
    id: "initiative",
    title: VIEW_TITLES.initiative,
    icon: VIEW_ICONS.initiative,
    about: "The initiative’s objective, threads, goals, and open questions.",
    scope: "thread",
    hosts: ["panel"],
    minWidthPx: 280,
    render: ({ target }) => lazyView(createElement(InitiativeTool, { thread: target.threadRef })),
  },
  checklist: threadView(
    "checklist",
    "The agent's checklist for this thread and your follow-up flags. Agents update it with list_update; you can add and check items here.",
    ChecklistCount,
  ),
  "thread-record": threadView(
    "thread-record",
    "Standing instructions and decisions for this thread. Review agent drafts and preview what the agent will receive.",
    ThreadRecordCount,
  ),
  decisions: threadView(
    "decisions",
    "Decisions you confirmed that apply to this thread, grouped by how far they reach, with Withdraw and Undo; their history, including decisions received from other threads; and what a new thread started now in this project receives.",
  ),
  artifacts: threadView(
    "artifacts",
    "Documents and pages agents publish for this thread, with any questions they ask you. Agents write them with artifact_write; you answer here.",
    ArtifactsCount,
  ),
  links: threadView(
    "links",
    "What this thread points to: its ticket and pull requests, web links and files from the conversation, then the threads it delegated to, forked, messaged or heard from.",
    LinksCount,
  ),
  details: threadView(
    "details",
    "What the thread is and runs on: workspace, branch, scripts and automations, the Xwing environments it uses, and what the agent loaded and spent.",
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
    render: () => createElement(ChannelsView),
  },
  questions: {
    id: "questions",
    title: VIEW_TITLES.questions,
    icon: VIEW_ICONS.questions,
    about:
      "What waits on you in every thread and project: questions to decide, tracked answers to read and tasks only you can do. Open a row to answer it there; an answer goes into its thread's composer. Agents ask with question_ask; you answer here.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: WaitingCount,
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
      "Rules that act on their own: each runs an agent when its trigger fires, on a schedule, a webhook or an event such as a turn ending. See when each fires next and how its last run went, pause or edit it, run it now, and open its runs.",
    scope: "global",
    minWidthPx: 280,
    page: "/view/$viewId",
    render: ({ target }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.automations, flush: true },
        createElement(AutomationsTool, { threadRef: target.threadRef }),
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
    page: "/view/$viewId",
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
    page: "/view/$viewId",
    permission: (environmentId) => throughputSummary.permissionAtom(environmentId),
    render: ({ target, layout, width }) => createElement(ThroughputView, { target, layout, width }),
  },
  "work-map": {
    id: "work-map",
    title: VIEW_TITLES["work-map"],
    icon: VIEW_ICONS["work-map"],
    about:
      "Track work in flight across environments, see when this thread and its delegates ran, and check pull request reviews and checks.",
    scope: "global",
    compactBelowPx: 520,
    minWidthPx: 280,
    page: "/view/$viewId",
    render: (props) => createElement(WorkView, props),
  },
  "thread-map": {
    id: "thread-map",
    title: VIEW_TITLES["thread-map"],
    icon: VIEW_ICONS["thread-map"],
    about:
      "Each initiative as a lane of its threads, with their subagents, goals, open questions and what each waits on, drawn as a canvas or a list from the threads and initiatives this client already holds. Settled threads stay hidden until you show them.",
    scope: "global",
    minWidthPx: 280,
    page: "/view/$viewId",
    render: ({ host }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES["thread-map"], flush: true },
        createElement(WorkmapView, { host }),
      ),
  },
  bitwing: {
    id: "bitwing",
    title: VIEW_TITLES.bitwing,
    icon: VIEW_ICONS.bitwing,
    about:
      "Bitwing tickets and groups on this environment's computer: the tickets this thread links in its checklist or mentions, the group tree, search across every ticket, and each ticket's description and comments. Read-only here; change tickets with the bitwing CLI.",
    scope: "global",
    minWidthPx: 280,
    page: "/view/$viewId",
    permission: (environmentId) => bitwingTickets.permissionAtom(environmentId),
    render: ({ target, width }) =>
      lazyView(
        createElement(
          GlobalViewBody,
          { title: VIEW_TITLES.bitwing, flush: true },
          createElement(BitwingTool, { threadRef: target.threadRef, width }),
        ),
      ),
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
