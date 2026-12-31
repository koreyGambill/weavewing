import { useVimStartFolder } from "~/editorPreferences";
import {
  DownloadIcon,
  CopyIcon,
  CheckIcon,
  Code2Icon,
  EyeIcon,
  SearchIcon,
  Table2Icon,
} from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Spinner } from "~/components/ui/spinner";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type EditorId,
  type EnvironmentId,
  type ProjectId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@weave/contracts";
import { filePreviewDelimiter } from "@weave/shared/delimitedPreview";
import { AuthFilesystemWriteScope } from "@weave/contracts";
import {
  isWorkspaceAudioPreviewPath,
  isWorkspaceImagePreviewPath,
  isWorkspaceFontPreviewPath,
  isWorkspaceVideoPreviewPath,
  officePreviewKind,
  binaryPreviewKind,
} from "@weave/shared/filePreview";
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  DEFAULT_TOKENIZE_MAX_LENGTH,
  normalizeLineBreaks,
  VirtualizedFile,
  getFiletypeFromFileName,
  type File as FileInstance,
  type FileContents,
  type PostRenderPhase,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  Editor,
  resolveSearchShortcut,
  type EditorChangeEvent,
  type EditorFactory,
  type EditorOptions,
} from "@pierre/diffs/edit";
import type { WorkerPoolManager } from "@pierre/diffs/worker";
import { EditProvider, File, Virtualizer, useWorkerPool } from "@pierre/diffs/react";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { mediaFileReference } from "@weave/client-runtime/media-reference";
import {
  FolderTree,
  Globe2,
  RotateCwIcon,
  SquareArrowOutUpRightIcon,
  WrapTextIcon,
} from "lucide-react";
import { OutsideEditAccess, OutsideProjectsNotice } from "./OutsideEditAccess";
import { hostEditState } from "./OutsideEditAccess.logic";
import * as Schema from "effect/Schema";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { isBrowserPreviewFile, openFileInPreview } from "~/browser/openFileInPreview";
import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { OpenInPicker } from "~/components/chat/OpenInPicker";
import { shouldShowOpenInPicker } from "~/components/chat/OpenInPicker.logic";
import { MediaVideoPlayer } from "~/components/media/MediaVideoPlayer";
import { MediaActions, type MediaActionSource } from "~/components/media/MediaActions";
import { useRemoteOpenState } from "~/remoteOpen";
import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { getLocalStorageItem, setLocalStorageItem, useLocalStorage } from "~/hooks/useLocalStorage";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { cn, isMacPlatform } from "~/lib/utils";
import { focusTerminal } from "~/lib/terminalFocus";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import type { ChatFileAttachment } from "~/types";
import { fileBasename, isHostPath, workspaceRelativeFilePath } from "@weave/shared/path";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { Button } from "../ui/button";
import { resolvePathLinkTarget } from "@weave/shared/fileLinks";
import { ScrollArea } from "~/components/ui/scroll-area";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";
import { assetEnvironment } from "~/state/assets";
import { usePreviewAvailable } from "~/browser/previewRuntime";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { hostEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { previewEnvironment } from "~/state/preview";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { useRightPanelStore } from "../../rightPanelStore";
import { openEditorFind, SearchableSource } from "./fileFind";
import { MarkdownFindContext } from "../chat/markdownFindContext";
import { MarkdownFileFind } from "./MarkdownFileFind";
import { resolveFileHeaderActions } from "./fileHeaderActions.logic";
import { FileRemoteHeaderActions, useFileLinkState } from "./FileRemoteActions";
import { fileVimCommand, resolveVimDirectory, vimShellSupport } from "./fileVimCommand";
import type { AttachPreviewFile } from "../media/mediaContent";
import { AttachmentFilePreview } from "./AttachmentFilePreview";
import { AudioPreview, browserCanPlayAudio } from "./AudioPreview";
import { BrowserDocumentFrame, isPdfPreviewFile } from "./BrowserDocumentFrame";
import { downloadSignedAsset } from "../media/mediaContent";
import { useFileDownload } from "./useFileDownload";
import { DelimitedTablePreview } from "./DelimitedTablePreview";
import { PreviewImage } from "./PreviewImage";
import FileBrowserPanel, { type FileBrowserPanelHandle } from "./FileBrowserPanel";
import { FilesRootBar } from "./FilesRootBar";
import { FileExplorerPane } from "./FileExplorerPane";
import { latestRequest, resolveFilesRoot, workspacePathOf } from "./filesRoot";
import { FileBreadcrumbs } from "./FileBreadcrumbs";
import { breadcrumbPathOf, joinHostPath, retainedBreadcrumbTrail, trailChildOf } from "./filePath";
import type { FileTarget } from "./fileTarget";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import {
  type FileCommentAnnotationEntry,
  type FileCommentAnnotationGroup,
  type FileCommentLineAnnotation,
  formatFileCommentRange,
  nextFileCommentId,
  normalizeFileCommentRange,
  remapFileCommentAnnotations,
  promptFileCommentEntries,
} from "./fileCommentAnnotations";
import { installFileEditorDismissal } from "./fileEditorDismissal";
import {
  FILE_LINK_REVEAL_ATTRIBUTE,
  FILE_LINK_REVEAL_UNSAFE_CSS,
  FILE_SURFACE_SUBHEADER_CLASS,
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
} from "./fileSurfaceChrome";
import SourceFilePreview from "./ReadOnlySourcePreview";
import {
  fileLinkFlashNow,
  playFileLinkFlash,
  remainingFileLinkFlashMs,
  stopFileLinkFlash,
} from "./fileLinkFlash";
import {
  type FileLineRange,
  resolveCenteredFileLineScrollTop,
  resolveFileLineRange,
  spanLineGeometry,
} from "./fileLineReveal";
import { announceAddedToMessage } from "../diffs/addedToMessageToast";
import {
  ADD_TO_MESSAGE_LABEL,
  ADD_TO_MESSAGE_PLACEHOLDER,
  DiffCommentAnnotation,
} from "../diffs/DiffCommentAnnotation";
import { projectFileCacheKey } from "./fileContentRevision";
import {
  filePreviewReadErrorMessage,
  isMarkdownPreviewFile,
  resolveFilePreviewPath,
  shouldShowFileExplorer,
  workspaceAssetResource,
} from "./filePreviewMode";
import { setMarkdownTaskChecked } from "@weave/shared/markdownTaskList";
import { changeFileSaveSession, type FileSaveTarget, useFileSaveSession } from "./fileSaveSessions";
import { revisionedQuery } from "@weave/client-runtime/state/revisioned-query";
import {
  getOptimisticProjectFileQueryData,
  getProjectFileContents,
  getProjectFileQueryAtom,
  setProjectFileQueryData,
  useProjectFileQuery,
} from "./projectFilesQueryState";

const NO_FILE_REVISION_ATOM = Atom.make(null);

interface FilePreviewPanelProps {
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  projectId?: ProjectId | undefined;
  relativePath: string | null;
  attachment?: ChatFileAttachment;
  onAttachFile?: AttachPreviewFile | undefined;
  threadRef: ScopedThreadRef;
  /** The message that comments on lines join; null where `threadRef` is no thread and none exists. */
  composerDraftTarget: ScopedThreadRef | DraftId | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInShortcutEnabled: boolean;
  revealLine: number | null;
  revealEndLine: number | null;
  revealRequestId: number;
  onOpenFile: (relativePath: string) => void;
  onNavigateFolder: (relativePath: string, folderTrail: string, keepSource: boolean) => void;
  /** Retained descendant breadcrumb path after navigating up; see navigateFolder. */
  folderTrail: string | undefined;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  selectedFilePending: boolean;
  workspaceMutationId: string | null;
  /** A Files tab's own root; absent at the workspace root. */
  filesRoot?: string | undefined;
  /** Present only on Files tabs, which can change their root. */
  onChangeFilesRoot?: ((root: string | null) => void) | undefined;
  onOpenFilesTab: (root: string | null) => void;
  /** Stands before the path, where the host lets people choose the workspace folder itself. */
  folderPicker?: ReactNode;
  /** Where the open file is read and saved, when `cwd` may be a folder the server does not know. */
  fileTarget?: FileTarget | undefined;
}

const MermaidFilePreview = lazy(() =>
  import("./MermaidFilePreview").then((module) => ({ default: module.MermaidFilePreview })),
);

const FILE_EXPLORER_STORAGE_KEY = "weave.fileExplorerOpen";
const RENDER_MARKDOWN_STORAGE_KEY = "weave.renderMarkdown";
const RENDER_BROWSER_FILE_STORAGE_KEY = "weave.renderBrowserFile";
const RENDER_TABLE_STORAGE_KEY = "weave.renderTable";
type FilePostRender = <LAnnotation>(
  fileContainer: HTMLElement,
  instance: FileInstance<LAnnotation, undefined>,
  phase: PostRenderPhase,
) => void;

function WorkspaceImagePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly alt: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind:
      mediaFileReference(props.absolutePath, props.workspaceRoot).relativePath !== undefined
        ? "workspace-file"
        : "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  // Each workspace mutation re-mints the URL so the file revision stays current; an
  // unchanged image keeps its revision, so its zoom and scroll survive.
  const assetUrl = useAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = fileRevision ?? props.workspaceMutationId;
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const imageUrl = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  const actionsSource: MediaActionSource = {
    kind: "image",
    name: props.alt,
    src: imageUrl,
    reference: mediaFileReference(props.absolutePath, props.workspaceRoot),
    asset: { environmentId: props.environmentId, resource },
  };

  if (assetUrl._tag === "Failure") {
    return (
      <MediaActions source={actionsSource}>
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-destructive">
          Unable to load workspace image.
        </div>
      </MediaActions>
    );
  }

  return assetUrl._tag === "Success" && imageUrl !== null ? (
    <MediaActions source={actionsSource}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <PreviewImage key={revision ?? ""} src={imageUrl} name={props.alt} />
      </div>
    </MediaActions>
  ) : (
    <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
      <Spinner size="lg" />
    </div>
  );
}

