import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import type { DraftId } from "../composerDraftStore";
import type { LucideIcon } from "lucide-react";
import { createElement, lazy, Suspense, type ComponentType, type ReactNode } from "react";

import {
  WaitingOnYouView,
  AlertsCount,
  AlertsView,
  WaitingOnYouCount,
} from "../components/waiting/threadList/WaitingOnYouRow";
import { CalendarTool } from "../components/CalendarTool";
import { environmentSummaries } from "../state/presentation";
import {
  VIEW_IDS,
  VIEW_TITLES,
  type ThreadViewId,
  type ViewId,
  type ViewLayout,
} from "../components/ToolSidebar.logic";
import { InboxGlobalView, InboxUnreadCount } from "./InboxGlobalView";
import { StatusAlertCount, StatusView } from "./StatusView";
import { throughputSummary } from "../state/throughput";
import { workMapSnapshot } from "../state/workMap";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";
import { makeUnavailableViewsAtom } from "./viewPermissions";
import { ThroughputView } from "./throughput/ThroughputView";
import { WorkMapView } from "./WorkMapView";
import { AutomationsView } from "../components/automations/AutomationsView";
import { EvidenceView } from "../components/evidence/EvidenceView";
import { GlobalViewBody } from "./GlobalViewBody";
import { VIEW_ICONS } from "./viewIcons";
import { useToolSidebarStore } from "../toolSidebarStore";
import { SettingsTileSlot } from "../components/settings/settingsTile";
import { ThreadViewBody } from "./ThreadViewBody";
import { ArtifactsCount, ChecklistCount, LinksCount, QuestionsCount } from "./threadViewCounts";
import type { ViewCountProps } from "./ViewCount";
import { viewSupportsHost } from "./viewPage.logic";

export type { ViewId, ViewLayout };
export type RegisteredViewId = ViewId;
export type ViewScope = "thread" | "global";
export type ViewHost = "panel" | "tile" | "page";
/** Where a global view opens full size: the shared view page or a route of its own. */
export type ViewPage = "/view/$viewId" | "/pull-requests";

