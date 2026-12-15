import { ThreadListSummary } from "../reviews/ThreadListView";
import {
  useThreadDetailsConversation,
  useThreadDetailsDestinations,
} from "./ThreadDetailsDestination";
import type {
  EditorId,
  EnvironmentId,
  ProjectId,
  ProjectScript,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@weave/contracts";

import { scopeProjectRef } from "@weave/client-runtime/environment";
import { isScratchProject } from "@weave/client-runtime/state/projects";

import type { ComposerThreadTarget, DraftId } from "../../composerDraftStore";
import { useWeaveProjectFileScripts } from "../../hooks/useWeaveProjectFileScripts";
import { type EnvMode, type EnvironmentOption } from "../BranchToolbar.logic";
import { BranchToolbar } from "../BranchToolbar";
import BaseGitActionsControl from "../GitActionsControl";
import ProjectScriptsControl, {
  type NewProjectScriptInput,
  type ProjectScriptActionResult,
} from "../ProjectScriptsControl";
import { memo, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { OpenInPicker } from "./OpenInPicker";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadHistoryControls } from "./ThreadHistoryControls";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";
import { ThreadServersPanel } from "./ThreadServersPanel";
import {
  ThreadDetailsContext,
  ThreadDetailsCost,
  ThreadDetailsUsage,
  type ThreadDetailsUsageInput,
} from "./ThreadDetailsUsage";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";
import { ThreadDetailsItemsMenuItems } from "./ThreadDetailsItemsMenu";
import { resolveThreadDetailsVisibility, THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import { useClientSettings } from "../../hooks/useSettings";
import { useProject, useServerConfigs } from "../../state/entities";
import { ThreadDetailsThreadPrRows } from "./ThreadDetailsPrRows";
import { cn } from "../../lib/utils";
import { SlidersHorizontalIcon } from "lucide-react";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { Menu, MenuPopup } from "../ui/menu";
import { DETAILS_PARTS, type DetailsPart } from "../ToolSidebar.logic";

const GitActionsControl = memo(BaseGitActionsControl);

interface ThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "anchor" | "handle"
> {
  forceNewWorktree?: boolean;
  environmentId: EnvironmentId;
  threadId: ThreadId;
  projectId: ProjectId;
  worktreePath: string | null;
  isServerThread: boolean;
  draftId?: DraftId;
  composerDraftTarget: ComposerThreadTarget;
  activeProjectName: string | undefined;
  activeProjectScripts: ReadonlyArray<ProjectScript> | undefined;
  preferredScriptId: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  showOpenInPicker: boolean;
  openInShortcutEnabled: boolean;
  gitCwd: string | null;
  workspaceMutationId: string | null;
  isGitRepo: boolean;
  envLocked: boolean;
  availableEnvironments: readonly EnvironmentOption[];
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onEnvModeChange: (mode: EnvMode) => void;
  envMode: EnvMode;
  activeThreadBranchOverride?: string | null;
  onActiveThreadBranchOverrideChange?: (branch: string | null) => void;
  startFromOrigin: boolean;
  onStartFromOriginChange: (startFromOrigin: boolean) => void;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest: () => void;
  onOpenChanges?: () => void;
  onRunProjectScript: (script: ProjectScript) => void;
  onAddProjectScript: (input: NewProjectScriptInput) => Promise<ProjectScriptActionResult>;
  onUpdateProjectScript: (
    scriptId: string,
    input: NewProjectScriptInput,
  ) => Promise<ProjectScriptActionResult>;
  onDeleteProjectScript: (scriptId: string) => Promise<ProjectScriptActionResult>;
  usage: ThreadDetailsUsageInput;
  /** Shows only the parts a view holds, with no card in the conversation for the rest. */
  cardless?: boolean;
}

export function ThreadDetailsPanel(props: ThreadDetailsPanelProps) {
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const requireNativeHistory = useClientSettings(
    (settings) => settings.forkHistoryPolicy === "require_native",
  );
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const fileScripts = useWeaveProjectFileScripts(
    props.environmentId,
    props.activeProjectScripts && visible.scripts ? props.gitCwd : null,
  );
  const activeThreadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const destinations = useThreadDetailsDestinations(activeThreadRef);
  useThreadDetailsConversation(activeThreadRef);
  const cardParts = props.cardless ? [] : DETAILS_PARTS.filter((part) => !destinations[part]);
  const project = useProject(scopeProjectRef(props.environmentId, props.projectId));
  const serverConfig = useServerConfigs().get(props.environmentId);
  const showHistoryControls =
    props.isServerThread &&
    (serverConfig?.environment.capabilities.forkHistoryPolicy ||
      serverConfig?.environment.capabilities.summaryHandoff ||
      requireNativeHistory);
  // A No project thread's folder sits inside the shared scratch root, so it must never get git.
  // Until the config and project load, a No project thread looks like any other folder.
  const offersGit =
    props.gitCwd !== null &&
    serverConfig !== undefined &&
    project !== null &&
    !isScratchProject(project, serverConfig);
  const branchToolbarProps = {
    showGitControls: props.isGitRepo,
    environmentId: props.environmentId,
    threadId: props.threadId,
    projectId: props.projectId,
    worktreePath: props.worktreePath,
    isServerThread: props.isServerThread,
    ...(props.draftId ? { draftId: props.draftId } : {}),
    onEnvModeChange: props.onEnvModeChange,
    startFromOrigin: props.startFromOrigin,
    onStartFromOriginChange: props.onStartFromOriginChange,
    envMode: props.envMode,
    ...(props.activeThreadBranchOverride !== undefined
      ? { activeThreadBranchOverride: props.activeThreadBranchOverride }
      : {}),
    ...(props.onActiveThreadBranchOverrideChange
      ? { onActiveThreadBranchOverrideChange: props.onActiveThreadBranchOverrideChange }
      : {}),
    envLocked: props.envLocked,
    forceNewWorktree: props.forceNewWorktree ?? false,
    onComposerFocusRequest: props.onComposerFocusRequest,
    ...(props.onCheckoutPullRequestRequest
      ? { onCheckoutPullRequestRequest: props.onCheckoutPullRequestRequest }
      : {}),
  };

  const renderItems = (density: "full" | "compact" | "essential", part: DetailsPart | null) => {
    const show = {
      environment: density === "full" && visible.environment,
      openIn: density !== "essential" && visible.openIn && props.showOpenInPicker,
      scripts: visible.scripts && props.activeProjectScripts !== undefined,
      branch: visible.branch && offersGit && props.isGitRepo,
      pullRequests: visible.branch,
      git:
        offersGit &&
        props.activeProjectName !== undefined &&
        (visible.gitActions || (visible.changes && props.isGitRepo)),
    };
    const chooser = (
      <div className="p-2 [:where([class~='group/details-items']):has(>section>:last-child:not(:empty))_&]:hidden">
        <ThreadDetailsControl
          size="xs"
          variant="ghost"
          part="row"
          panel
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenuPosition({ x: rect.left, y: rect.bottom });
          }}
        >
          <SlidersHorizontalIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          <span className={cn("ml-0.5", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            Choose what to show
          </span>
        </ThreadDetailsControl>
      </div>
    );
    const parts: Record<DetailsPart, ReactNode> = {
      environment: (
        <>
          {show.environment || show.openIn || show.scripts ? (
            <ThreadDetailsSection
              headingId="thread-details-workspace-card-heading"
              title="Workspace"
              separated={false}
              showHeading={false}
            >
              <div className="flex flex-col">
                {show.environment ? (
                  <BranchToolbar
                    layout="panel"
                    panelSection="workspace"
                    availableEnvironments={props.availableEnvironments}
                    {...(props.onEnvironmentChange
                      ? { onEnvironmentChange: props.onEnvironmentChange }
                      : {})}
                    autoEnvironmentLabel={props.autoEnvironmentLabel}
                    onAutoEnvironment={props.onAutoEnvironment}
                    {...branchToolbarProps}
                  />
                ) : null}

                {show.openIn ? (
                  <OpenInPicker
                    keybindings={props.keybindings}
                    environmentId={props.environmentId}
                    availableEditors={props.availableEditors}
                    openInCwd={props.gitCwd}
                    enableShortcut={props.openInShortcutEnabled}
                    displayMode="panel"
                  />
                ) : null}

                {show.scripts && props.activeProjectScripts ? (
                  <ProjectScriptsControl
                    environmentId={props.environmentId}
                    displayMode="panel"
                    scripts={props.activeProjectScripts}
                    fileScripts={fileScripts}
                    preferredScriptId={props.preferredScriptId}
                    onRunScript={props.onRunProjectScript}
                    onAddScript={props.onAddProjectScript}
                    onUpdateScript={props.onUpdateProjectScript}
                    onDeleteScript={props.onDeleteProjectScript}
                  />
                ) : null}
              </div>
            </ThreadDetailsSection>
          ) : null}

          {show.branch || show.pullRequests || show.git ? (
            <ThreadDetailsSection
              headingId="thread-details-version-control-card-heading"
              title="Version Control"
              showHeading={false}
              separated={density === "full"}
            >
              <div className="flex flex-col">
                {show.branch ? (
                  <BranchToolbar layout="panel" panelSection="branch" {...branchToolbarProps} />
                ) : null}
                {show.pullRequests ? (
                  <ThreadDetailsThreadPrRows
                    threadRef={activeThreadRef}
                    project={project}
                    composerTarget={props.composerDraftTarget}
                    branchCwd={offersGit && props.isGitRepo ? props.gitCwd : null}
                    {...(props.activeThreadBranchOverride !== undefined
                      ? { branchOverride: props.activeThreadBranchOverride }
                      : {})}
                  />
                ) : null}
                {show.git && props.gitCwd ? (
                  <GitActionsControl
                    compact={density !== "full"}
                    showActions={visible.gitActions}
                    showChanges={visible.changes}
                    gitCwd={props.gitCwd}
                    workspaceMutationId={props.workspaceMutationId}
                    activeThreadRef={activeThreadRef}
                    {...(props.draftId ? { draftId: props.draftId } : {})}
                    {...(props.onOpenChanges ? { onOpenChanges: props.onOpenChanges } : {})}
                  />
                ) : null}
              </div>
            </ThreadDetailsSection>
          ) : null}

          {density === "full" && !props.draftId && visible.servers ? (
            <ThreadServersPanel environmentId={props.environmentId} threadId={props.threadId} />
          ) : null}
        </>
      ),
      lineage:
        !props.draftId && (visible.lineage || visible.sideChats) ? (
          <ThreadRelationshipsPanel
            environmentId={props.environmentId}
            threadId={props.threadId}
            showLineage={visible.lineage}
            showSideChats={visible.sideChats}
          />
        ) : null,
      context: (
        <>
          {showHistoryControls ? <ThreadHistoryControls threadRef={activeThreadRef} /> : null}

          {visible.usage ? <ThreadDetailsUsage {...props.usage} /> : null}
          {visible.machineLoad ? (
            <ThreadDetailsMachineLoad environmentId={props.environmentId} />
          ) : null}

          {visible.context && props.usage.contextWindow ? (
            <ThreadDetailsContext usage={props.usage.contextWindow} />
          ) : null}

          {visible.cost && props.usage.cost ? <ThreadDetailsCost cost={props.usage.cost} /> : null}
        </>
      ),
    };
    const summary = <ThreadListSummary threadRef={activeThreadRef} />;
    if (part === "context") {
      return (
        <div className="group/details-items">
          {summary}
          {parts.context}
          {chooser}
        </div>
      );
    }
    // A view's part with every item turned off offers the chooser; one with nothing to show stays
    // empty, so the view shows its own summary instead.
    if (part === "environment") {
      const chosen =
        visible.environment ||
        visible.openIn ||
        visible.scripts ||
        visible.branch ||
        visible.gitActions ||
        visible.changes ||
        visible.servers;
      return chosen ? parts.environment : chooser;
    }
    if (part === "lineage") {
      return visible.lineage || visible.sideChats ? parts.lineage : chooser;
    }
    return (
      <div className="group/details-items">
        {cardParts.includes("context") ? summary : null}
        {cardParts.includes("environment") ? parts.environment : null}
        {cardParts.includes("lineage") ? parts.lineage : null}
        {cardParts.includes("context") ? parts.context : null}
        {chooser}
      </div>
    );
  };

  // Popups the card opens bubble here through React; they, fields, links, and selected text keep
  // their own menus.
  const openItemsMenu = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    const selection = window.getSelection();
    if (
      !(target instanceof Element) ||
      !event.currentTarget.contains(target) ||
      target.closest("input, textarea, [contenteditable], a[href]") ||
      (selection &&
        !selection.isCollapsed &&
        (event.currentTarget.contains(selection.anchorNode) ||
          event.currentTarget.contains(selection.focusNode)))
    )
      return;
    event.preventDefault();
    setMenuPosition({ x: event.clientX, y: event.clientY });
  };

  return (
    <>
      {DETAILS_PARTS.map((part) => {
        const destination = destinations[part];
        return destination
          ? createPortal(
              <div
                data-context-thread-details={part}
                className="empty:hidden"
                onContextMenu={openItemsMenu}
              >
                {renderItems("full", part)}
              </div>,
              destination.element,
              part,
            )
          : null;
      })}
      {cardParts.length > 0 ? (
        <ThreadDetailsCard
          threadRef={activeThreadRef}
          anchor={props.anchor}
          handle={props.handle}
          contentKey={[
            ...cardParts,
            ...THREAD_DETAILS_ITEMS.filter((item) => visible[item.id]).map((item) => item.id),
          ].join(",")}
          onContextMenu={openItemsMenu}
        >
          {(density) => renderItems(density, null)}
        </ThreadDetailsCard>
      ) : null}

      <Menu open={menuPosition !== null} onOpenChange={(open) => !open && setMenuPosition(null)}>
        <MenuPopup
          anchor={
            menuPosition
              ? {
                  getBoundingClientRect: () => new DOMRect(menuPosition.x, menuPosition.y, 0, 0),
                }
              : undefined
          }
          align="start"
          side="bottom"
        >
          <ThreadDetailsItemsMenuItems />
        </MenuPopup>
      </Menu>
    </>
  );
}
