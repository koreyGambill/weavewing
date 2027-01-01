import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { createContext, use, useContext, useEffect, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { DeferEnvironmentQueries, useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { channelAlertSignalAtom } from "../state/channels";
import { threadWorkspaceGet } from "../state/threadWorkspace";
import {
  summarizeThreadTools,
  threadToolsAttention,
  type ThreadToolsAttentionTone,
} from "../threadContextSidebar";
import { useSelectedThreadRef } from "./threadToolsHost";

const SelectedToolSignals = createContext<{
  threadRef: ScopedThreadRef | null;
  signals: ReturnType<typeof summarizeThreadTools>;
} | null>(null);

function useWorkspaceToolSignals(threadRef: ScopedThreadRef | null) {
  const canRead = useEnvironmentScope(threadRef?.environmentId ?? null, AuthOrchestrationReadScope);
  const workspace = useEnvironmentQuery(
    threadRef && canRead
      ? threadWorkspaceGet({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  return summarizeThreadTools(workspace.data ?? null);
}

/** How many open views load this thread's workspace. */
const workspaceReadersAtom = Atom.family((threadKey: string | null) =>
  Atom.make(0).pipe(Atom.withLabel(`web-workspace-readers:${threadKey}`)),
);

/** For a view that loads a thread's workspace, so that `ToolCounts` may read it along. */
export function useShareThreadWorkspace(threadRef: ScopedThreadRef) {
  const registry = useContext(RegistryContext);
  const waits = useContext(DeferEnvironmentQueries);
  const readers = workspaceReadersAtom(scopedThreadKey(threadRef));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- counts this view among the open ones for the side panel's strip, which is not its parent
  useEffect(() => {
    if (waits) return;
    // The strip can mount later than this view, and must still find it counted.
    const release = registry.mount(readers);
    registry.update(readers, (count) => count + 1);
    return () => {
      registry.update(readers, (count) => count - 1);
      release();
    };
  }, [readers, registry, waits]);
}

/**
 * Counts of a thread beside the names of the views. They send no request of their own, and a count
 * that is only peeked at would miss data that arrives later, so they subscribe while a view loads it.
 */
export function ToolCounts({
  threadRef,
  children,
}: {
  threadRef: ScopedThreadRef | null;
  children: ReactNode;
}) {
  const readers = useAtomValue(
    workspaceReadersAtom(threadRef === null ? null : scopedThreadKey(threadRef)),
  );
  return <DeferEnvironmentQueries value={readers === 0}>{children}</DeferEnvironmentQueries>;
}

/** Shares the workspace already loaded for the collapsed sidebar's attention mark. */
export function SelectedToolSignalsHost({ children }: { children: ReactNode }) {
  const threadRef = useSelectedThreadRef();
  const signals = useWorkspaceToolSignals(threadRef);
  return <SelectedToolSignals value={{ threadRef, signals }}>{children}</SelectedToolSignals>;
}

export function useThreadToolSignals(threadRef: ScopedThreadRef | null) {
  const selected = use(SelectedToolSignals);
  const sameThread =
    selected !== null &&
    selected.threadRef?.threadId === threadRef?.threadId &&
    selected.threadRef?.environmentId === threadRef?.environmentId;
  const other = useWorkspaceToolSignals(sameThread ? null : threadRef);
  return sameThread ? selected.signals : other;
}
const attentionToneClass: Record<ThreadToolsAttentionTone, string> = {
  alert: "bg-destructive",
  question: "bg-primary",
  warn: "bg-warning",
  review: "bg-info",
  todo: "bg-muted-foreground",
};

/** What needs the user in the selected thread and Alerts, for the hidden sidebar's toggle. */
export function useThreadToolsAttention() {
  const signals = useThreadToolSignals(useSelectedThreadRef());
  const inbox = useAtomValue(channelAlertSignalAtom);
  return threadToolsAttention(signals, inbox);
}

export function ThreadToolsAttentionDot({ tone }: { tone: ThreadToolsAttentionTone }) {
  return (
    <span
      aria-hidden
      data-attention={tone}
      className={cn(
        "pointer-events-none absolute left-[calc(var(--workspace-titlebar-control-size)-0.375rem)] top-[calc(50%-var(--workspace-titlebar-control-size)/2+0.375rem)] size-2 rounded-full ring-2 ring-background",
        attentionToneClass[tone],
      )}
    />
  );
}
