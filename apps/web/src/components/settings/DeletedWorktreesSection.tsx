import { useAtomValue } from "@effect/atom-react";
import { distinctEnvironmentLabel } from "@weave/client-runtime/environment-labels";

import { formatBytes } from "../../lib/formatBytes";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { useClientSettings } from "../../hooks/useSettings";
import { formatFullTimestamp } from "../../timestampFormat";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow } from "./settingsLayout";

const removalsAtom = environmentAtomList("web-storage-cleanup-removals", (environmentId) =>
  serverEnvironment.storageCleanupRemovals({ environmentId, input: {} }),
);

/** Every worktree that automatic cleanup deleted, newest first, with where its work still is. */
export function DeletedWorktreesSection() {
  const { scope, connectedEnvironments } = useSettingsScope();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const supported = connectedEnvironments.filter(
    (environment) =>
      environment.serverConfig?.environment.capabilities.mergedWorktreeCleanup === true,
  );
  const lists = useAtomValue(
    removalsAtom(environmentIdsKey(supported.map(({ environmentId }) => environmentId))),
  );
  if (scope.kind === "project" || scope.kind === "checkout" || supported.length === 0) return null;
  const removals = supported
    .flatMap((environment, index) => {
      const list = lists[index];
      return list?._tag === "Success"
        ? list.value.map((removal) => ({ ...removal, environment }))
        : [];
    })
    .toSorted((left, right) => right.removedAt.localeCompare(left.removedAt));
  const failed = lists.some((list) => list._tag === "Failure");
  const loading = lists.some((list) => list._tag === "Initial");
  const partly = removals.filter((removal) => removal.remains !== null).length;
  const summary = failed
    ? "Could not load the list"
    : loading
      ? "Loading…"
      : removals.length === 0
        ? "None yet"
        : `${(removals.length - partly).toLocaleString()} deleted${partly > 0 ? `, ${partly.toLocaleString()} unfinished` : ""}`;
  return (
    <FoldedSettingsSection id="deleted-worktrees" title="Deleted worktrees" summary={summary}>
      {removals.length === 0 && (
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          {failed || loading ? summary : "Cleanup hasn't deleted a worktree."}
        </p>
      )}
      {removals.map((removal) => (
        <SettingsRow
          key={`${removal.environment.environmentId}:${removal.id}`}
          title={<span className="wrap-anywhere select-text">{removal.threadTitle}</span>}
          description={
            <span className="block space-y-2 wrap-anywhere select-text">
              <span className="block">
                {formatFullTimestamp(removal.removedAt, timestampFormat)}. {removal.reason}.
              </span>
              {removal.remains !== null && (
                <span className="block text-destructive">
                  {removal.remainsChecked ? "Partly deleted" : "Interrupted"}. The rest is at{" "}
                  <code>{removal.remains}</code>.{" "}
                  {removal.remainsChecked
                    ? "All its work is merged, so you can delete it by hand."
                    : "It wasn't checked, so look through it before you delete it."}
                </span>
              )}
              <span className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-l border-border/60 pl-3">
                {supported.length > 1 && (
                  <>
                    <span>Machine</span>
                    <span className="text-foreground/80">
                      {distinctEnvironmentLabel(removal.environment, connectedEnvironments)}
                    </span>
                  </>
                )}
                <span>Project</span>
                <code className="text-foreground/80">{removal.projectPath}</code>
                <span>Folder</span>
                <code className="text-foreground/80">{removal.path}</code>
                <span>Branch</span>
                <code className="text-foreground/80">{removal.branch}</code>
                <span>Commit</span>
                <code className="text-foreground/80">{removal.commit.slice(0, 12)}</code>
              </span>
              <span className="block">
                To get the work back, check out the branch or the commit in the project.
              </span>
            </span>
          }
          control={
            removal.bytes !== null && (
              <span className="text-xs text-muted-foreground">{formatBytes(removal.bytes)}</span>
            )
          }
        />
      ))}
    </FoldedSettingsSection>
  );
}
