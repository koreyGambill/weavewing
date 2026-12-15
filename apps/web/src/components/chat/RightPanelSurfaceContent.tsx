import type {
  EditorId,
  EnvironmentId,
  PreviewAnnotationPayload,
  ProjectId,
  ResolvedKeybindingsConfig,
  ScopedThreadRef,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { lazy, Suspense } from "react";
import SideChatPane from "./SideChatPane";
import ChatView from "../ChatView";
import { ComposerHandleContext } from "../../composerHandleContext";
import { WorkspaceStripControlsHost, WorkspaceTitlebarHost } from "../WorkspaceTitlebar";
import type { ComposerImageAttachment, DraftId } from "../../composerDraftStore";
import type { ShortcutMatchContext } from "../../keybindings";
import { RelatedThreadWorkspaceContext, type SideChatParentPanel } from "../../lib/sideChatPane";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import {
  PersistentThreadTerminalPanel,
  type PersistentThreadTerminalPanelProps,
} from "../PersistentThreadTerminals";
import { pullRequestPanelContext } from "../pullRequest/pullRequestDetail.logic";
import { PullRequestDetailGhost, PullRequestListGhost } from "../pullRequest/PullRequestGhosts";
import { PullRequestsUnavailableState } from "../pullRequest/PullRequestsUnavailableState";
import { WaitingTool } from "../questions/WaitingTool";
import { APP_BASE_NAME } from "~/branding";
import { ViewTile } from "./ViewTile";
import { RelatedThreadBanner } from "./RelatedThreadBanner";

const PreviewPanel = lazy(() =>
  import("../preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const DiffPanel = lazy(() => import("../DiffPanel"));
const NotesPanel = lazy(() =>
  import("../notes/NotesPanel").then((module) => ({ default: module.NotesPanel })),
);
const DevicePanel = lazy(() =>
  import("../device/DevicePanel").then((module) => ({ default: module.DevicePanel })),
);
const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));
const PullRequestDetailPanel = lazy(() =>
  import("../pullRequest/PullRequestDetailPanel").then((module) => ({
    default: module.PullRequestDetailPanel,
  })),
);
const PullRequestPickerPanel = lazy(() =>
  import("../pullRequest/PullRequestPickerPanel").then((module) => ({
    default: module.PullRequestPickerPanel,
  })),
);
const ThreadPullRequestsPanel = lazy(() =>
  import("../pullRequest/ThreadPullRequestsPanel").then((module) => ({
    default: module.ThreadPullRequestsPanel,
  })),
);

type RightPanelTerminalProps = Omit<
  PersistentThreadTerminalPanelProps,
  "visible" | "threadRef" | "surface"
>;

interface RightPanelPullRequestProps {
  readonly capabilityKnown: boolean;
  readonly supported: boolean;
  readonly projectId: ProjectId | null;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  readonly linkedPullRequest: ThreadLinkedPullRequest | null;
  readonly branchPullRequest: ThreadLinkedPullRequest | null | undefined;
}

interface RightPanelFileProps {
  readonly onAttachFile?: import("../media/mediaContent").AttachPreviewFile | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly projectName: string | null;
  readonly workspaceRoot: string | undefined;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly pendingSurfaceIds: ReadonlySet<string>;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onPendingChange: (relativePath: string, pending: boolean) => void;
}

export function RightPanelSurfaceContent(props: {
  readonly surface: RightPanelSurface | null;
  readonly activeSurfaceId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly startedThread: boolean;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
  readonly layoutVersion?: string | undefined;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly configuredPreviewUrls: ReadonlyArray<string>;
  readonly workspaceMutationId: string | null;
  readonly getShortcutContext: () => ShortcutMatchContext;
  readonly onSendAnnotation: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  readonly onCloseSurface: (surface: RightPanelSurface) => void;
  readonly terminal: RightPanelTerminalProps;
  readonly pullRequest: RightPanelPullRequestProps;
  readonly files: RightPanelFileProps;
  readonly sideChatParentPanel: SideChatParentPanel;
}) {
  const { surface, threadRef, visible, onCloseSurface } = props;
  if (surface === null) return null;
  switch (surface.kind) {
    case "questions":
      return (
        <WaitingTool
          threadRef={props.startedThread ? threadRef : null}
          active={visible}
          onClose={() => onCloseSurface(surface)}
        />
      );
    case "notes":
      return (
        <Suspense fallback={null}>
          {props.startedThread ? (
            <NotesPanel
              key={scopedThreadKey(threadRef)}
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              fileActions={{
                projectName: props.files.projectName,
                keybindings: props.keybindings,
                availableEditors: props.files.availableEditors,
              }}
            />
          ) : null}
        </Suspense>
      );
    case "preview":
      return (
        <Suspense fallback={null}>
          <PreviewPanel
            mode="embedded"
            threadRef={threadRef}
            tabId={surface.resourceId}
            configuredUrls={props.configuredPreviewUrls}
            visible={visible}
            shortcutsEnabled={visible && props.activeSurfaceId === surface.id}
            layoutVersion={props.layoutVersion}
            onSendAnnotation={props.onSendAnnotation}
          />
        </Suspense>
      );
    case "terminal":
      return (
        <PersistentThreadTerminalPanel
          {...props.terminal}
          launchContext={surface.launchContext ?? props.terminal.launchContext}
          visible={visible}
          threadRef={threadRef}
          surface={surface}
        />
      );
    case "diff":
      return (
        <Suspense fallback={null}>
          <DiffPanel
            key={scopedThreadKey(threadRef)}
            mode="embedded"
            composerDraftTarget={props.composerDraftTarget}
            workspaceMutationId={props.workspaceMutationId}
            visible={visible}
          />
        </Suspense>
      );
    case "pull-request": {
      const pullRequest = props.pullRequest;
      if (!pullRequest.capabilityKnown) return <PullRequestDetailGhost />;
      if (!pullRequest.supported) {
        return (
          <PullRequestsUnavailableState
            title="Pull requests unavailable"
            error={`Update this environment's ${APP_BASE_NAME} server to browse pull requests.`}
          />
        );
      }
      return (
        <Suspense fallback={<PullRequestDetailGhost />}>
          <PullRequestDetailPanel
            getShortcutContext={props.getShortcutContext}
            shortcutsEnabled={visible && props.activeSurfaceId === surface.id}
            key={`${scopedThreadKey(threadRef)}:${surface.id}`}
            environmentId={props.environmentId}
            onSelectPullRequest={(reference) => {
              useRightPanelStore.getState().openPullRequest(threadRef, {
                projectId: reference.projectId,
                repository: reference.repository,
                number: reference.number,
                ...(reference.host ? { host: reference.host } : {}),
              });
            }}
            threadRef={threadRef}
            reference={{
              projectId: surface.projectId as ProjectId,
              ...(surface.host ? { host: surface.host } : {}),
              repository: surface.repository,
              number: surface.number,
            }}
            initialTab={surface.detailTab ?? "summary"}
            revealUrl={surface.revealUrl}
            onRevealSettled={(revealUrl) => {
              useRightPanelStore
                .getState()
                .settlePullRequestReveal(threadRef, surface.id, revealUrl);
            }}
            onTabChange={(tab) => {
              useRightPanelStore.getState().setPullRequestDetailTab(threadRef, surface.id, tab);
            }}
            context={pullRequestPanelContext(
              {
                projectId: pullRequest.projectId,
                pullRequests: pullRequest.pullRequests,
                linkedPullRequest: pullRequest.linkedPullRequest,
                branchPullRequest: pullRequest.branchPullRequest,
              },
              surface,
            )}
            composerDraftTarget={props.composerDraftTarget}
            onBack={() =>
              useRightPanelStore.getState().pickAnotherPullRequest(threadRef, surface.id)
            }
          />
        </Suspense>
      );
    }
    case "pull-request-picker":
      return (
        <Suspense fallback={<PullRequestListGhost />}>
          <PullRequestPickerPanel threadRef={threadRef} surfaceId={surface.id} />
        </Suspense>
      );
    case "pull-requests":
      return (
        <Suspense fallback={<PullRequestListGhost />}>
          <ThreadPullRequestsPanel threadRef={threadRef} />
        </Suspense>
      );
    case "related-thread":
      return (
        <div
          key={surface.id}
          data-related-thread-pane={scopedThreadKey(surface.threadRef)}
          className="@container/related-thread flex min-h-0 flex-1 flex-col"
        >
          {/* A subagent's chat already names its parent and how to reach it. */}
          {surface.relation === "subagent" ? null : (
            <RelatedThreadBanner
              threadRef={surface.threadRef}
              hostRef={threadRef}
              fallbackTitle={surface.title}
            />
          )}
          <div className="flex min-h-0 flex-1">
            <RelatedThreadWorkspaceContext value={threadRef}>
              <WorkspaceTitlebarHost value={null}>
                <WorkspaceStripControlsHost value={null}>
                  <ComposerHandleContext value={null}>
                    <ChatView
                      environmentId={surface.threadRef.environmentId}
                      threadId={surface.threadRef.threadId}
                      routeKind="server"
                      reserveTitleBarControlInset={false}
                    />
                  </ComposerHandleContext>
                </WorkspaceStripControlsHost>
              </WorkspaceTitlebarHost>
            </RelatedThreadWorkspaceContext>
          </div>
        </div>
      );
    case "view":
      return <ViewTile surface={surface} owner={threadRef} visible={visible} />;
    case "side-chat":
      // Not lazy: revealing a suspended tiptap editor tears down its view and crashes the composer.
      return (
        <SideChatPane
          key={surface.id}
          hostRef={threadRef}
          threadId={surface.threadId}
          parentPanel={props.sideChatParentPanel}
          onClose={() => onCloseSurface(surface)}
        />
      );
    case "device":
      return (
        <Suspense fallback={null}>
          <DevicePanel
            mode="embedded"
            threadRef={threadRef}
            key={surface.id}
            surface={surface}
            visible={visible}
            onDismissSetup={() => {
              props.onCloseSurface(surface);
              useRightPanelStore.getState().show(threadRef);
            }}
          />
        </Suspense>
      );
    case "files":
    case "file": {
      const files = props.files;
      const attachment = surface.kind === "file" ? surface.attachment : undefined;
      if (!attachment && (files.projectName === null || !files.workspaceRoot)) return null;
      return (
        <Suspense fallback={null}>
          <FilePreviewPanel
            key={`${props.environmentId}:${
              attachment ? `attachment:${attachment.id}` : files.workspaceRoot
            }`}
            environmentId={props.environmentId}
            cwd={files.workspaceRoot ?? ""}
            projectName={files.projectName ?? ""}
            projectId={files.projectId}
            threadRef={threadRef}
            composerDraftTarget={props.composerDraftTarget}
            keybindings={props.keybindings}
            availableEditors={files.availableEditors}
            openInShortcutEnabled={visible && props.activeSurfaceId === surface.id}
            relativePath={surface.kind === "file" ? surface.relativePath : null}
            {...(attachment ? { attachment } : {})}
            revealLine={surface.kind === "file" ? (surface.revealLine ?? null) : null}
            revealEndLine={surface.kind === "file" ? (surface.revealEndLine ?? null) : null}
            revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}
            onOpenFile={files.onOpenFile}
            onAttachFile={files.onAttachFile}
            onNavigateFolder={(relativePath, folderTrail, keepSource) =>
              useRightPanelStore
                .getState()
                .navigateFolder(threadRef, surface.id, relativePath, folderTrail, keepSource)
            }
            folderTrail={surface.folderTrail}
            {...(surface.kind === "files"
              ? {
                  filesRoot: surface.root,
                  onChangeFilesRoot: (root: string | null) =>
                    useRightPanelStore.getState().setFilesRoot(threadRef, surface.id, root),
                }
              : {})}
            onOpenFilesTab={(root) => useRightPanelStore.getState().openFilesAt(threadRef, root)}
            onPendingChange={files.onPendingChange}
            selectedFilePending={surface.kind === "file" && files.pendingSurfaceIds.has(surface.id)}
            workspaceMutationId={props.workspaceMutationId}
          />
        </Suspense>
      );
    }
  }
}
