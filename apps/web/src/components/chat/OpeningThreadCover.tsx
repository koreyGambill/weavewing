import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import { threadKey } from "@weave/client-runtime/state/entities";
import type { ScopedThreadRef } from "@weave/contracts";

import { useProjectPresentation } from "~/hooks/useSidebarProjectGroups";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useProject, useThreadShell } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { EnvironmentAccentMarker } from "../EnvironmentAccent";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadGlyph } from "../ThreadGlyph";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { ChatHeaderBar } from "./ChatHeaderBar";
import { tileGutter, useComfyTileSpacing } from "./tileSpacing";

/**
 * Names the thread being opened over an empty tile, hiding the conversation it replaces. The name
 * sits where `ChatHeader` will put it and nothing here takes focus or clicks.
 */
export function OpeningThreadCover({ threadRef }: { threadRef: ScopedThreadRef }) {
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  const shell = useThreadShell(threadRef);
  const thread = hidden ? null : shell;
  const projectRef =
    thread === null ? null : scopeProjectRef(thread.environmentId, thread.projectId);
  const project = useProject(projectRef);
  const presentation = useProjectPresentation(projectRef);
  const [comfyTileSpacing] = useComfyTileSpacing();
  return (
    <div
      className="absolute inset-0 z-20 flex flex-col bg-background"
      data-opening-thread={threadRef.threadId}
    >
      <span role="status" className="sr-only">
        Opening {thread?.title ?? "thread"}
      </span>
      <ChatHeaderBar tiled covering reserveTitleBarControlInset>
        {thread === null ? null : (
          <div className="@container/thread-header thread-header-controls-clearance thread-header-controls-clearance-wide flex min-w-0 flex-1 items-center gap-1 min-[380px]:gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center sm:size-7">
              <ThreadGlyph
                threadId={thread.id}
                seed={thread.glyphSeed}
                className="size-6"
                decorative
              />
            </span>
            <EnvironmentAccentMarker environmentId={thread.environmentId} />
            <WorkspaceBreadcrumb
              ariaLabel="Thread breadcrumb"
              className="overflow-clip [overflow-clip-margin:2px] @max-[21rem]/thread-header:flex-1"
            >
              {project ? (
                <>
                  <WorkspaceBreadcrumbItem className="shrink gap-1.5 @max-[36rem]/thread-header:shrink-0">
                    <ProjectFavicon project={presentation?.icon ?? project} className="size-3.5" />
                    <MiddleTruncate
                      className="@max-[36rem]/thread-header:hidden"
                      value={presentation?.label ?? project.title}
                      showTitle={false}
                      variant="cap-aligned"
                    />
                  </WorkspaceBreadcrumbItem>
                  <WorkspaceBreadcrumbSeparator className="@max-[12rem]/thread-header:hidden">
                    <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
                  </WorkspaceBreadcrumbSeparator>
                </>
              ) : null}
              <WorkspaceBreadcrumbItem current className="min-w-[min(66%,20rem)] flex-1">
                <h2 className="min-w-0" dir={textDirection(thread.title)}>
                  <WorkspaceBreadcrumbText>{thread.title}</WorkspaceBreadcrumbText>
                </h2>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          </div>
        )}
      </ChatHeaderBar>
      <div className={cn("min-h-0 flex-1", comfyTileSpacing && "py-0.75 wco:pt-0")}>
        <div className="workspace-tile-canvas relative h-full">
          <div
            className="workspace-tile-frame absolute bg-background"
            style={{ inset: tileGutter(comfyTileSpacing) / 2 }}
          />
        </div>
      </div>
    </div>
  );
}
