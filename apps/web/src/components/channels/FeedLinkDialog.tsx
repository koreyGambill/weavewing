import {
  FEED_LINK_SHORTENED_NOTE,
  feedLinkPrompt,
  type FeedDestination,
} from "@weave/shared/feedLinkDestination";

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

/** Names a Feed link's real destination and opens it outside the app only on Open. */
export function FeedLinkDialog({
  destination,
  close,
}: {
  destination: FeedDestination;
  close: () => void;
}) {
  const { title, warning, shown, shortened } = feedLinkPrompt(destination);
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
          <Button
            onClick={() => {
              close();
              openFeedLink(destination.url);
            }}
          >
            Open
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
