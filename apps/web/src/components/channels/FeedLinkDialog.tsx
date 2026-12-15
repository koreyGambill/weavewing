import {
  FEED_LINK_SHORTENED_NOTE,
  feedLinkPrompt,
  type FeedDestination,
} from "@weave/shared/feedLinkDestination";
import type { ScopedThreadRef } from "@weave/contracts";

import { useClientSettings } from "../../hooks/useSettings";
import {
  useOpenChangeRequestLink,
  usePullRequestPreviewTarget,
} from "../../lib/openPullRequestLink";

import { readLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

// The one way a Feed link leaves the app, reached only from Open in the dialog below.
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

/**
 * Names a Feed link's real destination and opens it only on the user's choice: outside the app,
 * or, for a pull request of a project in `thread`'s environment, beside that thread.
 */
export function FeedLinkDialog({
  destination,
  close,
  thread = null,
}: {
  destination: FeedDestination;
  close: () => void;
  /** The open thread, when the post came from its environment. */
  thread?: ScopedThreadRef | null;
}) {
  const { title, warning, shown, shortened } = feedLinkPrompt(destination);
  const openInApp = useClientSettings((settings) => settings.pullRequestLinksOpenInApp);
  const pullRequest = usePullRequestPreviewTarget(thread?.environmentId ?? null, destination.url);
  const openChangeRequest = useOpenChangeRequestLink(thread ?? undefined);
  // A warned address never opens inside the app, where its real host is out of view.
  const inWorkspace = openInApp && warning === null && pullRequest !== null;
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
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          {inWorkspace ? (
            <Button
              variant="outline"
              onClick={() => {
                close();
                openFeedLink(destination.url);
              }}
            >
              Open in browser
            </Button>
          ) : null}
          <Button
            onClick={(event) => {
              close();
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
