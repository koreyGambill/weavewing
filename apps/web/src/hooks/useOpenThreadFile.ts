import { AuthFilesystemReadScope, type ScopedThreadRef } from "@weave/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { createContext } from "react";

import { getClientSettings } from "~/hooks/useSettings";
import { fileMetadataPath } from "~/hooks/useFileMetadata";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useRightPanelStore, type FileLineReveal } from "~/rightPanelStore";
import { readProject, readThreadShell } from "~/state/entities";
import { filesystemEnvironment } from "~/state/filesystem";
import { readEnvironmentScope, readPreparedConnection } from "~/state/session";
import { environmentThreadDetails } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";

export type ThreadFile = {
  readonly source: ScopedThreadRef;
  readonly path: string;
  readonly range?: FileLineReveal | undefined;
};

export const BesideThreadFileOpener = createContext<((file: ThreadFile) => void) | null>(null);
export const ARCHIVED_THREAD_FILE_MESSAGE = "Open the file after unarchiving the source thread.";

/**
 * Opens the file and gives its view the keyboard, so find searches the file. The editor inside
 * stays without it: it saves what is typed, and the user may go on writing a message.
 */
export function showThreadFile({ source, path, range }: ThreadFile) {
  useRightPanelStore
    .getState()
    .openFile(source, path, range, getClientSettings().linkTileDestination);
  requestWorkspaceFocus({
    area: "document",
    selector: `[data-file-find-scope][tabindex][data-file-path="${CSS.escape(path)}"]`,
  });
}

async function sourceThread(source: ScopedThreadRef) {
  const shell = readThreadShell(source);
  if (shell !== null) return shell;
  const atom = environmentThreadDetails.quietThreadAtom(source);
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom,
    predicate: (thread) => thread !== null,
    timeoutMs: 5_000,
  });
  return appAtomRegistry.get(atom)?.projection.thread ?? null;
}

export async function threadFileUnavailable({ source, path }: ThreadFile): Promise<string | null> {
  if (!readPreparedConnection(source.environmentId)) return "The source computer is offline.";
  if (!readEnvironmentScope(source.environmentId, AuthFilesystemReadScope))
    return "This connection cannot read files on the source computer.";
  const thread = await sourceThread(source);
  if (!thread || thread.deletedAt !== null) return "The source thread is unavailable.";
  if (thread.archivedAt !== null) return ARCHIVED_THREAD_FILE_MESSAGE;
  const project = readProject({ environmentId: source.environmentId, projectId: thread.projectId });
  if (!project) return "The source workspace is unavailable.";
  const targetPath = fileMetadataPath(path, thread.worktreePath ?? project.workspaceRoot);
  if (!targetPath) return "The file path is unavailable.";
  const query = filesystemEnvironment.getMetadata({
    environmentId: source.environmentId,
    input: { paths: [targetPath] },
  });
  const result = await executeAtomQuery(appAtomRegistry, query, {
    refresh: true,
    reportFailure: false,
    reportDefect: false,
  });
  return result._tag === "Success" && result.value.entries[0]?.kind === "file"
    ? null
    : "The file is no longer available in the source workspace.";
}

export function useOpenThreadFile() {
  const router = useRouter();
  const navigate = useNavigate();
  return (file: ThreadFile, leave?: () => void) => {
    const route = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    showThreadFile(file);
    if (
      route?.threadId === file.source.threadId &&
      route?.environmentId === file.source.environmentId
    )
      return;
    leave?.();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(file.source) });
  };
}
