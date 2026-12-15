import type { ScopedThreadRef } from "@weave/contracts";
import { FilesIcon } from "lucide-react";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { Button } from "../ui/button";
export function ThreadReviewsButton({ threadRef }: { threadRef: ScopedThreadRef }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Artifacts"
      onClick={() =>
        useThreadContextSidebarStore
          .getState()
          .show("links", { thread: threadRef, section: "links:artifacts" })
      }
    >
      <FilesIcon />
    </Button>
  );
}