export function WorkspaceBrowserPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly title: string;
  readonly workspaceMutationId: string | null;
  /** Bumped by Reload page, since a page's sibling CSS or JS can change without its revision. */
  readonly refreshRevision?: number;
}) {
  const pdf = isPdfPreviewFile(props.absolutePath);
  const resource = workspaceAssetResource({
    kind: pdf ? "media-file" : "workspace-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  // Each workspace mutation re-mints the URL: a file outside the workspace is signed by its
  // inode, which an atomic replace changes.
  const assetUrl = useAssetUrlState(props.environmentId, resource, props.workspaceMutationId);
  // The HTML frame keeps its first URL per key, so the key moves only once the re-minted URL arrives.
  const [settledMutationId, setSettledMutationId] = useState(props.workspaceMutationId);
  if (
    assetUrl._tag === "Success" &&
    !assetUrl.waiting &&
    settledMutationId !== props.workspaceMutationId
  ) {
    setSettledMutationId(props.workspaceMutationId);
  }
  // A reported file revision keeps an unchanged page loaded, with its scroll, while the
  // thread's other commands land; only workspace-scoped URLs, which lack one, follow mutations.
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = fileRevision ?? (pdf ? props.workspaceMutationId : settledMutationId);
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;

  if (assetUrl._tag === "Failure") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-destructive">
        Unable to load file preview.
      </div>
    );
  }
  if (
    assetUrl._tag !== "Success" ||
    (pdf && assetUrl.fileRevision === undefined && assetUrl.waiting)
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
        <Spinner size="lg" />
      </div>
    );
  }
  return (
    <BrowserDocumentFrame
      src={`${assetUrl.url}${revisionSuffix}`}
      documentKey={`${props.environmentId}:${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}:${revision}:${props.refreshRevision ?? 0}`}
      documentId={`${props.environmentId}:${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}`}
      title={props.title}
      pdf={pdf}
      threadRef={props.threadRef}
    />
  );
}

function WorkspaceVideoPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  // Each workspace mutation re-mints the URL, so an edited file loads its new bytes.
  const assetUrl = useAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  // Servers that report the file's revision let an unchanged file stay loaded; older ones
  // only offer the workspace mutation, which changes after every command. The revision also
  // goes in the URL, since two mints in the same millisecond sign identical URLs.
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = fileRevision ?? props.workspaceMutationId;
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const latestUrl = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
      <MediaVideoPlayer
        src={latestUrl}
        sourceFailed={assetUrl._tag === "Failure"}
        label={props.name}
        revision={revision}
        preload="metadata"
        className="flex h-full min-h-0 w-full max-w-5xl items-center justify-center"
        videoClassName="aspect-auto max-h-full w-auto max-w-full"
        onRetry={refreshAssetUrl}
        actionsSource={{
          kind: "video",
          name: props.name,
          src: latestUrl,
          reference: mediaFileReference(props.absolutePath, props.workspaceRoot),
          asset: { environmentId: props.environmentId, resource },
        }}
      />
    </div>
  );
}

function WorkspaceAudioPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const assetUrl = useAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;
  const revision = fileRevision ?? props.workspaceMutationId;
  const revisionSuffix =
    revision === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}${fileRevision !== undefined ? "file" : "workspace"}-revision=${encodeURIComponent(revision)}`;
  const url = assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  if (assetUrl._tag === "Failure" || (url !== null && failedUrl === url)) {
    return (
      <FileSurfaceFailure
        message="Unable to load audio."
        onRetry={() => {
          setFailedUrl(null);
          void refreshAssetUrl().catch(() => undefined);
        }}
      />
    );
  }
  if (url === null) return <FileSurfaceLoading />;
  return (
    <AudioPreview
      src={url}
      name={props.name}
      revision={revision}
      onError={() => setFailedUrl(url)}
    />
  );
}

function WorkspaceDocumentPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly document: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
  readonly refreshRevision: number;
}) {
  const resource =
    props.draft && props.document
      ? {
          _tag: "draft-workspace-file" as const,
          cwd: props.workspaceRoot,
          path: props.absolutePath,
        }
      : {
          _tag: "media-file" as const,
          threadId: props.threadRef.threadId,
          path: props.absolutePath,
          ...(props.document ? {} : { disposition: "attachment" as const }),
        };
  // Drafts keep reloading on every workspace mutation, as before.
  const revisioned = resource._tag === "media-file";
  const assetUrl = useAssetUrlState(
    props.environmentId,
    revisioned ? resource : null,
    props.workspaceMutationId ?? undefined,
  );
  const resolved =
    assetUrl._tag === "Success" ? (assetUrl.fileRevision ?? props.workspaceMutationId) : undefined;
  // A reconnect reports Loading and keeps the last revision, so the open file stays loaded;
  // a failure (say the file was deleted) remounts so the preview shows its error.
  const [shown, setShown] = useState(resolved);
  if (resolved !== undefined && resolved !== shown) setShown(resolved);
  const revision = !revisioned
    ? props.workspaceMutationId
    : assetUrl._tag === "Failure"
      ? `failure:${props.workspaceMutationId}`
      : (resolved ?? shown);
  // Waiting on the first revision keeps the preview from mounting twice when it opens.
  if (revisioned && revision === undefined && assetUrl._tag === "Loading") {
    return <FileSurfaceLoading />;
  }
  return (
    <AttachmentFilePreview
      key={`${revision}:${props.refreshRevision}`}
      name={props.name}
      mimeType="application/octet-stream"
      sizeBytes={0}
      asset={{ environmentId: props.environmentId, resource }}
      origin="File"
    />
  );
}

function updateFileLinkReveal(fileContainer: HTMLElement, range: FileLineRange | null): void {
  const root = fileContainer.shadowRoot ?? fileContainer;
  for (const element of root.querySelectorAll<HTMLElement>("[data-line], [data-column-number]")) {
    const line = Number(element.dataset.line ?? element.dataset.columnNumber);
    if (range !== null && line >= range.start && line <= range.end) {
      element.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
    } else {
      element.removeAttribute(FILE_LINK_REVEAL_ATTRIBUTE);
    }
  }
}

const REVEAL_MAX_ATTEMPTS = 30;
/** Hold the reveal target against late focus/restoration scroll resets. */
const REVEAL_GUARD_FRAMES = 20;
const REVEAL_GUARD_TOLERANCE_PX = 2;

interface FileRevealState {
  frameId: number | null;
  /** Lines flashing now; cleared after the flash so rows the virtualizer re-creates stay plain. */
  flash: { readonly range: FileLineRange; readonly startedAt: number } | null;
  flashTimer: ReturnType<typeof setTimeout> | null;
  flashRequestId: number | null;
  /** The view that last rendered, which the flash timer clears. */
  flashContainer: HTMLElement | null;
  cancelGuard: (() => void) | null;
  handledRequestId: number | null;
  latestRequestId: number | null;
  /** The path's code view offset when it last unmounted, restored when it is shown again. */
  scrollTop: number;
  scrollContainer: HTMLElement | null;
  restoreFrameId: number | null;
}

function useFileLineReveal(
  relativePath: string | null,
  revealLine: number | null,
  revealEndLine: number | null,
  revealRequestId: number,
): FilePostRender {
  const [revealStatesByPath] = useState(() => new Map<string, FileRevealState>());

  return (fileContainer, instance, phase) => {
    if (relativePath === null) return;

    const existingState = revealStatesByPath.get(relativePath);
    const state: FileRevealState = existingState ?? {
      frameId: null,
      flash: null,
      flashTimer: null,
      flashRequestId: null,
      flashContainer: null,
      cancelGuard: null,
      handledRequestId: null,
      latestRequestId: null,
      scrollTop: 0,
      scrollContainer: null,
      restoreFrameId: null,
    };
    if (!existingState) revealStatesByPath.set(relativePath, state);

    const cancelPendingReveal = () => {
      if (state.frameId !== null) {
        cancelAnimationFrame(state.frameId);
        state.frameId = null;
      }
      state.cancelGuard?.();
      if (state.restoreFrameId !== null) {
        cancelAnimationFrame(state.restoreFrameId);
        state.restoreFrameId = null;
      }
    };

    const stopFlash = () => {
      if (state.flashTimer !== null) clearTimeout(state.flashTimer);
      state.flashTimer = null;
      state.flash = null;
      const container = state.flashContainer;
      if (container) {
        updateFileLinkReveal(container, null);
        stopFileLinkFlash(container);
      }
    };

    const startFlash = (range: FileLineRange) => {
      stopFlash();
      const startedAt = fileLinkFlashNow();
      state.flash = { range, startedAt };
      state.flashRequestId = revealRequestId;
      updateFileLinkReveal(fileContainer, range);
      playFileLinkFlash(fileContainer, startedAt);
      state.flashTimer = setTimeout(
        stopFlash,
        remainingFileLinkFlashMs(startedAt, fileLinkFlashNow()),
      );
    };

    const scrollContainer = fileContainer.closest<HTMLElement>(".file-preview-virtualizer");

    if (phase === "unmount") {
      // A view torn down before its restore ran never showed the saved offset, so keep it.
      const restorePending = state.restoreFrameId !== null;
      cancelPendingReveal();
      if (scrollContainer && !restorePending) state.scrollTop = scrollContainer.scrollTop;
      state.scrollContainer = null;
      if (state.flashContainer === fileContainer) state.flashContainer = null;
      return;
    }

    // Another open of this file supersedes the running flash, with or without a line.
    if (state.flash !== null && state.flashRequestId !== revealRequestId) stopFlash();
    state.flashContainer = fileContainer;
    updateFileLinkReveal(fileContainer, state.flash?.range ?? null);
    // A re-rendered or re-created view resumes the flash where it is rather than restarting it.
    if (state.flash !== null) playFileLinkFlash(fileContainer, state.flash.startedAt);

    if (!(instance instanceof VirtualizedFile)) {
      const contents = instance.file?.contents;
      if (
        revealLine !== null &&
        contents !== undefined &&
        state.flashRequestId !== revealRequestId
      ) {
        startFlash(resolveFileLineRange(contents, revealLine, revealEndLine));
      }
      return;
    }

    if (state.latestRequestId !== revealRequestId) {
      cancelPendingReveal();
      state.latestRequestId = revealRequestId;
      state.handledRequestId = null;
    }

    if (scrollContainer && state.scrollContainer !== scrollContainer) {
      state.scrollContainer = scrollContainer;
      const savedScrollTop = state.scrollTop;
      // A pending line reveal owns the scroll position.
      if (
        savedScrollTop > 0 &&
        (revealLine === null || state.handledRequestId === revealRequestId)
      ) {
        const restoreScroll = (attempt: number) => {
          state.restoreFrameId = requestAnimationFrame(() => {
            state.restoreFrameId = null;
            if (!scrollContainer.isConnected || scrollContainer.scrollTop !== 0) return;
            // Wait for the virtualizer to size the file so the offset is not clamped.
            const fits =
              scrollContainer.scrollHeight - scrollContainer.clientHeight >= savedScrollTop;
            if (fits || attempt >= REVEAL_MAX_ATTEMPTS) {
              scrollContainer.scrollTop = savedScrollTop;
              return;
            }
            restoreScroll(attempt + 1);
          });
        };
        restoreScroll(0);
      }
    }

    if (revealLine === null) {
      fileContainer.style.minHeight = "";
      return;
    }

    if (!scrollContainer) return;
    fileContainer.style.minHeight = `${Math.ceil(
      Math.max(instance.height, scrollContainer.clientHeight),
    )}px`;

    if (state.handledRequestId === revealRequestId || state.frameId !== null) {
      return;
    }

    const resolveScrollTarget = (range: FileLineRange): number | null => {
      const firstPosition = instance.getLinePosition(range.start);
      const lastPosition = instance.getLinePosition(range.end);
      if (!firstPosition || !lastPosition) return null;

      const scrollContainerRect = scrollContainer.getBoundingClientRect();
      const fileTop =
        scrollContainer.scrollTop +
        fileContainer.getBoundingClientRect().top -
        scrollContainerRect.top;
      const root = fileContainer.shadowRoot ?? fileContainer;
      const firstRect = root
        .querySelector<HTMLElement>(`[data-line="${range.start}"]`)
        ?.getBoundingClientRect();
      const lastRect = root
        .querySelector<HTMLElement>(`[data-line="${range.end}"]`)
        ?.getBoundingClientRect();

      return resolveCenteredFileLineScrollTop({
        scrollTop: scrollContainer.scrollTop,
        scrollHeight: scrollContainer.scrollHeight,
        viewportTop: scrollContainerRect.top,
        viewportHeight: scrollContainer.clientHeight,
        fileTop,
        estimatedLine: spanLineGeometry(firstPosition, lastPosition),
        ...(firstRect && lastRect && firstRect.height > 0 && lastRect.height > 0
          ? { renderedLine: spanLineGeometry(firstRect, lastRect) }
          : {}),
      });
    };

    const guardScrollTarget = (range: FileLineRange) => {
      let framesLeft = REVEAL_GUARD_FRAMES;
      let guardFrameId: number | null = null;
      const cancelGuard = () => {
        if (guardFrameId !== null) {
          cancelAnimationFrame(guardFrameId);
          guardFrameId = null;
        }
        scrollContainer.removeEventListener("wheel", cancelGuard);
        scrollContainer.removeEventListener("touchstart", cancelGuard);
        scrollContainer.removeEventListener("pointerdown", cancelGuard, true);
        window.removeEventListener("keydown", cancelGuard, true);
        if (state.cancelGuard === cancelGuard) state.cancelGuard = null;
      };
      scrollContainer.addEventListener("wheel", cancelGuard, { passive: true });
      scrollContainer.addEventListener("touchstart", cancelGuard, { passive: true });
      // Capture gutter pointer events before Pierre stops propagation so comments can cancel the reveal
      // guard.
      scrollContainer.addEventListener("pointerdown", cancelGuard, {
        passive: true,
        capture: true,
      });
      window.addEventListener("keydown", cancelGuard, true);
      const holdTarget = () => {
        guardFrameId = null;
        framesLeft -= 1;
        if (framesLeft <= 0 || !scrollContainer.isConnected) {
          cancelGuard();
          return;
        }
        const targetTop = resolveScrollTarget(range);
        if (
          targetTop !== null &&
          Math.abs(scrollContainer.scrollTop - targetTop) > REVEAL_GUARD_TOLERANCE_PX
        ) {
          scrollContainer.scrollTop = targetTop;
        }
        guardFrameId = requestAnimationFrame(holdTarget);
      };
      guardFrameId = requestAnimationFrame(holdTarget);
      state.cancelGuard = cancelGuard;
    };

    const scheduleReveal = (attempt: number) => {
      state.frameId = requestAnimationFrame(() => {
        state.frameId = null;
        if (state.latestRequestId !== revealRequestId || !fileContainer.isConnected) {
          return;
        }

        // Wait for contents and metrics; missing data would clamp fresh-mount reveals to line 1 and mark them
        // handled.
        const currentContents = instance.file?.contents;
        const range =
          currentContents === undefined
            ? null
            : resolveFileLineRange(currentContents, revealLine, revealEndLine);
        const targetTop = range === null ? null : resolveScrollTarget(range);
        if (range === null || targetTop === null) {
          if (attempt < REVEAL_MAX_ATTEMPTS) scheduleReveal(attempt + 1);
          return;
        }

        scrollContainer.scrollTop = targetTop;
        state.handledRequestId = revealRequestId;
        startFlash(range);
        guardScrollTarget(range);
      });
    };

    scheduleReveal(0);
  };
}

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const createFileEditor: EditorFactory<FileCommentAnnotationGroup, undefined> = (
  editorType,
  options,
  editStateKey,
) => new Editor(editorType, options, editStateKey);
type FileEditor = Editor<"file", FileCommentAnnotationGroup, undefined>;

function editableFileContents(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
): FileContents {
  return {
    name: relativePath,
    contents,
    cacheKey: `editor:${environmentId}:${projectFileCacheKey(cwd, relativePath, contents)}`,
  };
}

function needsWorkerHighlight(workerPool: WorkerPoolManager | undefined, file: FileContents) {
  if (workerPool?.isWorkingPool() !== true) return false;
  if ((file.lang ?? getFiletypeFromFileName(file.name)) === "text") return false;
  let lines = 1;
  for (
    let index = file.contents.indexOf("\n");
    index !== -1;
    index = file.contents.indexOf("\n", index + 1)
  ) {
    lines += 1;
  }
  return lines <= DEFAULT_TOKENIZE_MAX_LENGTH;
}

/** Enable editing only after worker highlighting renders; active edit sessions highlight on the main
 * thread. */
function useEditableAfterHighlight(file: FileContents) {
  const workerPool = useWorkerPool();
  const [highlightedFile, setHighlightedFile] = useState<FileContents | null>(null);
  const needsHighlight = needsWorkerHighlight(workerPool, file);
  const ready = !needsHighlight || highlightedFile === file;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- primes the worker pool's highlight cache for this file and falls back to plain text if it fails
  useEffect(() => {
    if (ready || workerPool === undefined) return;
    workerPool.primeFileHighlightCache(file).catch(() => setHighlightedFile(file));
  }, [file, ready, workerPool]);

  const onPostRender = (renderedFile: FileContents | undefined, phase: PostRenderPhase) => {
    if (ready || phase === "unmount" || renderedFile?.cacheKey !== file.cacheKey) return;
    // Cache results arrive just before instance rendering; seeing the cache during render means rows are
    // highlighted.
    if (workerPool?.getFileResultCache(file) !== undefined) setHighlightedFile(file);
  };
  return { ready, onPostRender };
}

interface EditableFileSurfaceProps {
  environmentId: EnvironmentId;
  projectId?: ProjectId | undefined;
  cwd: string;
  relativePath: string;
  composerDraftTarget: ScopedThreadRef | DraftId | null;
  contents: string;
  resolvedTheme: "light" | "dark";
  revealRequestId: number;
  wordWrap: boolean;
  onPostRender: FilePostRender;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  onEditorChange: (editor: FileEditor | null) => void;
}

interface FileSelectionOverride {
  revealRequestId: number;
  range: SelectedLineRange | null;
}

function EditableFileSurface({
  environmentId,
  projectId,
  cwd,
  relativePath,
  composerDraftTarget,
  contents,
  resolvedTheme,
  revealRequestId,
  wordWrap,
  onPostRender,
  onPendingChange,
  onEditorChange,
}: EditableFileSurfaceProps) {
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const promptCommentIds = new Set(
    useComposerDraftStore(
      (store) =>
        (composerDraftTarget && store.getComposerDraft(composerDraftTarget)?.reviewComments) ??
        EMPTY_REVIEW_COMMENTS,
    ).map((comment) => comment.id),
  );
  const [lineAnnotations, setLineAnnotations] = useState<FileCommentLineAnnotation[]>([]);
  const [selectionOverride, setSelectionOverride] = useState<FileSelectionOverride | null>(null);
  const selectedRange =
    selectionOverride?.revealRequestId === revealRequestId ? selectionOverride.range : null;
  const setSelectedRange = (range: SelectedLineRange | null) => {
    setSelectionOverride({ revealRequestId, range });
  };
  const surfaceRef = useRef<HTMLDivElement>(null);
  const selectionFrameRef = useRef<number | null>(null);
  const saveTarget = { environmentId, cwd, relativePath };
  useFileSaveSession(saveTarget, onPendingChange);
  // Retain file identity for echoed editor changes; only external changes replace the editor's draft.
  const [externalFile, setExternalFile] = useState(() =>
    editableFileContents(environmentId, cwd, relativePath, contents),
  );
  const [editedContents, setEditedContents] = useState<string | null>(null);
  if (contents !== (editedContents ?? externalFile.contents)) {
    setExternalFile(editableFileContents(environmentId, cwd, relativePath, contents));
    setEditedContents(null);
  }
  const { ready: editable, onPostRender: onEditablePostRender } =
    useEditableAfterHighlight(externalFile);
  const editorRef = useRef<FileEditor | null>(null);
  const editorOptions: EditorOptions<"file", FileCommentAnnotationGroup, undefined> = {
    onAttach: (editor) => {
      editorRef.current = editor;
      onEditorChange(editor);
    },
    onComplete: () => {
      editorRef.current = null;
      onEditorChange(null);
    },
  };

  const handleEditChange = ({
    file,
    editor,
    lineAnnotations: nextLineAnnotations,
  }: EditorChangeEvent<"file", FileCommentAnnotationGroup, undefined>) => {
    // Disk reloads echo through the editor with uniform line endings. Clear history
    // so undo cannot autosave the previous contents over a reload.
    if (
      editedContents === null &&
      normalizeLineBreaks(file.contents) === normalizeLineBreaks(externalFile.contents)
    ) {
      editor.getEditState()?.document?.clearHistory();
      return;
    }
    if (file.contents === getProjectFileContents(environmentId, cwd, relativePath)) return;
    setEditedContents(file.contents);
    setProjectFileQueryData(environmentId, cwd, relativePath, file.contents);
    changeFileSaveSession(saveTarget, file.contents);
    if (!nextLineAnnotations || !composerDraftTarget) return;
    const remapped = remapFileCommentAnnotations(nextLineAnnotations);
    // The editor hands back the array it was given until an edit moves an annotation.
    setLineAnnotations((current) => (current === nextLineAnnotations ? current : remapped));
    for (const annotation of remapped) {
      for (const entry of annotation.metadata.entries) {
        if (entry.kind !== "comment" || !promptCommentIds.has(entry.id)) continue;
        addReviewComment(
          composerDraftTarget,
          buildFileReviewComment({
            id: entry.id,
            filePath: relativePath,
            startLine: entry.startLine,
            endLine: entry.endLine,
            text: entry.text,
            contents: file.contents,
          }),
        );
      }
    }
  };

  const removeAnnotationEntry = (entryId: string) => {
    setSelectedRange(null);
    if (composerDraftTarget) removeReviewComment(composerDraftTarget, entryId);
    setLineAnnotations((current) => {
      return current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter((entry) => entry.id !== entryId);
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      });
    });
  };

  const submitAnnotationEntry = (entryId: string, text: string) => {
    setSelectedRange(null);
    const entry = lineAnnotations
      .flatMap((annotation) => annotation.metadata.entries)
      .find((candidate) => candidate.id === entryId);
    if (entry && composerDraftTarget) {
      addReviewComment(
        composerDraftTarget,
        buildFileReviewComment({
          id: entry.id,
          filePath: relativePath,
          startLine: entry.startLine,
          endLine: entry.endLine,
          text,
          contents,
        }),
      );
      announceAddedToMessage(composerDraftTarget);
    }
    setLineAnnotations((current) =>
      current.map((annotation) => ({
        ...annotation,
        metadata: {
          entries: annotation.metadata.entries.map((annotationEntry) =>
            annotationEntry.id === entryId
              ? { ...annotationEntry, kind: "comment", text }
              : annotationEntry,
          ),
        },
      })),
    );
  };

  const beginComment = (range: SelectedLineRange) => {
    editorRef.current?.setSelections([]);
    editorRef.current?.blur();
    const { startLine, endLine } = normalizeFileCommentRange(range);
    const draftEntry: FileCommentAnnotationEntry = {
      id: nextFileCommentId(),
      kind: "draft",
      startLine,
      endLine,
      text: "",
    };
    setLineAnnotations((current) => {
      const withoutDraft = current.flatMap((annotation) => {
        const entries = annotation.metadata.entries.filter((entry) => entry.kind !== "draft");
        return entries.length > 0 ? [{ ...annotation, metadata: { entries } }] : [];
      });
      const existingIndex = withoutDraft.findIndex(
        (annotation) => annotation.lineNumber === endLine,
      );
      if (existingIndex < 0) {
        return [
          ...withoutDraft,
          {
            lineNumber: endLine,
            metadata: { entries: [draftEntry] },
          },
        ];
      }
      return withoutDraft.map((annotation, index) =>
        index === existingIndex
          ? {
              ...annotation,
              metadata: { entries: [...annotation.metadata.entries, draftEntry] },
            }
          : annotation,
      );
    });
  };
  const hasOpenCommentForm = lineAnnotations.some((annotation) =>
    annotation.metadata.entries.some((entry) => entry.kind === "draft"),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- installs selection dismissal listeners on the editor surface DOM node
  useEffect(() => {
    const root = surfaceRef.current;
    if (!root) return;
    return installFileEditorDismissal({
      root,
      editor: { setSelections: (selections) => editorRef.current?.setSelections(selections) },
      isBlocked: () => hasOpenCommentForm,
      onDismiss: () => setSelectedRange(null),
    });
  }, [hasOpenCommentForm, setSelectedRange]);
  const handleLineSelectionEnd = (range: SelectedLineRange | null) => {
    setSelectedRange(range);
    if (range) {
      beginComment(range);
    }
  };

  const handlePostRender: FilePostRender = (fileContainer, instance, phase) => {
    onPostRender(fileContainer, instance, phase);
    onEditablePostRender(instance.file, phase);

    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = null;
    }
    if (phase === "unmount") return;

    selectionFrameRef.current = requestAnimationFrame(() => {
      selectionFrameRef.current = null;
      if (!fileContainer.isConnected) return;
      instance.setSelectedLines(selectedRange, { notify: false });
    });
  };

  return (
    <EditProvider createEditor={createFileEditor}>
      <div ref={surfaceRef} className="flex min-h-0 flex-1">
        <Virtualizer
          className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
          config={{
            overscrollSize: 600,
            intersectionObserverMargin: 1200,
          }}
        >
          <File<FileCommentAnnotationGroup>
            file={externalFile}
            edit={editable}
            editorOptions={editorOptions}
            onEditChange={handleEditChange}
            options={{
              disableFileHeader: true,
              enableGutterUtility: composerDraftTarget !== null && !hasOpenCommentForm,
              enableLineSelection: composerDraftTarget !== null && !hasOpenCommentForm,
              onGutterUtilityClick: setSelectedRange,
              onLineSelectionChange: setSelectedRange,
              onLineSelectionEnd: handleLineSelectionEnd,
              overflow: wordWrap ? "wrap" : "scroll",
              theme: resolveDiffThemeName(resolvedTheme),
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              themeType: resolvedTheme,
              unsafeCSS: FILE_LINK_REVEAL_UNSAFE_CSS,
              onPostRender: handlePostRender,
            }}
            selectedLines={selectedRange}
            lineAnnotations={lineAnnotations}
            renderAnnotation={(annotation) => {
              // Sent comments stay annotated so a failed send can restore them at remapped lines.
              const entries = promptFileCommentEntries(
                annotation.metadata.entries,
                promptCommentIds,
              );
              if (entries.length === 0) return null;
              return (
                <div className="py-1">
                  {entries.map((entry) => (
                    <DiffCommentAnnotation
                      key={entry.id}
                      environmentId={environmentId}
                      projectId={projectId}
                      ownerKey={JSON.stringify([
                        environmentId,
                        composerDraftTarget,
                        relativePath,
                        entry.id,
                      ])}
                      kind={entry.kind}
                      rangeLabel={formatFileCommentRange(entry.startLine, entry.endLine)}
                      placeholder={ADD_TO_MESSAGE_PLACEHOLDER}
                      submitLabel={ADD_TO_MESSAGE_LABEL}
                      text={entry.text}
                      onCancel={() => removeAnnotationEntry(entry.id)}
                      onComment={(text) => submitAnnotationEntry(entry.id, text)}
                      onDelete={() => removeAnnotationEntry(entry.id)}
                    />
                  ))}
                </div>
              );
            }}
            className="min-h-full"
          />
        </Virtualizer>
      </div>
    </EditProvider>
  );
}

function selectRenderedContentOnSelectAll(event: ReactKeyboardEvent<HTMLElement>) {
  const mac = isMacPlatform(navigator.platform);
  const selectAll =
    event.key.toLowerCase() === "a" &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey;
  // React bubbles keys from portaled children (the image dialog) through this surface.
  if (
    !selectAll ||
    !(event.target instanceof Node) ||
    !event.currentTarget.contains(event.target)
  ) {
    return;
  }
  event.preventDefault();
  window.getSelection()?.selectAllChildren(event.currentTarget);
}

function RenderedMarkdownSurface({
  environmentId,
  cwd,
  relativePath,
  saveTarget,
  contents,
  threadRef,
  workspaceMutationId,
  readOnly,
  findRequestId,
  onCloseFind,
  onPendingChange,
}: Omit<
  EditableFileSurfaceProps,
  | "resolvedTheme"
  | "composerDraftTarget"
  | "revealLine"
  | "revealRequestId"
  | "wordWrap"
  | "onPostRender"
  | "onEditorChange"
> & {
  saveTarget: FileSaveTarget;
  threadRef: ScopedThreadRef;
  readOnly: boolean;
  workspaceMutationId: string | null;
  /** Counts up with each request to find; null while find is closed. */
  findRequestId: number | null;
  onCloseFind: () => void;
}) {
  useFileSaveSession(saveTarget, onPendingChange);
  const [content, setContent] = useState<HTMLDivElement | null>(null);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea className="min-h-0 flex-1" onKeyDown={selectRenderedContentOnSelectAll}>
        <MarkdownFindContext value={findRequestId !== null}>
          <div ref={setContent} data-file-find-text="">
            <FileMarkdownPreview
              text={contents}
              cwd={cwd}
              relativePath={relativePath}
              threadRef={threadRef}
              workspaceMutationId={workspaceMutationId}
              onTaskListChange={
                readOnly
                  ? undefined
                  : ({ markerOffset, checked }) => {
                      const currentContents =
                        getOptimisticProjectFileQueryData(
                          environmentId,
                          saveTarget.cwd,
                          saveTarget.relativePath,
                        )?.contents ?? contents;
                      const nextContents = setMarkdownTaskChecked(
                        currentContents,
                        markerOffset,
                        checked,
                      );
                      if (nextContents === currentContents) return;
                      setProjectFileQueryData(
                        environmentId,
                        saveTarget.cwd,
                        saveTarget.relativePath,
                        nextContents,
                      );
                      changeFileSaveSession(saveTarget, nextContents);
                    }
              }
            />
          </div>
        </MarkdownFindContext>
      </ScrollArea>
      {findRequestId !== null && content !== null ? (
        <MarkdownFileFind
          container={content}
          focusRequestId={findRequestId}
          onClose={onCloseFind}
        />
      ) : null}
    </div>
  );
}

function renderedToggleLabel(
  mode: "markdown" | "mermaid" | "html" | "table",
  rendered: boolean,
): string {
  if (mode === "mermaid") return rendered ? "Show Mermaid source" : "Show rendered diagram";
  if (mode === "markdown") return rendered ? "Show markdown source" : "Show rendered markdown";
  if (mode === "table") return rendered ? "Show source" : "Show table";
  return rendered ? "Show HTML source" : "Show rendered page";
}

function initialExplorerOpen(): boolean {
  try {
    return getLocalStorageItem(FILE_EXPLORER_STORAGE_KEY, Schema.Boolean) ?? true;
  } catch (error) {
    console.error(error);
    return true;
  }
}

export default function FilePreviewPanel({
  environmentId,
  cwd,
  projectName,
  projectId,
  relativePath: requestedPath,
  attachment,
  onAttachFile,
  threadRef,
  composerDraftTarget,
  keybindings,
  availableEditors,
  openInShortcutEnabled,
  revealLine,
  revealEndLine,
  revealRequestId,
  onOpenFile,
  onNavigateFolder,
  folderTrail,
  onPendingChange,
  selectedFilePending,
  workspaceMutationId,
  filesRoot,
  onChangeFilesRoot,
  onOpenFilesTab,
  folderPicker,
  fileTarget,
}: FilePreviewPanelProps) {
  const relativePath =
    attachment === undefined ? resolveFilePreviewPath(requestedPath, cwd) : requestedPath;
  const target = {
    cwd: fileTarget?.cwd ?? cwd,
    relativePath: relativePath === null ? null : (fileTarget?.relativePath ?? relativePath),
  };
  const outside = relativePath === null ? undefined : fileTarget?.outside;
  const draft = composerDraftTarget === null || typeof composerDraftTarget === "string";
  const resolvedTheme = useRenderedAppearance();
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? defaultWordWrap;
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);
  const remoteOpenState = useRemoteOpenState(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const previewAvailable = usePreviewAvailable(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, {
    reportFailure: false,
  });
  const isVideo = relativePath !== null && isWorkspaceVideoPreviewPath(relativePath);
  const isAudio =
    relativePath !== null &&
    !isVideo &&
    isWorkspaceAudioPreviewPath(relativePath) &&
    browserCanPlayAudio({ name: relativePath });
  const isImage = relativePath !== null && !isVideo && isWorkspaceImagePreviewPath(relativePath);
  const isMedia = isImage || isVideo || isAudio;
  const isPdf = relativePath !== null && isPdfPreviewFile(relativePath);
  const isDocument =
    relativePath !== null &&
    (binaryPreviewKind({ name: relativePath }) !== null ||
      officePreviewKind({ name: relativePath }) !== null ||
      isWorkspaceFontPreviewPath(relativePath));
  const isHtml = relativePath !== null && !isPdf && isBrowserPreviewFile(relativePath);
  const isHostFile =
    attachment !== undefined || (relativePath !== null && isHostPath(relativePath));
  const fileAccess = useFilesystemReadAccess(environmentId);
  const { canReadFiles } = fileAccess;
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const terminalActions = useThreadTerminalActions(threadRef);
  const file = useProjectFileQuery(
    environmentId,
    target.cwd,
    target.relativePath,
    attachment === undefined && relativePath !== null,
  );
  const [fileRefreshRevision, setFileRefreshRevision] = useState(0);
  const attemptedPath = file.readError?.resolvedPath ?? file.readError?.operationPath;
  // Folder links fail file reads; retain mutation refresh to detect conversion to files. Host folders own
  // roots; folderTrail keeps descendants.
  const breadcrumbPath = attachment !== undefined ? null : (relativePath ?? filesRoot ?? "");
  // Reset crumbs when a host trail reaches the workspace root and no longer passes through the current path.
  const breadcrumbTrail =
    breadcrumbPath === null ? null : retainedBreadcrumbTrail(folderTrail, breadcrumbPath);
  // A trail implies a folder before reads settle, preventing file-preview flashes while navigating up.
  const isFolder =
    attachment === undefined &&
    (relativePath === null ||
      file.isNotFile ||
      (folderTrail !== undefined && file.data === null && file.error === null));
  const hostFolderPath = isFolder && isHostFile ? relativePath : null;
  const treeRoot = hostFolderPath ?? filesRoot ?? cwd;
  const rootedTree = treeRoot !== cwd;
  const fileBrowserRef = useRef<FileBrowserPanelHandle>(null);
  const browseFolder = useAtomQueryRunner(filesystemEnvironment.browse, {
    reportFailure: false,
    reportDefect: false,
  });
  const resolveRoot = (input: string) =>
    resolveFilesRoot(input, {
      workspaceRoot: cwd,
      windows: serverConfig?.environment.platform.os === "windows",
      resolveFolder: async (partialPath, folderCwd) => {
        const result = await browseFolder({
          environmentId,
          input: { partialPath, cwd: folderCwd },
        });
        if (result._tag !== "Success") throw squashAtomCommandFailure(result);
        return { path: result.value.parentPath, realPath: result.value.realPath };
      },
    });
  const showRootError = (error: unknown) =>
    toastManager.add({
      type: "error",
      title: "Unable to open folder",
      description: error instanceof Error ? error.message : String(error),
    });
  // A slow lookup must not overwrite a root chosen after it.
  const [beginRootChange] = useState(latestRequest);
  const changeRoot = (input: string | null) => {
    if (!onChangeFilesRoot) return;
    const isLatest = beginRootChange();
    if (input === null) {
      onChangeFilesRoot(null);
      return;
    }
    resolveRoot(input).then(
      (root) => {
        if (root !== undefined && isLatest()) onChangeFilesRoot(root);
      },
      (error: unknown) => {
        if (isLatest()) showRootError(error);
      },
    );
  };
  const openFilesTabAt = (folder: string) => {
    resolveRoot(folder).then((root) => {
      if (root !== undefined) onOpenFilesTab(root);
    }, showRootError);
  };
  // The server marks the host files a workspace may edit: instruction files it loads, and grants.
  // A grant revoked elsewhere arrives through settings before this read refreshes.
  const hostEdit = hostEditState(
    file.data ?? {},
    serverConfig?.settings.outsideWorkspaceEditGrants,
    outside !== undefined,
  );
  const needsGrant = fileTarget ? outside !== undefined : isHostFile;
  const readOnlyHost = needsGrant && !hostEdit.writable;
  const canGrantEdit = file.data?.canGrantEdit === true || file.data?.editGrant !== undefined;
  // A chat-linked folder reads as a file until its read settles, and revealing a
  // folder selects it in its parent instead of opening it, so reveal waits.
  const revealsInFileManager =
    !isFolder &&
    (file.data !== null || file.error !== null) &&
    serverConfig?.shellRevealInFileManager === true;
  // Everything preview-related keys off previewPath; a folder has no preview.
  const previewPath = isFolder ? null : relativePath;
  const [explorerOpen, setExplorerOpen] = useState(initialExplorerOpen);
  const showExplorer = shouldShowFileExplorer({
    relativePath: previewPath,
    explorerOpen,
    attachmentOpen: attachment !== undefined,
  });
  const [renderMarkdownPreferred, setRenderMarkdownPreferred] = useLocalStorage(
    RENDER_MARKDOWN_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [renderBrowserFilePreferred, setRenderBrowserFilePreferred] = useLocalStorage(
    RENDER_BROWSER_FILE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  const [renderTablePreferred, setRenderTablePreferred] = useLocalStorage(
    RENDER_TABLE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  // Reveal ids restart at one per file; pair with the path so dismissal cannot swallow another file's reveal.
  const [handledReveal, setHandledReveal] = useState<{ path: string; requestId: number } | null>(
    null,
  );
  const breadcrumbRef = useRef<HTMLDivElement>(null);
  const isMarkdown = previewPath ? isMarkdownPreviewFile(previewPath) : false;
  const isMermaid = previewPath !== null && /\.(mmd|mermaid)$/i.test(previewPath);
  const [renderMermaidPreferred, setRenderMermaidPreferred] = useLocalStorage(
    "weave.renderMermaid",
    true,
    Schema.Boolean,
  );
  const tableDelimiter =
    previewPath && attachment === undefined ? filePreviewDelimiter({ name: previewPath }) : null;
  const revealHandled =
    revealLine === null ||
    (handledReveal?.path === relativePath && handledReveal.requestId === revealRequestId);
  const [fileFindPath, setFileFindPath] = useState<string | null>(null);
  if (fileFindPath !== null && fileFindPath !== previewPath) setFileFindPath(null);
  const [formattedFind, setFormattedFind] = useState<{ path: string; requestId: number } | null>(
    null,
  );
  if (formattedFind !== null && formattedFind.path !== previewPath) setFormattedFind(null);
  const showsFileText =
    previewPath !== null &&
    attachment === undefined &&
    file.data !== null &&
    !isMedia &&
    !isDocument &&
    !isPdf;
  const canFindFile = showsFileText && !file.data?.truncated;
  const sourceForFind = canFindFile && fileFindPath === previewPath;
  const renderMarkdown = isMarkdown && renderMarkdownPreferred && revealHandled && !sourceForFind;
  const renderMermaid = isMermaid && renderMermaidPreferred && revealHandled && !sourceForFind;
  const renderBrowserFile =
    isPdf || (isHtml && renderBrowserFilePreferred && revealHandled && !sourceForFind);
  const renderTable =
    tableDelimiter !== null && renderTablePreferred && revealHandled && !sourceForFind;
  const renderedMode = isMermaid
    ? ("mermaid" as const)
    : isMarkdown
      ? ("markdown" as const)
      : tableDelimiter
        ? ("table" as const)
        : isHtml
          ? ("html" as const)
          : null;
  const canToggleRendered =
    previewPath !== null && attachment === undefined && renderedMode !== null;
  const showsRawText =
    previewPath !== null &&
    file.data !== null &&
    !(isMarkdown && renderMarkdown) &&
    !renderMermaid &&
    !(tableDelimiter && renderTable) &&
    !renderBrowserFile &&
    !isDocument;
  const mayOpenEditor =
    previewPath !== null &&
    !readOnlyHost &&
    canWriteFiles &&
    file.error === null &&
    !file.data?.truncated &&
    !isMedia &&
    !isDocument &&
    !renderBrowserFile &&
    !renderMermaid &&
    !(isMarkdown && renderMarkdown) &&
    !(tableDelimiter && renderTable);
  const contentFocusRef = useRef<HTMLDivElement>(null);
  const fileEditorRef = useRef<FileEditor | null>(null);
  const fileFindScopeRef = useRef<HTMLDivElement>(null);
  const closeSourceFind = () => {
    fileFindScopeRef.current?.focus({ preventScroll: true });
    setFileFindPath(null);
    setFormattedFind(null);
  };
  const pendingFind = useRef<{ path: string; mode: "find" | "replace" } | null>(null);
  const sourceSearchRef = useRef<{ openSearch: (options: { mode: "find" }) => void } | null>(null);
  const requestFileFind = (mode: "find" | "replace" = "find") => {
    if (!canFindFile || !previewPath || (mode === "replace" && (!canWriteFiles || readOnlyHost)))
      return;
    if (renderMarkdown && mode === "find") {
      setFormattedFind({ path: previewPath, requestId: (formattedFind?.requestId ?? 0) + 1 });
      return;
    }
    if (fileEditorRef.current && mayOpenEditor) {
      openEditorFind(fileEditorRef.current, mode);
      return;
    }
    if (sourceSearchRef.current && sourceForFind) {
      sourceSearchRef.current.openSearch({ mode: "find" });
      return;
    }
    pendingFind.current = { path: previewPath, mode };
    setFileFindPath(previewPath);
  };
  const focusEditorFromContent = () => {
    const editor = fileEditorRef.current;
    if (!editor || document.activeElement !== contentFocusRef.current) return;
    // Without a caret the editor focuses with no selection, so no caret shows and typing
    // lands on whatever the browser selection held.
    const hasCaret = Boolean(editor.getViewState().selections?.length);
    editor.focus(
      hasCaret
        ? { preventScroll: true }
        : { preventScroll: true, lineNumber: revealLine ?? "first-visible" },
    );
  };
  const handleEditorChange = (editor: FileEditor | null) => {
    fileEditorRef.current = editor;
    const request = pendingFind.current;
    if (editor && request?.path === previewPath) {
      pendingFind.current = null;
      queueMicrotask(() => {
        if (fileEditorRef.current === editor) openEditorFind(editor, request.mode);
      });
      return;
    }
    focusEditorFromContent();
  };
  const handleEditorChangeStable = useStableCallback(handleEditorChange);
  const focusEditorOnTreeRowClickOrEnter = (event: {
    nativeEvent: Event;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.nativeEvent
      .composedPath()
      .find(
        (node): node is Element =>
          node instanceof Element && node.matches('[role="treeitem"][data-item-path]'),
      );
    const path = row?.getAttribute("data-item-path");
    if (!path || path.endsWith("/")) return;
    const file = workspacePathOf(rootedTree ? joinHostPath(treeRoot, path) : path, cwd);
    requestWorkspaceFocus({
      area: "document",
      selector: `[data-file-content-focus][data-file-path="${CSS.escape(file)}"]`,
    });
  };
  const rendered = isMermaid
    ? renderMermaid
    : isMarkdown
      ? renderMarkdown
      : tableDelimiter
        ? renderTable
        : renderBrowserFile;
  const setRenderedPreferred = isMermaid
    ? setRenderMermaidPreferred
    : isMarkdown
      ? setRenderMarkdownPreferred
      : tableDelimiter
        ? setRenderTablePreferred
        : setRenderBrowserFilePreferred;
  const canOpenInBrowser =
    canOperatePreview &&
    previewPath !== null &&
    attachment === undefined &&
    !isVideo &&
    previewAvailable &&
    isBrowserPreviewFile(previewPath);
  // Navigating up preserves the file tab; retain the trail's path spelling to find its folder tab.
  const navigateToFolder = (crumbPath: string) => {
    const path =
      breadcrumbTrail !== null && breadcrumbPathOf(breadcrumbTrail) === crumbPath
        ? breadcrumbTrail
        : crumbPath;
    onNavigateFolder(path, retainedBreadcrumbTrail(breadcrumbTrail ?? undefined, path), !isFolder);
  };
  const absolutePath =
    relativePath === null && attachment === undefined
      ? treeRoot
      : relativePath && attachment === undefined
        ? resolvePathLinkTarget(relativePath, cwd)
        : null;
  const showsLargeText =
    relativePath !== null &&
    absolutePath !== null &&
    file.data?.truncated === true &&
    !isDocument &&
    !draft &&
    !isMarkdown &&
    !isMermaid &&
    !isHtml;
  const downloadFile = useFileDownload(environmentId);
  const canSave =
    downloadFile !== null &&
    previewPath !== null &&
    attachment === undefined &&
    file.isFile &&
    !showsLargeText &&
    (isMedia || isPdf || (!isDocument && file.readError?.failure !== "binary_file"));
  const [vimStartFolder] = useVimStartFolder();
  const vimShell = vimShellSupport(serverConfig?.environment.platform);
  const vimDirectory =
    absolutePath === null
      ? null
      : resolveVimDirectory(absolutePath, filesRoot ?? cwd, isFolder, vimStartFolder);
  const vimTarget =
    absolutePath && vimDirectory && !attachment && canOperateTerminal
      ? { directory: vimDirectory, file: isFolder ? null : absolutePath }
      : null;
  const vimCommand =
    vimTarget && vimShell.supported
      ? fileVimCommand(vimTarget.directory, vimTarget.file, vimShell.windows)
      : null;
  const vimUnavailableReason =
    vimTarget === null
      ? null
      : !vimShell.supported
        ? vimShell.reason
        : vimShell.windows && vimCommand === null
          ? "This path cannot be passed safely to Vim on Windows"
          : null;
  const fileLink = useFileLinkState({
    environmentId,
    cwd,
    path: isFolder || absolutePath === null ? null : relativePath,
    line: revealLine ?? undefined,
    endLine: revealEndLine ?? undefined,
  });
  const headerActions = resolveFileHeaderActions({
    absolutePath,
    isFolder,
    isHostFile,
    openInSupported:
      vimCommand !== null ||
      vimUnavailableReason !== null ||
      shouldShowOpenInPicker({
        activeProjectName: projectName,
        activeThreadEnvironmentId: environmentId,
        primaryEnvironmentId,
        hostEnvironmentId,
        remoteOpenMode: remoteOpenState.mode,
      }),
    searchableText: file.data !== null && !isMedia && !isDocument && !isPdf,
    truncated: file.data?.truncated === true,
    fileLink: fileLink.state,
  });
  const hasFileTypeActions =
    headerActions.find !== null ||
    (canToggleRendered && renderedMode !== null) ||
    showsRawText ||
    (renderBrowserFile && isHtml) ||
    canOpenInBrowser;
  const explorerShown = explorerOpen && headerActions.explorer?.disabledReason === null;
  const { copyToClipboard: copyPath, isCopied: pathCopied } = useCopyToClipboard({
    target: "file path",
    onError: (error) =>
      toastManager.add({ type: "error", title: "Could not copy path", description: error.message }),
  });
  const openInVim = async () => {
    if (!vimCommand || !vimDirectory) return false;
    const launched = terminalActions.launchTerminal({
      freshSession: true,
      // Windows PowerShell and cmd have different directory-change syntax.
      ...(vimShell.supported && vimShell.windows
        ? { location: { cwd: vimDirectory, worktreePath: null } }
        : {}),
      place: (terminalId) => useRightPanelStore.getState().openTerminal(threadRef, terminalId),
    });
    if (!launched) return false;
    focusTerminal(threadRef, launched.terminalId);
    if ((await launched.result)._tag !== "Success") return false;
    return (
      (await terminalActions.writeToTerminal(launched.terminalId, vimCommand))?._tag === "Success"
    );
  };
  const onFilePostRender = useFileLineReveal(
    relativePath,
    revealLine,
    revealEndLine,
    revealRequestId,
  );
  // Mounting the file read under the workspace mutation id refetches it after each mutation.
  useAtomMount(
    canReadFiles &&
      attachment === undefined &&
      target.relativePath !== null &&
      // Skip mutation reads for media and documents; folders still detect conversion to files.
      (isFolder || (!isMedia && !isPdf && !isDocument)) &&
      !selectedFilePending
      ? revisionedQuery(
          getProjectFileQueryAtom(environmentId, target.cwd, target.relativePath),
          workspaceMutationId,
        )
      : NO_FILE_REVISION_ATOM,
  );

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- scrolls the breadcrumb DOM so the deepest and current crumbs are in view after commit
  useEffect(() => {
    const crumbs = breadcrumbRef.current?.querySelectorAll<HTMLElement>("[data-file-crumb]");
    // Show the deepest crumb when it fits, but never at the cost of the current one.
    crumbs?.[crumbs.length - 1]?.scrollIntoView({ block: "nearest", inline: "end" });
    breadcrumbRef.current
      ?.querySelector<HTMLElement>("[data-current-file-crumb='true']")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new path or trail re-renders the crumbs, so the current one scrolls back into view.
  }, [breadcrumbPath, breadcrumbTrail]);

  const toggleExplorer = () => {
    setExplorerOpen((current) => {
      const next = !current;
      try {
        setLocalStorageItem(FILE_EXPLORER_STORAGE_KEY, next, Schema.Boolean);
      } catch (error) {
        console.error(error);
      }
      return next;
    });
  };

  const handleOpenInBrowser = () => {
    if (!canReadFiles || !canOperatePreview || !absolutePath || !environmentHttpBaseUrl) return;
    void (async () => {
      const result = await openFileInPreview({
        threadRef,
        filePath: absolutePath,
        workspaceRoot: cwd,
        draft,
        httpBaseUrl: environmentHttpBaseUrl,
        createAssetUrl,
        openPreview,
      });
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) {
        return;
      }
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to open file in browser",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    })();
  };

  if (attachment === undefined && !canReadFiles) {
    if (fileAccess.isPending) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Checking file access...
        </div>
      );
    }
    return (
      <div className="p-4 text-sm text-muted-foreground">
        {fileAccess.error ?? "This connection cannot read host files."}
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      ref={fileFindScopeRef}
      data-file-find-scope=""
      tabIndex={showsFileText ? -1 : undefined}
      data-workspace-focus-default={showsFileText && !mayOpenEditor ? "" : undefined}
      data-file-content-focus={showsFileText && !mayOpenEditor ? "" : undefined}
      data-file-path={showsFileText ? (relativePath ?? undefined) : undefined}
      onClick={(event) => {
        // The editor's find Close button focuses the editor; rest where Escape leaves it instead.
        // Read-only find stays open on that button and keeps focus on its scrollable view.
        if (!mayOpenEditor) return;
        const path = event.nativeEvent.composedPath();
        if (
          path.includes(event.currentTarget) &&
          path.some((node) => node instanceof Element && node.matches("[data-search-close]"))
        )
          event.currentTarget.focus({ preventScroll: true });
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          event.defaultPrevented &&
          event.nativeEvent
            .composedPath()
            .some(
              (node) =>
                node instanceof HTMLInputElement && node.matches("[data-search], [data-replace]"),
            )
        ) {
          // Restore focus outside the editor so a second Escape can reach the tile.
          event.currentTarget.focus({ preventScroll: true });
        }
      }}
      onKeyDownCapture={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        const path = event.nativeEvent.composedPath();
        if (!path.includes(event.currentTarget)) return;
        if (
          path.some((node) => node instanceof Element && node.matches("[data-file-browser-panel]"))
        )
          return;
        if (
          event.key === "Escape" &&
          ((sourceForFind && sourceSearchRef.current) || (renderMarkdown && formattedFind))
        ) {
          event.preventDefault();
          event.stopPropagation();
          closeSourceFind();
          return;
        }
        const mode = resolveSearchShortcut(event.nativeEvent);
        if (!canFindFile || (mode !== "find" && mode !== "replace")) return;
        if (mode === "replace" && (!canWriteFiles || readOnlyHost)) return;
        if (
          mayOpenEditor &&
          path.some((node) => node instanceof Element && node.matches("diffs-container"))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        requestFileFind(mode);
      }}
    >
      {breadcrumbPath !== null && breadcrumbTrail !== null ? (
        <div className={FILE_SURFACE_SUBHEADER_CLASS} data-surface-subheader>
          {folderPicker}
          <ScrollArea
            radius="none"
            ref={breadcrumbRef}
            hideScrollbars
            scrollFade
            className="min-w-0 flex-1"
            data-file-breadcrumbs
          >
            <div className="flex h-full w-max min-w-full items-center text-xs">
              <FileBreadcrumbs
                cwd={cwd}
                environmentId={environmentId}
                onNavigateFolder={navigateToFolder}
                onOpenFile={onOpenFile}
                projectName={projectName}
                relativePath={breadcrumbPath}
                trail={breadcrumbTrail}
                workspaceMutationId={workspaceMutationId}
              />
            </div>
          </ScrollArea>
          {needsGrant &&
          attachment === undefined &&
          target.relativePath !== null &&
          file.data !== null &&
          !isFolder &&
          (readOnlyHost || hostEdit.editGrant !== undefined) ? (
            <OutsideEditAccess
              environmentId={environmentId}
              cwd={target.cwd}
              relativePath={target.relativePath}
              editGrant={hostEdit.editGrant}
              canGrantEdit={canGrantEdit}
              outside={outside}
              onChange={file.refresh}
            />
          ) : null}
          {headerActions.openIn?.disabledReason === null && absolutePath ? (
            <OpenInPicker
              environmentId={environmentId}
              keybindings={keybindings}
              availableEditors={availableEditors}
              enableShortcut={openInShortcutEnabled}
              openInCwd={absolutePath}
              openInCwdIsFile={!isFolder && file.isFile}
              openInCwdIsFolder={isFolder}
              compact
              revealFileManager={revealsInFileManager}
              {...(vimCommand ? { onOpenInVim: openInVim } : {})}
              {...(vimUnavailableReason ? { vimUnavailableReason } : {})}
            />
          ) : headerActions.openIn ? (
            <FileSurfaceAction
              label={isFolder ? "Open folder in preferred editor" : "Open file in preferred editor"}
              disabledReason={headerActions.openIn.disabledReason}
              onPress={() => undefined}
            >
              <SquareArrowOutUpRightIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {canSave && previewPath !== null ? (
            <FileSurfaceAction label="Save file" onPress={() => downloadFile?.(cwd, previewPath)}>
              <DownloadIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {headerActions.copyPath && absolutePath ? (
            <FileSurfaceAction
              label={pathCopied ? "Copied path" : "Copy path"}
              onPress={() => void copyPath(absolutePath, undefined)}
            >
              {pathCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            </FileSurfaceAction>
          ) : null}
          <FileRemoteHeaderActions
            actions={headerActions.remote}
            provider={fileLink.provider}
            threadRef={threadRef}
          />
          {headerActions.explorer ? (
            <FileSurfaceAction
              label={explorerShown ? "Hide file explorer" : "Show file explorer"}
              pressed={explorerShown}
              disabledReason={headerActions.explorer.disabledReason}
              onPress={toggleExplorer}
            >
              <FolderTree className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          <FileRemoteHeaderActions
            actions={headerActions.remote}
            provider={fileLink.provider}
            threadRef={threadRef}
            overflow
          />
          {hasFileTypeActions ? (
            <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />
          ) : null}
          {headerActions.find ? (
            <FileSurfaceAction
              label="Find in file"
              disabledReason={headerActions.find.disabledReason}
              onPress={() => requestFileFind()}
            >
              <SearchIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {showsRawText ? (
            <FileSurfaceAction
              label={wordWrap ? "Disable word wrap" : "Enable word wrap"}
              pressed={wordWrap}
              onPress={() => setWordWrapOverride(!wordWrap)}
            >
              <WrapTextIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {canToggleRendered && renderedMode ? (
            <FileSurfaceAction
              label={renderedToggleLabel(renderedMode, rendered)}
              pressed={rendered}
              onPress={() => {
                const pressed = !rendered;
                setFileFindPath(null);
                setFormattedFind(null);
                pendingFind.current = null;
                setRenderedPreferred(pressed);
                setHandledReveal(
                  pressed && relativePath !== null
                    ? { path: relativePath, requestId: revealRequestId }
                    : null,
                );
              }}
            >
              {rendered ? (
                <Code2Icon className="size-3.5" />
              ) : renderedMode === "table" ? (
                <Table2Icon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </FileSurfaceAction>
          ) : null}
          {renderBrowserFile && isHtml ? (
            <FileSurfaceAction
              label="Reload page"
              onPress={() => setFileRefreshRevision((value) => value + 1)}
            >
              <RotateCwIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          {canOpenInBrowser ? (
            <FileSurfaceAction label="Open file in preview browser" onPress={handleOpenInBrowser}>
              <Globe2 className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
        </div>
      ) : null}
      {relativePath && !attachment && !readOnlyHost && !canWriteFiles && !fileAccess.isPending ? (
        <div className="shrink-0 border-b px-3 py-1.5 text-2xs text-muted-foreground">
          Read-only connection. Unsaved edits are kept until write access returns.
        </div>
      ) : null}
      {outside && readOnlyHost && file.data !== null && !isFolder ? (
        <OutsideProjectsNotice
          environmentId={environmentId}
          canGrantEdit={canGrantEdit}
          outside={outside}
        />
      ) : null}
      {previewPath &&
      attachment === undefined &&
      !isMedia &&
      !renderBrowserFile &&
      file.data?.truncated &&
      (draft || isMarkdown || isMermaid || isHtml) ? (
        <div className="shrink-0 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground">
          Preview limited to the first 1 MB of a {file.data.byteLength.toLocaleString()} byte file.
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className={cn("min-w-0 flex-1 flex-col overflow-hidden", previewPath ? "flex" : "hidden")}
        >
          {mayOpenEditor ? (
            // Panel focus lands here and passes to the editor once it attaches. sr-only keeps the
            // 1px box workspace focus needs, and clips it so clicks in the file never reach it.
            // The hand-off waits a microtask: workspace focus checks that focus stayed here.
            <div
              ref={contentFocusRef}
              tabIndex={-1}
              data-workspace-focus-default
              data-file-content-focus
              data-file-path={relativePath ?? undefined}
              aria-label="File contents"
              className="sr-only"
              onFocus={() => queueMicrotask(focusEditorFromContent)}
            />
          ) : null}
          {isFolder ? null : relativePath && attachment ? (
            <AttachmentFilePreview
              key={`${environmentId}:${attachment.id}`}
              name={attachment.name}
              mimeType={attachment.mimeType}
              sizeBytes={attachment.sizeBytes}
              asset={{ environmentId, attachmentId: attachment.id }}
              htmlRender={attachment.htmlRender === true}
              onAttachFile={onAttachFile}
              threadRef={threadRef}
            />
          ) : relativePath &&
            file.error &&
            file.data === null &&
            file.readError?.failure !== "binary_file" ? (
            // A missing image, PDF or video says so before any preview tries to load it.
            <div
              role="alert"
              className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-auto"
            >
              <div className="my-auto flex shrink-0 flex-col gap-3 px-6 py-6 text-center text-xs leading-relaxed">
                <p className="text-destructive">
                  {file.readError ? filePreviewReadErrorMessage(file.readError) : file.error}
                </p>
                {attemptedPath ? (
                  <p className="text-muted-foreground">
                    Attempted path
                    <code className="block break-all font-mono text-foreground select-all">
                      {attemptedPath}
                    </code>
                  </p>
                ) : null}
                {!isHostFile && !outside ? (
                  <p className="text-muted-foreground">
                    Workspace folder:{" "}
                    <code className="break-all font-mono select-all">
                      {file.readError?.cwd ?? cwd}
                    </code>
                    . Check the link's path or locate the file in Files.
                  </p>
                ) : null}
                {attachment === undefined && file.readError?.failure !== "path_not_file" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-center"
                    onClick={() =>
                      dispatchCommandPalette({
                        _tag: "OpenFilePicker",
                        // A host path names a file outside the project, so only its name is searched.
                        query: isHostFile
                          ? fileBasename(relativePath)
                          : relativePath.replace(/^(?:\.[\\/])+/, ""),
                        reveal: {
                          line: revealLine ?? undefined,
                          endLine: revealEndLine ?? undefined,
                        },
                      })
                    }
                  >
                    Find {fileBasename(relativePath)}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : relativePath && isVideo && absolutePath ? (
            <WorkspaceVideoPreview
              key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && isAudio && absolutePath ? (
            <WorkspaceAudioPreview
              key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && isImage && absolutePath ? (
            <WorkspaceImagePreview
              key={absolutePath}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              alt={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && renderBrowserFile && absolutePath ? (
            <WorkspaceBrowserPreview
              key={absolutePath}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              title={relativePath}
              workspaceMutationId={workspaceMutationId}
              refreshRevision={fileRefreshRevision}
            />
          ) : relativePath && absolutePath && showsLargeText ? (
            <WorkspaceLargeTextPreview
              key={`${absolutePath}:${renderTable}:${fileRefreshRevision}`}
              environmentId={environmentId}
              threadRef={threadRef}
              absolutePath={absolutePath}
              name={relativePath}
              delimiter={renderTable ? tableDelimiter : null}
              workspaceMutationId={workspaceMutationId}
              revealLine={revealLine}
              revealEndLine={revealEndLine}
              revealRequestId={revealRequestId}
              wordWrap={wordWrap}
            />
          ) : relativePath &&
            absolutePath &&
            (isDocument || file.readError?.failure === "binary_file") ? (
            <WorkspaceDocumentPreview
              key={`${environmentId}:${absolutePath}`}
              environmentId={environmentId}
              threadRef={threadRef}
              draft={draft}
              document={isDocument}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath.split(/[\\/]/).at(-1) || relativePath}
              workspaceMutationId={workspaceMutationId}
              refreshRevision={fileRefreshRevision}
            />
          ) : relativePath && file.data === null ? (
            <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
              <Spinner size="lg" />
            </div>
          ) : relativePath && file.data ? (
            sourceForFind && !mayOpenEditor ? (
              <SearchableSource
                key={relativePath}
                name={relativePath}
                text={file.data.contents}
                theme={resolvedTheme}
                wordWrap={wordWrap}
                searchRef={sourceSearchRef}
                onClose={closeSourceFind}
              />
            ) : renderMermaid ? (
              <Suspense fallback={<FileSurfaceLoading />}>
                <MermaidFilePreview text={file.data.contents} />
              </Suspense>
            ) : isMarkdown && renderMarkdown ? (
              <RenderedMarkdownSurface
                key={relativePath}
                environmentId={environmentId}
                cwd={cwd}
                relativePath={relativePath}
                saveTarget={{
                  environmentId,
                  cwd: target.cwd,
                  relativePath: target.relativePath ?? relativePath,
                }}
                threadRef={threadRef}
                contents={file.data.contents}
                workspaceMutationId={workspaceMutationId}
                readOnly={file.data.truncated || readOnlyHost || !canWriteFiles}
                findRequestId={formattedFind?.requestId ?? null}
                onCloseFind={closeSourceFind}
                onPendingChange={onPendingChange}
              />
            ) : tableDelimiter && renderTable ? (
              <DelimitedTablePreview
                key={relativePath}
                name={relativePath}
                text={file.data.contents}
                delimiter={tableDelimiter}
              />
            ) : file.data.truncated || readOnlyHost || !canWriteFiles ? (
              <SourceFilePreview
                name={relativePath}
                text={file.data.contents}
                cacheKey={projectFileCacheKey(cwd, relativePath, file.data.contents)}
                onPostRender={onFilePostRender}
                wordWrap={wordWrap}
              />
            ) : (
              <DiffWorkerPoolProvider>
                <EditableFileSurface
                  key={`${relativePath}:${resolvedTheme}`}
                  environmentId={environmentId}
                  projectId={projectId}
                  cwd={target.cwd}
                  relativePath={target.relativePath ?? relativePath}
                  composerDraftTarget={composerDraftTarget}
                  contents={file.data.contents}
                  resolvedTheme={resolvedTheme}
                  revealRequestId={revealRequestId}
                  wordWrap={wordWrap}
                  onPostRender={onFilePostRender}
                  onPendingChange={onPendingChange}
                  onEditorChange={handleEditorChangeStable}
                />
              </DiffWorkerPoolProvider>
            )
          ) : null}
        </div>
        {showExplorer ? (
          <FileExplorerPane resizable={Boolean(previewPath)}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {/* Outside the keyed tree, so a root change keeps focus on the bar's buttons. */}
              {onChangeFilesRoot ? (
                <FilesRootBar
                  treeRoot={treeRoot}
                  workspaceRoot={cwd}
                  outsideWorkspace={workspaceRelativeFilePath(treeRoot, cwd) === null}
                  onChangeRoot={changeRoot}
                  onOpenTabHere={() =>
                    openFilesTabAt(fileBrowserRef.current?.selectedFolder() ?? treeRoot)
                  }
                />
              ) : null}
              <div
                className="contents"
                onClick={focusEditorOnTreeRowClickOrEnter}
                onKeyDown={(event) => {
                  if (event.key === "Enter") focusEditorOnTreeRowClickOrEnter(event);
                }}
              >
                <FileBrowserPanel
                  ref={fileBrowserRef}
                  key={`${environmentId}:${treeRoot}`}
                  environmentId={environmentId}
                  cwd={treeRoot}
                  projectName={rootedTree ? treeRoot : projectName}
                  hostFolder={rootedTree}
                  selectedPath={
                    hostFolderPath === null
                      ? relativePath
                      : trailChildOf(hostFolderPath, breadcrumbTrail ?? hostFolderPath)
                  }
                  selectedPathRevealId={revealRequestId}
                  onOpenFile={(path) => onOpenFile(workspacePathOf(path, cwd))}
                  rootControls={{
                    workspaceRoot: cwd,
                    ...(onChangeFilesRoot ? { onChangeRoot: changeRoot } : {}),
                    onOpenFilesTab: openFilesTabAt,
                  }}
                  answersPanelFind={!previewPath}
                  workspaceMutationId={workspaceMutationId}
                  {...(previewPath && !isMedia && !isPdf
                    ? {
                        onRefreshSelectedFile: () => {
                          if (!isDocument) file.refresh();
                          setFileRefreshRevision((value) => value + 1);
                        },
                      }
                    : {})}
                />
              </div>
            </div>
          </FileExplorerPane>
        ) : null}
      </div>
    </div>
  );
}

const LargeTextViewer = lazy(() => import("./LargeTextViewer"));
export function WorkspaceLargeTextPreview(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  absolutePath: string;
  name: string;
  delimiter: "," | "\t" | null;
  workspaceMutationId: string | null;
  revealLine: number | null;
  revealEndLine?: number | null;
  revealRequestId: number;
  wordWrap: boolean;
}) {
  const resource = {
    _tag: "media-file",
    threadId: props.threadRef.threadId,
    path: props.absolutePath,
    disposition: "attachment",
  } as const;
  const copyContents = useRef<(() => Promise<string>) | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: props.name });
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const showError = (cause: unknown) => {
    toastManager.add({
      type: "error",
      title: "Could not read file",
      description: cause instanceof Error ? cause.message : "Try again.",
    });
  };
  // Each workspace mutation re-mints the URL, so an edited file loads its new bytes.
  const assetUrl = useAssetUrlState(
    props.environmentId,
    resource,
    props.workspaceMutationId ?? undefined,
  );
  const refreshAssetUrl = useAssetUrlRefresh(props.environmentId, resource);
  const contentRevision = JSON.stringify([
    props.environmentId,
    resource,
    assetUrl._tag === "Success" ? (assetUrl.fileRevision ?? props.workspaceMutationId) : null,
    revision,
  ]);
  const [loaded, setLoaded] = useState<{ revision: string; url: string } | null>(null);
  if (assetUrl._tag === "Success" && loaded?.revision !== contentRevision) {
    setLoaded({ revision: contentRevision, url: assetUrl.url });
  }
  if (assetUrl._tag === "Failure")
    return (
      <FileSurfaceFailure
        message="Unable to load file preview."
        onRetry={() => {
          setRevision((value) => value + 1);
          void refreshAssetUrl().catch(showError);
        }}
      />
    );
  if (assetUrl._tag !== "Success" || loaded === null)
    return <div className="p-6 text-xs text-muted-foreground">Loading…</div>;
  const src = `${loaded.url}${loaded.url.includes("?") ? "&" : "?"}revision=${encodeURIComponent(loaded.revision)}`;
  return (
    <>
      <div className={FILE_SURFACE_SUBHEADER_CLASS}>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">Full file</span>
        <FileSurfaceAction
          label={isCopied ? "Copied" : "Copy contents"}
          onPress={() => {
            const copy = copyContents.current;
            if (!copy) return;
            void copy()
              .then((text) => copyToClipboard(text, undefined))
              .catch(showError);
          }}
        >
          {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
        </FileSurfaceAction>
        <FileSurfaceAction
          label={saving ? "Preparing file…" : "Save file"}
          disabled={saving}
          onPress={() => {
            setSaving(true);
            void (async () => {
              const url = await refreshAssetUrl();
              if (!url) throw new Error("Reconnect to the environment and try again.");
              await downloadSignedAsset(url, props.name.split(/[\\/]/).at(-1) || props.name);
            })()
              .catch(showError)
              .finally(() => setSaving(false));
          }}
        >
          <DownloadIcon className="size-3.5" />
        </FileSurfaceAction>
      </div>
      <Suspense fallback={<div className="p-6 text-xs text-muted-foreground">Loading…</div>}>
        <LargeTextViewer
          key={`${src}:${revision}`}
          name={props.name}
          copyContents={copyContents}
          onRetry={() => {
            void refreshAssetUrl()
              .then(() => setRevision((value) => value + 1))
              .catch(showError);
          }}
          src={src}
          delimiter={props.delimiter}
          revealLine={props.revealLine}
          revealEndLine={props.revealEndLine ?? null}
          revealRequestId={props.revealRequestId}
          wordWrap={props.wordWrap}
        />
      </Suspense>
    </>
  );
}
