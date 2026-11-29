import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { useWorkspaceThreadHistory } from "./workspace-selection-store";
import type { WorkspaceThreadVisit } from "./workspace-tab-navigation";

export function useThreadHistoryMenu(
  threads: readonly EnvironmentThreadShell[],
  onSelect: (thread: EnvironmentThreadShell) => void,
  current?: WorkspaceThreadVisit,
): readonly Extract<AppBarMenuItem, { onPress: () => void }>[] {
  const history = useWorkspaceThreadHistory();
  return history.flatMap((visit) => {
    if (visit.environmentId === current?.environmentId && visit.threadId === current.threadId) {
      return [];
    }
    const thread = threads.find(
      (thread) =>
        thread.environmentId === visit.environmentId &&
        thread.id === visit.threadId &&
        thread.archivedAt === null,
    );
    return thread
      ? [
          {
            id: scopedThreadKey(thread.environmentId, thread.id),
            title: thread.title,
            onPress: () => onSelect(thread),
          },
        ]
      : [];
  });
}
