import { scopeThreadRef } from "@weave/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@weave/contracts";
import {
  agentThreadLabels,
  canAddThreadLabel,
  sidebarThreadLabels,
} from "@weave/client-runtime/state/sidebar-grouping";
import { useState } from "react";

import { useThreadShells } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/**
 * The labels threads can have: their own and those in use on others, by name. One that was offered
 * at first stays, even once no thread has it, so no row moves under the pointer.
 */
export function useThreadLabels(threadRefs: readonly ScopedThreadRef[]) {
  const threads = useThreadShells();
  const chosen = threads.filter((thread) =>
    threadRefs.some(
      (ref) => ref.threadId === thread.id && ref.environmentId === thread.environmentId,
    ),
  );
  const setTag = useOrchestrationCommand(threadEnvironment.setTag);
  const attached = chosen.flatMap((thread) => thread.tags ?? []);
  const inUse = [...attached, ...sidebarThreadLabels(threads)];
  const [offered] = useState(inUse);
  const [only, ...more] = chosen;
  const byAgents = only && more.length === 0 ? agentThreadLabels(only, threads) : [];
  return {
    canEdit:
      only !== undefined &&
      chosen.every(({ environmentId }) =>
        readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      ),
    canAdd: (label: string) => chosen.some((thread) => canAddThreadLabel(thread, label)),
    labels: [...new Set([...offered, ...inUse])]
      .sort((a, b) => a.localeCompare(b))
      .map((label) => ({
        label,
        isAttached:
          only !== undefined && chosen.every((thread) => thread.tags?.includes(label) === true),
        /** Some of several threads have it, so a choice gives it to the others. */
        isMixed: attached.includes(label) && chosen.some((thread) => !thread.tags?.includes(label)),
        /** Set when an agent put it on the one thread this is about. */
        agent: byAgents.find((entry) => entry.label === label),
      })),
    /** Answers whether every thread took the change. */
    setLabel: async (label: string, tagged: boolean) => {
      const results = await Promise.all(
        chosen
          .filter((thread) =>
            tagged ? canAddThreadLabel(thread, label) : thread.tags?.includes(label),
          )
          .map((thread) => scopeThreadRef(thread.environmentId, thread.id))
          .map(({ environmentId, threadId }) =>
            setTag({ environmentId, input: { threadId, tag: label, tagged } }),
          ),
      );
      return results.every((result) => result._tag === "Success");
    },
  };
}
