import { useNavigate, useRouter } from "@tanstack/react-router";
import { Maximize2, PanelRightOpen } from "lucide-react";
import { useEffect, useState } from "react";

import { readPullRequestListPreferences } from "../components/pullRequest/pullRequestListPreferences";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { WorkspaceTitlebarControls } from "../components/WorkspaceTitlebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { observeResize } from "../lib/observeResize";
import { DEFAULT_WORK_TAB, VIEW_IDS, type WorkTab } from "../components/ToolSidebar.logic";
import {
  cancelSideAreaHandoff,
  requestSideAreaHandoff,
  useToolSidebarStore,
} from "../toolSidebarStore";
import { resolveHostedViewLayout, resolveViewPage } from "./viewPage.logic";
import { navigateToWorkTab } from "./WorkView";
import {
  VIEW_DEFINITIONS,
  type RegisteredViewId,
  type ViewDefinition,
  type ViewId,
  type ViewHost,
  type ViewLayout,
  type ViewSlots,
  type ViewTarget,
} from "./viewRegistry";

function isSideAreaViewId(id: RegisteredViewId): id is ViewId {
  return VIEW_IDS.some((entry) => entry === id);
}

const GLOBAL_TARGET: ViewTarget = { threadRef: null, draft: null };

function navigateToViewPage(
  navigate: ReturnType<typeof useNavigate>,
  definition: ViewDefinition,
  replace = false,
  tab?: WorkTab,
) {
  // Full-page Pull requests has one home, whichever way it is opened.
  if (definition.id === "work-map" && tab === "work-map:pull-requests") {
    return navigate({ to: "/pull-requests", search: readPullRequestListPreferences(), replace });
  }
  switch (definition.page) {
    case "/view/$viewId":
      return navigate({
        to: "/view/$viewId",
        params: { viewId: definition.id },
        ...(tab ? { search: { tab } } : {}),
        replace,
      });
    case undefined:
      return Promise.resolve();
  }
}

/** Opens a global view's page; a view without one stays where it is. */
export function useOpenViewPage() {
  const navigate = useNavigate();
  return (definition: ViewDefinition) =>
    navigateToViewPage(
      navigate,
      definition,
      false,
      definition.id === "work-map" ? useToolSidebarStore.getState().workTab : undefined,
    );
}

/**
 * A view inside a host of a given width. Narrower than the view's `minWidthPx`, the view renders
 * compact, with Open full size when it has a page.
 */
export function HostedView({
  definition,
  target,
  layout,
  host,
  width,
  slots,
  onOpenFullSize,
}: {
  definition: ViewDefinition;
  target: ViewTarget;
  layout: ViewLayout;
  host: ViewHost;
  width: number;
  slots: ViewSlots;
  /** Runs before the page opens, for a host that should close behind it. */
  onOpenFullSize?: () => void;
}) {
  const openViewPage = useOpenViewPage();
  const hosted = resolveHostedViewLayout(definition, { layout, width });
  return (
    <>
      {hosted.openFullSize ? (
        <div className="flex shrink-0 items-center gap-2 border-b py-1.5 ps-3 pe-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{definition.title} needs a wider space.</span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              onOpenFullSize?.();
              void openViewPage(definition);
            }}
          >
            <Maximize2 />
            Open full size
          </Button>
        </div>
      ) : null}
      {definition.render({ target, layout: hosted.layout, host, width, slots })}
    </>
  );
}

/**
 * Goes back one history entry, or else replaces this one with a new draft at the default place
 * (the start page when there is none), so Back never returns to the page just left. Returns the
 * history index it goes to and the navigation.
 */
function useGoBack() {
  const router = useRouter();
  const navigate = useNavigate();
  const scratch = useScratchProject();
  return () => {
    const index = router.state.location.state.__TSR_index;
    if (router.history.canGoBack()) return { toIndex: index - 1, go: () => router.history.back() };
    return {
      toIndex: index,
      go: () => {
        if (scratch.defaultPlace().kind === "none") void navigate({ to: "/", replace: true });
        else void scratch.startDefaultPlace({ replace: true });
      },
    };
  };
}

