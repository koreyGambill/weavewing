import { getClientSettings } from "~/hooks/useSettings";
import type {
  AssetCreateUrlResult,
  AssetResource,
  EnvironmentId,
  PreviewOpenInput,
  PreviewSessionSnapshot,
  ScopedThreadRef,
} from "@weave/contracts";
import { mediaFileReference } from "@weave/client-runtime/media-reference";
import { type AtomCommandResult, mapAtomCommandResult } from "@weave/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { isPreviewAvailableFor, previewRuntimeFor } from "~/browser/previewRuntime";
import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  rememberPreviewUrl,
  setActivePreviewTab,
  updatePreviewServerSnapshot,
} from "~/previewStateStore";
import {
  rightPanelHostRef,
  selectSelectedRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";

import { newTabProfileId, resolveBrowserDefaults } from "./browserDefaults";
import { rememberShownFile } from "./returningPage";

export const isBrowserPreviewFile = (path: string): boolean =>
  /\.(?:html?|pdf)$/i.test(path.split(/[?#]/, 1)[0] ?? "");

export class BrowserPreviewUnavailableError extends Schema.TaggedError<BrowserPreviewUnavailableError>()(
  "BrowserPreviewUnavailableError",
  { message: Schema.String },
) {}

export class BrowserSettingsReadError extends Schema.TaggedError<BrowserSettingsReadError>()(
  "BrowserSettingsReadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Saved browser settings could not be loaded.";
  }
}

export const isBrowserSettingsReadError = Schema.is(BrowserSettingsReadError);

export type OpenPreviewMutation<E = unknown> = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: PreviewOpenInput;
}) => Promise<AtomCommandResult<PreviewSessionSnapshot, E>>;

/**
 * Brings forward the thread's open tab that shows `url`, in the tile where it stands. A tab that
 * has moved on to another page, or that an agent drives, is left alone. False when there is none.
 */
export function showOpenPreviewTab(
  threadRef: ScopedThreadRef,
  url: string,
  profileId: PreviewOpenInput["profileId"],
): boolean {
  const target = URL.parse(url)?.href;
  const panels = useRightPanelStore.getState();
  const { surfaces } = selectThreadRightPanelState(panels.byThreadKey, threadRef);
  const tab = Object.values(readThreadPreviewState(threadRef).sessions).find(
    ({ tabId, navStatus, automationOwner, ...session }) =>
      target !== undefined &&
      (navStatus._tag === "Loading" || navStatus._tag === "Success") &&
      URL.parse(navStatus.url)?.href === target &&
      automationOwner === undefined &&
      (session.profileId === undefined || session.profileId === profileId) &&
      surfaces.some((surface) => surface.id === `browser:${tabId}`),
  );
  if (!tab) return false;
  setActivePreviewTab(threadRef, tab.tabId);
  panels.activateSurface(threadRef, `browser:${tab.tabId}`);
  return true;
}

export async function openUrlInPreview<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly url: string;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly profileId?: PreviewOpenInput["profileId"];
  readonly background?: boolean;
  /** Opens another tab even when one already shows the address, as a page's own link asks for. */
  readonly newTab?: boolean;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  // Read before any await: a side chat pane that unmounts meanwhile drops its host mapping.
  const threadRef = rightPanelHostRef(input.threadRef);
  const defaults = await resolveBrowserDefaults().catch(
    (cause: unknown) => new BrowserSettingsReadError({ cause }),
  );
  if (isBrowserSettingsReadError(defaults)) {
    return AsyncResult.failure(Cause.fail(defaults));
  }
  const profileId = input.profileId ?? newTabProfileId(threadRef.threadId, defaults);
  if (!input.background && !input.newTab && showOpenPreviewTab(threadRef, input.url, profileId)) {
    rememberPreviewUrl(threadRef, input.url);
    return AsyncResult.success(undefined);
  }
  const runtime = previewRuntimeFor(threadRef.environmentId);
  const previousActiveTabId = readThreadPreviewState(threadRef).activeTabId;
  // The server changes the active tab, not panel selection; selection changes come from the user.
  const selectedSurface = () =>
    selectSelectedRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef)?.id ??
    null;
  const surfaceBeforeOpen = selectedSurface();
  const result = await input.openPreview({
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      url: input.url,
      viewport: defaults.viewport,
      profileId,
      ...(runtime === undefined
        ? {}
        : { runtime, zoomFactor: defaults.zoomFactor, colorScheme: defaults.appearance }),
    },
  });
  return mapAtomCommandResult(result, (snapshot) => {
    rememberPreviewUrl(threadRef, input.url);
    if (input.background) {
      updatePreviewServerSnapshot(threadRef, snapshot);
      // Restore focus unless the user picked a tab while opening this one.
      if (
        previousActiveTabId &&
        readThreadPreviewState(threadRef).activeTabId === snapshot.tabId &&
        selectedSurface() === surfaceBeforeOpen
      ) {
        setActivePreviewTab(threadRef, previousActiveTabId);
      }
      return;
    }
    applyPreviewServerSnapshot(threadRef, snapshot);
    useRightPanelStore.getState().openBrowser(threadRef, snapshot.tabId, {
      destination: getClientSettings().linkTileDestination,
    });
  });
}

export async function openFileInPreview<AssetError, PreviewError>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly filePath: string;
  readonly workspaceRoot: string | undefined;
  /** The server knows no such thread, as in the drop-down, so the file is named by its folder. */
  readonly draft?: boolean;
  readonly httpBaseUrl: string;
  readonly createAssetUrl: (input: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly resource: AssetResource };
  }) => Promise<AtomCommandResult<AssetCreateUrlResult, AssetError>>;
  readonly openPreview: OpenPreviewMutation<PreviewError>;
}): Promise<
  AtomCommandResult<
    void,
    AssetError | PreviewError | BrowserPreviewUnavailableError | BrowserSettingsReadError
  >
> {
  if (!isPreviewAvailableFor(input.threadRef.environmentId)) {
    return AsyncResult.failure(
      Cause.fail(
        new BrowserPreviewUnavailableError({
          message: "The integrated browser is unavailable in this runtime.",
        }),
      ),
    );
  }
  const hostRef = rightPanelHostRef(input.threadRef);
  const { relativePath } = mediaFileReference(input.filePath, input.workspaceRoot);
  const resource: AssetResource =
    input.draft && input.workspaceRoot !== undefined
      ? {
          _tag: "draft-workspace-file",
          cwd: input.workspaceRoot,
          // Only a path inside the folder lets a page load the files beside it.
          path: relativePath ?? input.filePath,
        }
      : {
          _tag: relativePath === undefined ? "media-file" : "workspace-file",
          threadId: input.threadRef.threadId,
          path: input.filePath,
        };
  const assetResult = await input.createAssetUrl({
    environmentId: input.threadRef.environmentId,
    input: { resource },
  });
  if (assetResult._tag === "Failure") {
    return AsyncResult.failure(assetResult.cause);
  }
  const assetUrl = resolveAssetUrl(input.httpBaseUrl, assetResult.value.relativeUrl);
  if (assetUrl === null) {
    return AsyncResult.failure(
      Cause.die(new Error("The environment returned an invalid asset URL.")),
    );
  }
  rememberShownFile(assetUrl, resource);
  return openUrlInPreview({
    threadRef: hostRef,
    url: assetUrl,
    openPreview: input.openPreview,
  });
}
