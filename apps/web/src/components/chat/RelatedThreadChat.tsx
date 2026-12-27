import type { ScopedThreadRef } from "@weave/contracts";

import {
  ARCHIVED_THREAD_FILE_MESSAGE,
  BesideThreadFileOpener,
  useOpenThreadFile,
} from "../../hooks/useOpenThreadFile";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadStatus,
} from "../../state/entities";
import { environmentConnected, useEnvironment } from "../../state/environments";
import ChatView from "../ChatView";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** A related thread's chat, or why a tile kept from an earlier session cannot show it. */
export function RelatedThreadChat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const openFile = useOpenThreadFile();
  // An archived thread has no shell either but still opens, so only the thread itself proves a
  // deletion: its status when that happens now, its data when it happened before a reload.
  const status = useThreadStatus(threadRef);
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const deleted = status === "deleted" || thread?.deletedAt != null;
  const known = useQuietThreadShell(threadRef) !== null;
  const environment = useEnvironment(environmentId);
  const reason = deleted
    ? "This thread was deleted."
    : known || environmentConnected(environment)
      ? null
      : environment === null
        ? "This thread is on a computer that is no longer added here."
        : `${environment.label} is not connected. The chat returns when it is.`;
  if (reason !== null) {
    return (
      <p role="status" className="p-3 text-xs text-muted-foreground">
        {reason}
      </p>
    );
  }
  return (
    <BesideThreadFileOpener
      value={(file) => {
        if (thread?.archivedAt != null) {
          toastManager.add(
            stackedThreadToast({ type: "error", title: ARCHIVED_THREAD_FILE_MESSAGE }),
          );
          return;
        }
        openFile(file);
      }}
    >
      <ChatView
        environmentId={environmentId}
        threadId={threadId}
        routeKind="server"
        reserveTitleBarControlInset={false}
      />
    </BesideThreadFileOpener>
  );
}
