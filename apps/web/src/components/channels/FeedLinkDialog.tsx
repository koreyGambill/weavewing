import {
  FEED_LINK_SHORTENED_NOTE,
  canRememberFeedHost,
  feedLinkPrompt,
  type FeedDestination,
  opensDirectly,
} from "@weave/shared/feedLinkDestination";
import type { ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";

import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import {
  openProjectPullRequest,
  useOpenChangeRequestLink,
  usePullRequestPreviewTarget,
} from "../../lib/openPullRequestLink";

import { readLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

// The one way a Feed link leaves the app, reached only by the user's own choice below.
function openFeedLink(url: string) {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: "Could not open link",
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    });
}

/** The click or key press that followed a link; with Ctrl, Cmd or the middle button it leaves the app. */
export type FollowEvent = Pick<MouseEvent, "metaKey" | "ctrlKey"> & { readonly button?: number };

/**
 * Follows links from text a stranger may have written. It asks first, unless the user chose to open
 * that host directly. `thread` is the open thread, when the text came from its environment.
 */
export function useFeedLink(thread: ScopedThreadRef | null = null) {
  const [asked, setAsked] = useState<FeedDestination | null>(null);
  const follow = (destination: FeedDestination | null, event: FollowEvent) => {
    const settings = getClientSettings();
    if (destination === null || !opensDirectly(destination, settings.linkHostsOpenedDirectly)) {
      setAsked(destination);
      return;
    }
    const { url } = destination;
    if (thread === null || !openProjectPullRequest(thread, event, url)) openFeedLink(url);
  };
  const question = asked ? (
    <FeedLinkDialog destination={asked} close={() => setAsked(null)} thread={thread} />
  ) : null;
  return { follow, question };
}

/**
 * Names a Feed link's real destination and opens it only on the user's choice: outside the app,
 * or, for a pull request of a project in `thread`'s environment, beside that thread.
 */
function FeedLinkDialog({
  destination,
  close,
  thread,
}: {
  destination: FeedDestination;
  close: () => void;
  thread: ScopedThreadRef | null;
}) {
  const { title, warning, shown, shortened } = feedLinkPrompt(destination);
  const openInApp = useClientSettings((settings) => settings.pullRequestLinksOpenInApp);
  const pullRequest = usePullRequestPreviewTarget(thread?.environmentId ?? null, destination.url);
  const openChangeRequest = useOpenChangeRequestLink(thread ?? undefined);
  // A warned address never opens inside the app, where its real host is out of view.
  const inWorkspace = openInApp && warning === null && pullRequest !== null;
  const [remember, setRemember] = useState(false);
  const finish = () => {
    close();
    const { linkHostsOpenedDirectly: hosts } = getClientSettings();
    if (remember && !hosts.includes(destination.host))
      void updateClientSettings({ linkHostsOpenedDirectly: [...hosts, destination.host] });
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogPopup variant="default">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {warning ? <span className="mb-2 block text-warning-foreground">{warning}</span> : null}
            <span className="block font-mono text-xs break-all">{shown}</span>
            {shortened ? <span className="mt-2 block">{FEED_LINK_SHORTENED_NOTE}</span> : null}
          </DialogDescription>
          {canRememberFeedHost(destination) ? (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <Checkbox checked={remember} onCheckedChange={setRemember} />
              <span className="min-w-0 wrap-anywhere">
                Don&apos;t ask again for {destination.host}
              </span>
            </label>
          ) : null}
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          {inWorkspace ? (
            <Button
              variant="outline"
              onClick={() => {
                finish();
                openFeedLink(destination.url);
              }}
            >
              Open in browser
            </Button>
          ) : null}
          <Button
            onClick={(event) => {
              finish();
              if (!inWorkspace || !openChangeRequest(event, destination.url)) {
                openFeedLink(destination.url);
              }
            }}
          >
            {inWorkspace ? "Open in workspace" : "Open"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
