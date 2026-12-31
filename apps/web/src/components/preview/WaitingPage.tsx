import {
  DROPDOWN_BROWSER_PROFILE_ID,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@weave/contracts";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { useAssetUrlIssuer } from "~/assets/assetUrls";
import { useBrowserDefaults } from "~/browser/browserDefaults";
import { nameOf, rememberShownFile, type ReturningPage } from "~/browser/returningPage";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { useClientSettingsHydrated } from "~/hooks/useSettings";
import { useThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { openPreviewSession } from "./openPreviewSession";
import { usePreviewSession } from "./usePreviewSession";

/** The page a tab waits for, or null when it has one or never had. */
export function useWaitingPage(
  threadRef: ScopedThreadRef,
  tabId: string | null | undefined,
): ReturningPage | null {
  usePreviewSession(threadRef);
  const state = useThreadPreviewState(threadRef);
  const page = useRightPanelStore((store) => {
    const surface = selectThreadRightPanelState(store.byThreadKey, threadRef).surfaces.find(
      ({ id }) => id === `browser:${tabId}`,
    );
    return surface?.kind === "preview" && surface.resourceId !== null ? surface.page : undefined;
  });
  if (!tabId || !page || state.sessions[tabId]) return null;
  // Until the server has answered, the page may still be open there.
  return state.listLoaded && state.serverEpoch === page.serverEpoch ? null : page;
}

/**
 * Stands where a page was before its server restarted, and opens it as soon as it can be seen. The
 * address is shown to the user only: never report or log it, also when opening fails.
 */
export function WaitingPage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId: PreviewSessionSnapshot["tabId"];
  readonly page: ReturningPage;
  readonly visible: boolean;
}) {
  const { threadRef, tabId, page, visible } = props;
  const { listLoaded, serverEpoch } = useThreadPreviewState(threadRef);
  const { profiles } = useBrowserDefaults();
  const settingsKnown = useClientSettingsHydrated();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const issueFileUrl = useAssetUrlIssuer(threadRef.environmentId);
  const [failedIn, setFailedIn] = useState<string | null>(null);
  const { profileId } = page;
  const profileIsGone =
    profileId !== undefined &&
    profileId !== DROPDOWN_BROWSER_PROFILE_ID &&
    !profiles.some((profile) => profile.id === profileId);

  const addressOf = async (file: ReturningPage["file"]) => {
    if (file === undefined) return page.url;
    const address = await issueFileUrl(file).catch(() => null);
    if (address !== null) rememberShownFile(address, file);
    return address;
  };
  const open = async (inProfile: { readonly profileId?: string }) => {
    const url = await addressOf(page.file);
    if (url === null) return false;
    const result = await openPreviewSession({
      openPreview,
      threadRef,
      url,
      restores: tabId,
      ...inProfile,
      ...(page.viewport === undefined ? {} : { viewport: page.viewport }),
      ...(page.zoomFactor === undefined ? {} : { zoomFactor: page.zoomFactor }),
      ...(page.colorScheme === undefined ? {} : { colorScheme: page.colorScheme }),
    });
    if (result._tag === "Failure") return false;
    // The page takes this tab's place in every window. An older server opens it as another tab.
    if (result.value.restores !== tabId)
      useRightPanelStore.getState().closeSurface(threadRef, `browser:${tabId}`);
    return true;
  };
  const retry = (inProfile: { readonly profileId?: string }) => {
    setFailedIn(null);
    void open(inProfile).then((opened) => setFailedIn(opened ? null : serverEpoch));
  };
  const sameProfile = profileId === undefined ? {} : { profileId };
  const openNow = useEffectEvent(() => open(sameProfile));
  const openIn = visible && listLoaded && settingsKnown && !profileIsGone ? serverEpoch : null;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- opens the page on its server once the tile is on screen
  useEffect(() => {
    if (openIn !== null) void openNow().then((opened) => setFailedIn(opened ? null : openIn));
  }, [openIn]);

  const failed = failedIn !== null && failedIn === serverEpoch;
  let note: string | null = null;
  let action: ReactNode = null;
  if (settingsKnown && profileIsGone) {
    note = "The browser profile it was open in no longer exists.";
    action = (
      <Button size="sm" onClick={() => retry({})}>
        Open in the default profile
      </Button>
    );
  } else if (failed) {
    note = `This ${page.file ? "file" : "page"} could not be opened.`;
    action = (
      <Button size="sm" onClick={() => retry(sameProfile)}>
        Try again
      </Button>
    );
  }
  return (
    <Empty data-waiting-page aria-busy={note === null}>
      {note === null ? (
        <EmptyMedia>
          <Spinner size="md" tone="muted" aria-hidden />
        </EmptyMedia>
      ) : null}
      <EmptyTitle>{page.title.trim() || nameOf(page)}</EmptyTitle>
      <EmptyDescription>
        <span className="line-clamp-2 break-all">{page.url}</span>
        {note === null ? null : <span className="mt-2 block">{note}</span>}
      </EmptyDescription>
      {action}
    </Empty>
  );
}
