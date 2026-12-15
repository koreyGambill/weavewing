import { useEffect, useRef, type ReactNode, type RefObject } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { workspaceAreaProps } from "../../lib/workspaceFocus";

/** The pull request list as Work's tab shows it in the side panel or a tile: one toolbar row. */
export function PullRequestsColumn({
  refreshing,
  onRefresh,
  searchInput,
  sortMenu,
  filtersMenu,
  maximizedAway,
  listBody,
  scrollRef,
}: {
  refreshing: boolean;
  onRefresh: () => void;
  searchInput: ReactNode;
  sortMenu: ReactNode;
  filtersMenu: ReactNode;
  maximizedAway: boolean;
  listBody: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const contentArea = workspaceAreaProps("pull-requests", 1, "Pull requests");
  const searchRef = useRef<HTMLDivElement | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- window keydown listener focuses the list's search input on Cmd/Ctrl+F inside the list
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.target instanceof Node && scrollRef.current?.contains(event.target))) return;
      if (event.key.toLowerCase() !== "f" || !(event.metaKey || event.ctrlKey)) return;
      if (event.altKey || event.shiftKey) return;
      event.preventDefault();
      const input = searchRef.current?.querySelector("input");
      input?.focus();
      input?.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [scrollRef]);

  return (
    <div
      {...contentArea}
      inert={maximizedAway}
      className={cn(
        "@container/pr-list flex min-h-0 min-w-0 flex-col overflow-x-hidden",
        maximizedAway ? "w-0 flex-none" : "flex-1",
      )}
    >
      <div
        ref={scrollRef}
        // A narrow host lines the list up with its tabs, so only the scrollbar's edge keeps a gutter.
        className="topbar-scroll-fade min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <WorkspacePageContainer width="expanded" className="min-h-full gap-3 px-2.5 pt-2 sm:px-2.5">
          {/* The search shrinks and the menus show icons so the toolbar keeps one row. */}
          <div ref={searchRef} className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">{searchInput}</div>
            {sortMenu}
            {filtersMenu}
            <PullRequestRefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          </div>
          {listBody}
        </WorkspacePageContainer>
      </div>
    </div>
  );
}

function PullRequestRefreshControl({
  refreshing,
  onRefresh,
}: {
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <Button
      size="icon"
      variant="outline"
      aria-label="Refresh pull requests"
      onClick={onRefresh}
      disabled={refreshing}
    >
      <RefreshIcon size="md" refreshing={refreshing} />
    </Button>
  );
}