const UsageTool = lazy(async () => ({
  default: (await import("../components/usage/UsagePage")).UsageTool,
}));
const ToolSettingsView = lazy(async () => ({
  default: (await import("../components/ToolSidebar")).ToolSettingsView,
}));
const QuickHelp = lazy(() => import("../components/sidebar/QuickHelp"));
const ShortcutReference = lazy(async () => ({
  default: (await import("../components/sidebar/ShortcutReferenceDialog")).ShortcutReference,
}));
const PullRequestsTool = lazy(async () => ({
  default: (await import("../components/pullRequest/PullRequestsPage")).PullRequestsTool,
}));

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
   * `page` is "/view/$viewId". `"page"` is that shared host: a view whose dedicated route
   * renders it lists `[]` (page-only), never `["page"]`.
   */
  readonly hosts?: ReadonlyArray<ViewHost>;
  readonly render: (props: {
    readonly target: ViewTarget;
    readonly layout: ViewLayout;
    readonly host: ViewHost;
    readonly width: number;
    readonly slots: ViewSlots;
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
  checklist: threadView(
    "checklist",
    "The agent's checklist for this thread and your follow-up flags. Agents update it with list_update; you can add and check items here.",
    ChecklistCount,
  ),
  questions: threadView(
    "questions",
    "Every question the agent asked in this thread: read each one in full, choose an answer or add a note, and queue your answers. Agents ask them with question_ask; you answer here.",
    QuestionsCount,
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
  activity: threadView(
    "activity",
    "What happened here: when this thread and its delegates ran, on one clock, and the landings agents recorded for it, newest first.",
  ),
  details: threadView(
    "details",
    "What the thread is and runs on: workspace, branch, scripts and automations, the Xwing environments it uses, and what the agent loaded and spent.",
  ),
  alerts: {
    id: "alerts",
    title: VIEW_TITLES.alerts,
    icon: VIEW_ICONS.alerts,
    about: "Unread alerts that belong to no thread.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: AlertsCount,
    render: () => createElement(AlertsView),
  },
  waiting: {
    id: "waiting",
    title: VIEW_TITLES.waiting,
    icon: VIEW_ICONS.waiting,
    about: "Threads with questions, tasks or changes to check.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: WaitingOnYouCount,
    render: () => createElement(WaitingOnYouView),
  },
  inbox: {
    id: "inbox",
    title: VIEW_TITLES.inbox,
    icon: VIEW_ICONS.inbox,
    about:
      "Notifications from automations, status sources and agents across every thread. Snooze, dismiss or open each one here.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: InboxUnreadCount,
    render: ({ slots }) => createElement(InboxGlobalView, { actions: slots.actions }),
  },
  evidence: {
    id: "evidence",
    title: VIEW_TITLES.evidence,
    icon: VIEW_ICONS.evidence,
    about:
      "Proof for each land in every thread: what was asked, its commits, checks, review verdict and captures. Agents record it with evidence_record; you set each change's QA state here.",
    scope: "global",
    minWidthPx: 280,
    render: ({ target }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.evidence },
        createElement(EvidenceView, { threadRef: target.threadRef }),
      ),
  },
  automations: {
    id: "automations",
    title: VIEW_TITLES.automations,
    icon: VIEW_ICONS.automations,
    about:
      "Agents that run on a schedule, a webhook or an event. Switch them on or off for a thread, a project or the whole server, and open a run's thread from its history.",
    scope: "global",
    minWidthPx: 280,
    render: ({ target }) =>
      createElement(
        GlobalViewBody,
        { title: VIEW_TITLES.automations, flush: true },
        createElement(AutomationsView, { threadRef: target.threadRef }),
      ),
  },
  calendar: {
    id: "calendar",
    title: VIEW_TITLES.calendar,
    icon: VIEW_ICONS.calendar,
    about: "Your agenda for a day. Calendar sync is not available yet.",
    scope: "global",
    minWidthPx: 280,
    page: "/view/$viewId",
    render: () => createElement(CalendarTool),
  },
  status: {
    id: "status",
    title: VIEW_TITLES.status,
    icon: VIEW_ICONS.status,
    about:
      "The health of external tools from your status sources. Configure them under Settings → Status sources.",
    scope: "global",
    minWidthPx: 280,
    PickerCount: StatusAlertCount,
    page: "/view/$viewId",
    render: () => createElement(StatusView),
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
      "Every piece of work in flight across connected environments, derived deterministically from Xwing environments, Git state, commands, and active or finished delegates.",
    scope: "global",
    compactBelowPx: 520,
    minWidthPx: 280,
    page: "/view/$viewId",
    permission: (environmentId) => workMapSnapshot.permissionAtom(environmentId),
    render: ({ width }) => createElement(WorkMapView, { width }),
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
    render: () => createElement(Suspense, { fallback: null }, createElement(UsageTool)),
  },
  "quick-help": {
    id: "quick-help",
    title: VIEW_TITLES["quick-help"],
    icon: VIEW_ICONS["quick-help"],
    about: "Tips for using tools, agents, and conversation history.",
    scope: "global",
    hosts: ["panel", "tile"],
    minWidthPx: 0,
    render: () =>
      createElement(
        Suspense,
        { fallback: null },
        createElement(QuickHelp, {
          onShortcuts: () =>
            useToolSidebarStore.getState().dispatch({ type: "show", view: "shortcut-reference" }),
        }),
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
    render: () => createElement(Suspense, { fallback: null }, createElement(ToolSettingsView)),
  },
  "shortcut-reference": {
    id: "shortcut-reference",
    title: VIEW_TITLES["shortcut-reference"],
    icon: VIEW_ICONS["shortcut-reference"],
    about: "Search and edit keyboard shortcuts.",
    scope: "global",
    hosts: ["panel", "tile"],
    minWidthPx: 0,
    render: () => createElement(Suspense, { fallback: null }, createElement(ShortcutReference)),
  },
  "pull-requests": {
    id: "pull-requests",
    title: "Pull requests",
    icon: VIEW_ICONS["pull-requests"],
    about: "Pull requests across your projects, with their checks and reviews, and a detail tile.",
    scope: "global",
    minWidthPx: 280,
    page: "/pull-requests",
    permission: () => environmentSummaries.pullRequestsSupportedAtom,
    render: () => createElement(Suspense, { fallback: null }, createElement(PullRequestsTool)),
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

/** The views this connection may not use on the environment a global view beside `threadRef` reads. */
export function useUnavailableViews(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<RegisteredViewId> {
  return useAtomValue(unavailableViewsAtom(useGlobalViewEnvironmentId(threadRef)));
}
