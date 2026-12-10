import {
  FEED_LINK_SHORTENED_NOTE,
  feedLinkPrompt,
  type FeedDestination,
} from "@weave/shared/feedLinkDestination";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

/** Names a post link's real destination and opens it only on Open. */
export function FeedLinkDialog({
  destination,
  close,
  open,
}: {
  destination: FeedDestination;
  close: () => void;
  open: (url: string) => void;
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
              open(destination.url);
            }}
          >
            Open
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
