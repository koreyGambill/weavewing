import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@weave/client-runtime/environment";
import { threadKey } from "@weave/client-runtime/state/entities";
import type { ScopedThreadRef } from "@weave/contracts";

import { useProject, useThreadShell } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { ChatHeader } from "./ChatHeader";
import { ChatHeaderBar } from "./ChatHeaderBar";

const ignoreNewThread = () => {};

/**
 * Names the thread being opened over an empty tile, hiding the conversation it replaces. It stays
 * for the frame or two before the thread mounts, so it has no spinner or skeleton to flash.
 */
export function OpeningThreadCover({ threadRef }: { threadRef: ScopedThreadRef }) {
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  const shell = useThreadShell(threadRef);
  const thread = hidden ? null : shell;
  const project = useProject(
    thread === null ? null : scopeProjectRef(thread.environmentId, thread.projectId),
  );
  return (
    <div
      className="absolute inset-0 z-20 flex flex-col bg-background"
      data-opening-thread={threadRef.threadId}
    >
      <ChatHeaderBar tiled reserveTitleBarControlInset>
        {thread === null ? null : (
          <ChatHeader
            activeThreadEnvironmentId={threadRef.environmentId}
            activeThreadId={threadRef.threadId}
            activeThreadTitle={thread.title}
            activeThreadLinkOrigin={thread.linkOrigin?.label ?? null}
            activeThreadDelegateRole={thread.delegateRole}
            isServerThread
            activeProject={project}
            relationship={null}
            rightPanelOpen={false}
            onNewThreadInProject={ignoreNewThread}
          />
        )}
      </ChatHeaderBar>
      <div className="min-h-0 flex-1 py-0.75 wco:pt-0">
        <div className="workspace-tile-canvas relative h-full">
          <div className="workspace-tile-frame absolute inset-(--tile-inset) bg-background" />
        </div>
      </div>
    </div>
  );
}
