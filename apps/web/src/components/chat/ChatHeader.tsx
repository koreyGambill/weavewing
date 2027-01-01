import { ThreadInitiativeChip } from "./ThreadInitiativeChip";
import { ThreadHandoffLink } from "./ThreadHandoffDialog";
import { Button } from "../ui/button";
import { EnvironmentAccentMarker } from "../EnvironmentAccent";
import { ThreadGlyph } from "../ThreadGlyph";
import { nextThreadGlyphSeed, resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";
import { useServerConfigs, useThreadShell } from "../../state/entities";
import { scratchProjectLabel } from "@weave/client-runtime/operations/projects";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OrchestrationV2DelegateRole,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { scopeProjectRef, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentProject } from "@weave/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { ChevronDownIcon } from "lucide-react";
import {
  memo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { useThreadActivity } from "../../state/threadStandings";
import { Badge } from "../ui/badge";
import { DelegateRoleChip } from "./DelegateRoleChip";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import { useProjectPresentation } from "~/hooks/useSidebarProjectGroups";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { ThreadLabelsDialog } from "../sidebar/ThreadLabelsDialog";
import { readLocalApi } from "~/localApi";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useDockedToolClearanceRef } from "../dockedToolClearance";
import {
  ThreadRelationshipAction,
  ThreadRelationshipChip,
  type ThreadHeaderRelationship,
} from "./ThreadHeaderRelationship";

interface ChatHeaderProps {
  compact?: boolean;
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadLinkOrigin?: string | null | undefined;
  activeThreadDelegateRole?: OrchestrationV2DelegateRole | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  relationship: ThreadHeaderRelationship | null;
  rightPanelOpen: boolean;
  onNewThreadInProject: () => void;
  onOpenProjectSettings?: (() => void) | undefined;
  onOpenSideChat?: (() => void) | undefined;
  onOpenChanges?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

export const ChatHeader = memo(function ChatHeader({
  compact = false,
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadLinkOrigin,
  activeThreadDelegateRole,
  isServerThread,
  activeProject,
  relationship,
  rightPanelOpen,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
  onOpenChanges,
  onOpenSideChat,
}: ChatHeaderProps) {
  const activeProjectServerConfig = useServerConfigs().get(activeThreadEnvironmentId);
  const activeProjectPresentation = useProjectPresentation(
    activeProject ? scopeProjectRef(activeProject.environmentId, activeProject.id) : null,
  );
  const activeProjectName =
    activeProjectPresentation?.label ??
    (activeProject?.isScratch
      ? scratchProjectLabel(activeProject, activeProjectServerConfig)
      : activeProject?.title);
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const activeThread = useThreadShell(activeThreadRef);
  const glyphSeed = activeThread?.glyphSeed;
  const glyphWorking = useThreadActivity(activeThread) === "working";
  const glyph = resolveThreadGlyph(activeThreadId, glyphSeed);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const dockedToolClearanceRef = useDockedToolClearanceRef();
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const renameCommittedRef = useRef(false);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Failed to rename thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      }
    });
  };
  const [editingLabels, setEditingLabels] = useState(false);
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onEditLabels: () => setEditingLabels(true),
    onFind: onFindInThread,
    onOpenChanges,
    onOpenSideChat,
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  // The first click of a double-click has opened the menu.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show([{ id: "project-settings", label: "Project settings", icon: "settings" }], {
          x: event.clientX,
          y: event.clientY,
        })
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY });
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      setRenaming(null);
    }
  };
  return (
    <>
      <div
        className={cn(
          "@container/thread-header docked-tool-clearance flex min-w-0 flex-1 items-center gap-1 min-[380px]:gap-2",
          !compact && "thread-header-controls-clearance",
          !compact && !rightPanelOpen && "thread-header-controls-clearance-wide",
        )}
        ref={dockedToolClearanceRef}
        data-docked-tool-clearance
        onContextMenu={handleHeaderContextMenu}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`Reroll ${glyph.colorName.toLowerCase()} ${glyph.name} glyph`}
                disabled={!isServerThread || !canOperateThread}
                onClick={async () => {
                  const result = await updateThreadMetadata({
                    environmentId: activeThreadEnvironmentId,
                    input: {
                      threadId: activeThreadId,
                      glyphSeed: nextThreadGlyphSeed(activeThreadId, glyphSeed),
                    },
                  });
                  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                    toastManager.add({ type: "error", title: "Could not reroll glyph" });
                  }
                }}
              />
            }
          >
            <ThreadGlyph
              threadId={activeThreadId}
              seed={glyphSeed}
              working={glyphWorking}
              tight
              className="size-6"
            />
          </TooltipTrigger>
          <TooltipPopup>
            {glyph.colorName} {glyph.name} · Reroll glyph
          </TooltipPopup>
        </Tooltip>
        <EnvironmentAccentMarker environmentId={activeThreadEnvironmentId} />
        <WorkspaceBreadcrumb
          ariaLabel="Thread breadcrumb"
          className={cn(
            "overflow-clip [overflow-clip-margin:2px] @max-[21rem]/thread-header:flex-1",
            renamingTitle !== null && "flex-1",
          )}
        >
          {/* The folder all new threads share needs no badge and no name. */}
          {activeProject && !activeProject.isScratch ? (
            <>
              <WorkspaceBreadcrumbItem className="shrink @max-[36rem]/thread-header:shrink-0">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={`New thread in ${activeProjectName}`}
                        onClick={onNewThreadInProject}
                        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      />
                    }
                  >
                    <ProjectFavicon
                      project={activeProjectPresentation?.icon ?? activeProject}
                      className="size-3.5"
                    />
                    <MiddleTruncate
                      className="@max-[36rem]/thread-header:hidden"
                      value={activeProjectName ?? ""}
                      showTitle={false}
                      variant="cap-aligned"
                    />
                  </TooltipTrigger>
                  <TooltipPopup side="top">New thread in {activeProjectName}</TooltipPopup>
                </Tooltip>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator className="@max-[12rem]/thread-header:hidden">
                <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
              </WorkspaceBreadcrumbSeparator>
            </>
          ) : null}
          <WorkspaceBreadcrumbItem current className="min-w-[min(66%,20rem)] flex-1">
            {renamingTitle !== null ? (
              <input
                autoFocus
                dir="auto"
                aria-label="Thread title"
                className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
                defaultValue={renamingTitle}
                onBlur={(event) => {
                  if (renameCommittedRef.current) return;
                  if (
                    event.relatedTarget instanceof HTMLElement &&
                    event.relatedTarget.closest("button")
                  ) {
                    setRenaming(null);
                    return;
                  }
                  commitRename(event.currentTarget.value);
                }}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={handleRenameKeyDown}
              />
            ) : isServerThread ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Thread actions for ${activeThreadTitle}`}
                      aria-haspopup="menu"
                      onClick={openMenuFromTitle}
                      onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                      className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                >
                  <h2 className="min-w-0" dir={textDirection(activeThreadTitle)}>
                    <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                  </h2>
                  <ChevronDownIcon
                    aria-hidden
                    data-thread-title-chevron
                    className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100 @max-[12rem]/thread-header:hidden"
                  />
                </TooltipTrigger>
                <TooltipPopup side="top">{activeThreadTitle}</TooltipPopup>
              </Tooltip>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <h2
                      aria-label={activeThreadTitle}
                      className="min-w-0 flex-1"
                      dir={textDirection(activeThreadTitle)}
                    />
                  }
                >
                  <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
                </TooltipTrigger>
                <TooltipPopup side="top">{activeThreadTitle}</TooltipPopup>
              </Tooltip>
            )}
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        {isServerThread ? <ThreadInitiativeChip thread={activeThreadRef} /> : null}
        {relationship ? <ThreadRelationshipChip relationship={relationship} /> : null}
        <div className="ml-auto flex shrink-0 items-center gap-2 empty:hidden">
          {relationship ? <ThreadRelationshipAction relationship={relationship} /> : null}
          {renamingTitle === null && activeThreadDelegateRole ? (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex min-w-0" tabIndex={0} />}>
                <DelegateRoleChip role={activeThreadDelegateRole} />
              </TooltipTrigger>
              <TooltipPopup side="top">
                Delegated as the {activeThreadDelegateRole} sub-agent.
              </TooltipPopup>
            </Tooltip>
          ) : null}
          {activeThread?.continuedOn ? (
            <ThreadHandoffLink thread={activeThread.continuedOn} direction="on" />
          ) : activeThread?.continuedFrom ? (
            <ThreadHandoffLink thread={activeThread.continuedFrom} direction="from" />
          ) : null}
          {renamingTitle === null && activeThreadLinkOrigin ? (
            <Tooltip>
              <TooltipTrigger render={<Badge variant="info" size="sm" />}>
                <span className="max-w-32 truncate @max-[24rem]/thread-header:max-w-14">
                  From {activeThreadLinkOrigin}
                </span>
              </TooltipTrigger>
              <TooltipPopup side="top">
                Started by an agent on {activeThreadLinkOrigin} through a linked environment.
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>
      {/* Beside the header, whose right-click menu would open from inside the dialog too. */}
      {editingLabels && isServerThread ? (
        <ThreadLabelsDialog
          threadRefs={[activeThreadRef]}
          onClose={() => setEditingLabels(false)}
        />
      ) : null}
    </>
  );
});
