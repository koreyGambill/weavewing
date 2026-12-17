import { earlierThreadFlags } from "@weave/client-runtime/state/thread-flags";
import type { ScopedThreadRef, ThreadFlagWaitingRow } from "@weave/contracts";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useThreadQuestionsWorkspace } from "../../state/threadQuestions";
import { Button } from "../ui/button";

/**
 * The flags a thread's full shell no longer lists, read from its workspace only once the user
 * asks, so none is lost to the shell's cap and no thread is read unasked. `groupId` keeps only
 * that goal's flags. `children` lists them; its `refresh` rereads them after a flag changes.
 */
export function EarlierFlags({
  thread,
  title,
  listed,
  groupId,
  className,
  children,
}: {
  readonly thread: ScopedThreadRef;
  readonly title: string;
  /** The thread's flags already on screen, which are never listed again. */
  readonly listed: ReadonlyArray<Pick<ThreadFlagWaitingRow, "ref">>;
  readonly groupId?: string;
  readonly className?: string;
  readonly children: (
    earlier: ReadonlyArray<ThreadFlagWaitingRow>,
    refresh: () => void,
  ) => ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const { workspace, error, refresh } = useThreadQuestionsWorkspace(thread, asked);
  const line = cn("px-1 text-xs text-muted-foreground", className);
  if (!asked)
    return (
      <div className={cn("flex items-center gap-2", line)}>
        <span className="min-w-0 flex-1 break-words">Older flags in {title}</span>
        <Button size="xs" variant="ghost" onClick={() => setAsked(true)}>
          Show
        </Button>
      </div>
    );
  if (workspace == null)
    return (
      <p role="status" className={line}>
        {error ?? "Loading…"}
      </p>
    );
  const flags = (workspace.flags ?? []).filter(
    (flag) => groupId === undefined || flag.targetGroupId === groupId,
  );
  const earlier = earlierThreadFlags(listed, flags);
  return earlier.length === 0 ? (
    <p role="status" className={line}>
      {groupId === undefined
        ? `No older flags in ${title}.`
        : `No older flags for this goal in ${title}.`}
    </p>
  ) : (
    children(earlier, refresh)
  );
}