/** The full page for a global view, or a way back when the id names no such view. */
export function ViewPageHost({
  viewId,
  workTab,
}: {
  viewId: string;
  workTab?: WorkTab | undefined;
}) {
  const resolution = resolveViewPage(viewId, VIEW_DEFINITIONS);
  const [focusHeading] = useState(() => (node: HTMLHeadingElement | null) => {
    node?.focus({ preventScroll: true });
  });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {resolution.kind === "page" ? (
          <ViewPageBody
            definition={resolution.definition}
            focusHeading={focusHeading}
            workTab={workTab}
          />
        ) : (
          <ViewPageNotFound
            title={resolution.kind === "thread-view" ? resolution.definition.title : null}
            focusHeading={focusHeading}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function ViewPageHeading({
  title,
  focusHeading,
}: {
  title: string;
  focusHeading: (node: HTMLHeadingElement | null) => void;
}) {
  return (
    <WorkspaceBreadcrumb ariaLabel={`${title} page`}>
      <WorkspaceBreadcrumbItem current>
        <h1 ref={focusHeading} tabIndex={-1} className="truncate outline-none">
          {title}
        </h1>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}

function ViewPageBody({
  definition,
  focusHeading,
  workTab,
}: {
  definition: ViewDefinition;
  workTab?: WorkTab | undefined;
  focusHeading: (node: HTMLHeadingElement | null) => void;
}) {
  const goBack = useGoBack();
  const router = useRouter();
  const navigate = useNavigate();
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [measure] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    setWidth(node.clientWidth);
    return observeResize(node, () => setWidth(node.clientWidth));
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Leaving the page for anywhere but the handoff's entry ends a pending handoff.
  useEffect(
    () => () => {
      const { pathname, state } = router.state.location;
      cancelSideAreaHandoff({ pathname, key: state.__TSR_key, index: state.__TSR_index });
    },
    [router],
  );

  const shownTab = definition.id === "work-map" ? (workTab ?? DEFAULT_WORK_TAB) : undefined;
  const openInSidePanel = () => {
    if (!isSideAreaViewId(definition.id)) return;
    const { pathname, state } = router.state.location;
    const back = goBack();
    requestSideAreaHandoff(
      definition.id,
      { pathname, key: state.__TSR_key, index: state.__TSR_index },
      back.toIndex,
      shownTab,
    );
    // A navigation that resolves without leaving the page drops the handoff.
    const stop = router.subscribe("onResolved", () => {
      stop();
      if (router.state.location.state.__TSR_key === state.__TSR_key) cancelSideAreaHandoff();
    });
    back.go();
  };
  const { layout } = resolveHostedViewLayout(definition, { layout: "full", width });

  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <ViewPageHeading title={definition.title} focusHeading={focusHeading} />
        <div className="min-w-0 flex-1" />
        <div ref={setActions} className="flex min-w-0 items-center" />
      </WorkspacePageHeader>
      <WorkspaceTitlebarControls>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Open in side panel"
                onClick={openInSidePanel}
              />
            }
          >
            <PanelRightOpen />
          </TooltipTrigger>
          <TooltipPopup side="bottom">Open {definition.title} in the side panel</TooltipPopup>
        </Tooltip>
      </WorkspaceTitlebarControls>
      <div ref={measure} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {width > 0
          ? definition.render({
              target: GLOBAL_TARGET,
              ...(shownTab
                ? {
                    workTab: shownTab,
                    onWorkTabChange: (tab: WorkTab) => {
                      // Pull requests is its own page, which would otherwise focus its list.
                      const go = async () => navigateToViewPage(navigate, definition, true, tab);
                      if (tab === "work-map:pull-requests")
                        navigateToWorkTab(tab, "/pull-requests", go);
                      else void go();
                    },
                  }
                : {}),
              layout,
              host: "page",
              width,
              slots: { actions, setDetails: () => {} },
              ...(isSideAreaViewId(definition.id) ? { onOpenInSidePanel: openInSidePanel } : {}),
            })
          : null}
      </div>
    </>
  );
}

function ViewPageNotFound({
  title,
  focusHeading,
}: {
  /** The thread view the id names, if any. */
  title: string | null;
  focusHeading: (node: HTMLHeadingElement | null) => void;
}) {
  const goBack = useGoBack();
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <ViewPageHeading title="View not found" focusHeading={focusHeading} />
      </WorkspacePageHeader>
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>{title ? `${title} has no page` : "There is no view here"}</EmptyTitle>
          <EmptyDescription>
            {title
              ? `${title} shows one thread, so it opens in the side panel beside that thread.`
              : "This link names a view that does not exist or has no page."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" variant="outline" onClick={() => goBack().go()}>
            Return to previous page
          </Button>
        </EmptyContent>
      </Empty>
    </>
  );
}
