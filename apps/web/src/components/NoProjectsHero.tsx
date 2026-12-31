import { workspaceAreaProps } from "../lib/workspaceFocus";

import { isElectron } from "../env";
import { useStartNewThread } from "../hooks/useStartNewThread";
import { StartNewThread } from "./StartNewThread";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const contentArea = workspaceAreaProps("home", 1, "Home");
  const { readiness, folder, start } = useStartNewThread();

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <EmptyTitle>What should we work on?</EmptyTitle>
              {readiness === "ready" && folder !== null ? (
                <EmptyDescription>New threads work in {folder}.</EmptyDescription>
              ) : null}
              <div className="mt-6">
                <StartNewThread readiness={readiness} onStart={start} offersFolder />
              </div>
            </EmptyHeader>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
