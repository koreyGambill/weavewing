import type { ThreadStructure } from "@weave/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, waitForThreadShell } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { openThreadInWorkspace } from "./sideChatPane";

const RELATED_THREAD_SHELL_WAIT_MS = 1_000;

/** The delegated task in `projection`, a thread of `environmentId`, whose child is `thread`. */
export function findSubagent(
  projection: Pick<ThreadStructure, "subagents"> | null | undefined,
  environmentId: EnvironmentId,
  thread: ScopedThreadRef,
) {
  return projection?.subagents.find((candidate) =>
    thread.environmentId === environmentId
      ? candidate.childThreadId === thread.threadId
      : candidate.remoteChild?.environmentId === thread.environmentId &&
        candidate.remoteChild.threadId === thread.threadId,
  );
}

/**
 * Opens `target` in `host`'s tiles unless its shell says it was deleted. A child `delegator`
 * delegated opens as a subagent under its task's title, even when the shell omits it. After waiting
 * for an unsynced shell, it opens only while `isCurrent` still holds.
 */
export async function openRelatedThread(
  host: ScopedThreadRef,
  target: ScopedThreadRef,
  options: {
    readonly delegator: {
      readonly environmentId: EnvironmentId;
      readonly projection: Pick<ThreadStructure, "subagents"> | null | undefined;
    };
    readonly subagent?: boolean;
    readonly isCurrent?: () => boolean;
  },
) {
  const isEnvironmentLive = () =>
    appAtomRegistry.get(environmentShell.stateValueAtom(target.environmentId)).status === "live";
  // The shell can leave idle subagent children out, so absence is not deletion there: the route
  // decides from the thread's own detail.
  const shellOmitsChildren =
    appAtomRegistry.get(serverEnvironment.configValueAtom(target.environmentId))
      ?.shellThreadFamilies === true;
  // A just-launched child can reach a link before its shell syncs.
  if (!shellOmitsChildren && isEnvironmentLive() && readThreadShell(target) === null) {
    await waitForThreadShell(target, RELATED_THREAD_SHELL_WAIT_MS);
    if (options.isCurrent?.() === false) return;
  }
  const shell = readThreadShell(target);
  if (shell === null ? !shellOmitsChildren && isEnvironmentLive() : shell.deletedAt != null) {
    toastManager.add({ type: "info", title: "This thread is no longer available" });
    return;
  }
  const { delegator } = options;
  const agent = findSubagent(delegator.projection, delegator.environmentId, target);
  openThreadInWorkspace(host, target, shell, {
    subagent: options.subagent === true || agent !== undefined,
    ...(agent?.title ? { title: agent.title } : {}),
  });
}
