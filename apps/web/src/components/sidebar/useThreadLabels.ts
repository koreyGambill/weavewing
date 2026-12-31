import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@weave/contracts";
import {
  agentThreadLabels,
  sidebarThreadLabels,
} from "@weave/client-runtime/state/sidebar-grouping";
import { useState } from "react";

import { useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/**
 * The labels a thread can have: its own and those in use on other threads, by name. One that was
 * offered at first stays, even once no thread has it, so no row moves under the pointer.
 */
export function useThreadLabels(threadRef: ScopedThreadRef) {
  const thread = useThreadShell(threadRef);
  const threads = useThreadShells();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const setTag = useOrchestrationCommand(threadEnvironment.setTag);
  const attached = thread?.tags ?? [];
  const inUse = [...attached, ...sidebarThreadLabels(threads)];
  const [offered] = useState(inUse);
  const byAgents = thread ? agentThreadLabels(thread, threads) : [];
  return {
    thread,
    canEdit: canOperate && thread !== null,
    labels: [...new Set([...offered, ...inUse])]
      .sort((a, b) => a.localeCompare(b))
      .map((label) => ({
        label,
        isAttached: attached.includes(label),
        /** Set when an agent put it on this thread. */
        agent: byAgents.find((entry) => entry.label === label),
      })),
    setLabel: (label: string, tagged: boolean) =>
      setTag({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, tag: label, tagged },
      }),
  };
}
