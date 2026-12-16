import { useAtomValue } from "@effect/atom-react";
import { threadFlagMarkInput } from "@weave/client-runtime/state/thread-flags";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { messageFollowUpsUpdate, useMessageFollowUpUpdate } from "../../state/messageFollowUps";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  threadFlagSource,
  useRevealFlagSource,
  useUpdateThreadFlag,
} from "./threadFlags-web-state";

/**
 * A flagged passage opened in Collaboration: the passage as it reads now, a way to it in its
 * thread, and the user's own actions. None of them sends anything or starts a turn.
 */
export function FlagDetail({
  thread,
  id,
  state,
  onChanged,
}: {
  readonly thread: ScopedThreadRef;
  readonly id: string;
  readonly state: "open" | "received" | "dismissed";
  /** After Got it, undo, dismiss or restore succeeds, for a list read apart from the shell. */
  readonly onChanged?: () => void;
}) {
  const readable = useEnvironmentScope(thread.environmentId, AuthOrchestrationReadScope);
  const source = useEnvironmentQuery(
    readable
      ? threadFlagSource({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId, id, acceptCopy: true },
        })
      : null,
  );
  const revealSource = useRevealFlagSource();
  const { canUpdate, submit } = useUpdateThreadFlag(thread);
  const saveMark = useMessageFollowUpUpdate();
  const canMark = useAtomValue(messageFollowUpsUpdate.permissionAtom(thread.environmentId));
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const data = source.data;
  // A copy has no place in the thread, so there is nothing to open or mark.
  const found = data !== null && "messageId" in data ? data : null;
  const act = async (action: "receive" | "unreceive" | "dismiss" | "restore") => {
    setBusy(true);
    if (await submit(action, id)) onChanged?.();
    setBusy(false);
  };
  const flagAction = (
    label: string,
    action: "receive" | "unreceive" | "dismiss" | "restore",
    variant: "default" | "ghost" = "ghost",
  ) => (
    <Button
      size="xs"
      variant={variant}
      disabled={!canUpdate || busy}
      onClick={() => void act(action)}
    >
      {label}
    </Button>
  );
  return (
    <div className="space-y-2">
      {data !== null ? (
        <div className="max-h-80 min-w-0 overflow-y-auto rounded-md border border-border bg-background px-2 py-1.5">
          <ChatMarkdown text={data.text} cwd={undefined} threadRef={thread} parseRawHtml={false} />
        </div>
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {source.error ?? (readable ? "Loading…" : "You can't read this thread.")}
        </p>
      )}
      {data !== null && found === null ? (
        <p className="text-xs text-muted-foreground">
          This passage isn't in the thread, so you're reading the copy saved when it was flagged.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-1.5">
        {found !== null ? (
          <Button size="xs" variant="contrast-outline" onClick={() => revealSource(thread, found)}>
            Open in thread
          </Button>
        ) : null}
        {data !== null ? (
          <Button size="xs" variant="ghost" onClick={() => copyToClipboard(data.text)}>
            {isCopied ? "Copied" : "Copy"}
          </Button>
        ) : null}
        {found !== null ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canMark || saved}
            onClick={async () => {
              const result = await saveMark(
                thread.environmentId,
                threadFlagMarkInput(thread.threadId, found),
              );
              if (result._tag !== "Success") return;
              setSaved(true);
              toastManager.add({ type: "success", title: "Saved to Marks" });
            }}
          >
            {saved ? "Saved to Marks" : "Save to Marks"}
          </Button>
        ) : null}
        {state === "dismissed"
          ? flagAction("Restore", "restore")
          : state === "received"
            ? flagAction("Undo Got it", "unreceive")
            : flagAction("Dismiss", "dismiss")}
        {state === "open" ? flagAction("Got it", "receive", "default") : null}
      </div>
    </div>
  );
}
