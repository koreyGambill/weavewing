import { Link } from "@tanstack/react-router";
import { SquarePenIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import type { NewThreadReadiness } from "../hooks/useStartNewThread";
import { Button, InlineButton } from "./ui/button";

const NOTICE: Partial<Record<NewThreadReadiness, string>> = {
  "read-only": "This connection can view threads but not start them.",
  "not-connected": "Connect a computer to start a thread.",
};

/** What somebody without threads can do: start one, or say why not. */
export function StartNewThread(props: {
  readonly readiness: NewThreadReadiness;
  readonly onStart: () => void;
  /** Offers a folder or repository of their own, as the quiet second way. */
  readonly offersFolder: boolean;
}) {
  const notice = NOTICE[props.readiness];
  if (props.readiness === "pending") return null;
  return (
    <div className="flex flex-col items-center gap-2">
      {notice === undefined ? (
        <Button size="sm" onClick={props.onStart}>
          <SquarePenIcon className="size-4" />
          Start new thread
        </Button>
      ) : (
        <p className="text-muted-foreground text-xs text-balance">{notice}</p>
      )}
      {props.readiness === "not-connected" ? (
        <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
          Connect a computer
        </Button>
      ) : null}
      {props.offersFolder && notice === undefined ? (
        <InlineButton tone="muted" onClick={() => openCommandPalette({ open: "add-project" })}>
          Open a folder or repository
        </InlineButton>
      ) : null}
    </div>
  );
}
