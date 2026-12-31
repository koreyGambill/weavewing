import { hasSeveralComputers } from "../../threads/threadListV2";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { useEffect, useState } from "react";

import { AppText } from "../../../components/ui/AppText";
import { FitSheet } from "../../../components/ui/FitSheet";
import { Sheet } from "../../../components/ui/Sheet";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { useProjects } from "../../../state/entities";
import { threadListEnvironmentsAtom } from "../../../state/presentation";
import { steadyNavigationThreadShellsAtom } from "../../../state/threads";
import { useSavedRemoteConnections } from "../../../state/use-remote-environment-registry";
import { useQueuedThreadKeys } from "../../../state/use-thread-outbox";
import { createInboxDismissal } from "../../inbox/inboxDismissal";
import { RecentThreadRow } from "../../threads/thread-list-v2-items";
import { useThreadRowProviderInstanceResolver } from "../../threads/thread-provider-instance";
import { useWorkspaceThreadHistory } from "./workspace-selection-store";
import { useSelectWorkspaceDetail } from "./useSelectWorkspaceDetail";

type RecentChat = Pick<EnvironmentThreadShell, "environmentId" | "id">;

function useRecentThreads(exclude?: RecentChat) {
  const history = useWorkspaceThreadHistory();
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  return history.flatMap((visit) => {
    if (visit.environmentId === exclude?.environmentId && visit.threadId === exclude.id) {
      return [];
    }
    const thread = threads.find(
      (thread) =>
        thread.environmentId === visit.environmentId &&
        thread.id === visit.threadId &&
        thread.archivedAt === null,
    );
    return thread ? [thread] : [];
  });
}

export function useRecentChats(
  options: {
    readonly exclude?: RecentChat;
    readonly onNavigate?: () => void;
  } = {},
) {
  const [open, setOpen] = useState(false);
  const selectDetail = useSelectWorkspaceDetail();
  const select = (thread: RecentChat) => {
    options.onNavigate?.();
    selectDetail({
      name: "Thread",
      params: { environmentId: thread.environmentId, threadId: thread.id },
    });
  };
  return {
    open: () => setOpen(true),
    select,
    sheet: open ? (
      <RecentChatsSheet
        exclude={options.exclude}
        onClose={(thread) => {
          setOpen(false);
          if (thread) select(thread);
        }}
      />
    ) : null,
  };
}

export function useForwardChat(onNavigate?: () => void) {
  const threads = useRecentThreads();
  const chat = threads[0];
  const recent = useRecentChats(onNavigate ? { onNavigate } : {});
  return {
    onPress: chat ? () => recent.select(chat) : undefined,
    onLongPress: chat ? recent.open : undefined,
    sheet: recent.sheet,
  };
}

function RecentChatsSheet(props: {
  readonly exclude: RecentChat | undefined;
  readonly onClose: (thread: RecentChat | null) => void;
}) {
  const threads = useRecentThreads(props.exclude);
  const projects = useProjects();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const { providersByEnvironmentId, machineByEnvironmentId } = useAtomValue(
    threadListEnvironmentsAtom,
  );
  const resolveProvider = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const queuedKeys = useQueuedThreadKeys();
  const [leavingTo, setLeavingTo] = useState<RecentChat | null>(null);
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the native sheet's dismissal fallback if its route unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const select = (thread: RecentChat) => {
    setLeavingTo(thread);
    dismissal.arm(() => props.onClose(thread));
  };

  return (
    <Sheet
      title="Recent chats"
      open={leavingTo === null}
      onClose={() => dismissal.complete(() => props.onClose(leavingTo))}
    >
      <FitSheet header={null} contentContainerClassName="pt-1">
        {threads.length === 0 ? (
          <AppText className="px-4 py-6 text-center text-sm text-foreground-muted">
            No other recent chats
          </AppText>
        ) : (
          threads.map((thread) => {
            const key = scopedThreadKey(thread.environmentId, thread.id);
            return (
              <RecentThreadRow
                key={key}
                thread={thread}
                project={
                  projects.find(
                    (project) =>
                      project.environmentId === thread.environmentId &&
                      project.id === thread.projectId,
                  ) ?? null
                }
                environmentLabel={
                  hasSeveralComputers(threads.map((recent) => ({ thread: recent })))
                    ? (savedConnectionsById[thread.environmentId]?.environmentLabel ?? null)
                    : null
                }
                environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
                providers={providersByEnvironmentId.get(thread.environmentId)}
                providerInstance={resolveProvider(thread)}
                queued={queuedKeys.has(key)}
                disabled={leavingTo !== null}
                onPress={() => select(thread)}
              />
            );
          })
        )}
      </FitSheet>
    </Sheet>
  );
}
