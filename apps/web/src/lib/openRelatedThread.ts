import type { ThreadStructure } from "@weave/client-runtime/state/models";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, waitForThreadShell } from "../state/entities";
import { threadTitlesRead } from "../state/orchestration";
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
 * Opens `target` in `host`'s tiles unless it was deleted. A child `delegator` delegated opens as a
 * subagent under its task's title. The live shell leaves archived threads and idle children out,
 * so a thread missing from it is looked up by title, which only deleted threads lack. After any
 * wait, it opens only while `isCurrent` still holds.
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
    readonly title?: string;
    readonly isCurrent?: () => boolean;
  },
) {
  const isEnvironmentLive = () =>
    appAtomRegistry.get(environmentShell.stateValueAtom(target.environmentId)).status === "live";
  const shellOmitsChildren =
    appAtomRegistry.get(serverEnvironment.configValueAtom(target.environmentId))
      ?.shellThreadFamilies === true;
  // A just-launched child can reach a link before its shell syncs.
  if (!shellOmitsChildren && isEnvironmentLive() && readThreadShell(target) === null) {
    await waitForThreadShell(target, RELATED_THREAD_SHELL_WAIT_MS);
    if (options.isCurrent?.() === false) return;
  }
  const shell = readThreadShell(target);
  if (shell?.deletedAt != null) {
    toastManager.add({ type: "info", title: "This thread is no longer available" });
    return;
  }
  let storedTitle: string | undefined;
  if (shell === null && isEnvironmentLive()) {
    const titles = await runAtomCommand(appAtomRegistry, threadTitlesRead, {
      environmentId: target.environmentId,
      input: { threadIds: [target.threadId] },
    });
    if (options.isCurrent?.() === false) return;
    // A failed lookup proves nothing, so the tile opens and shows what the thread's route finds.
    if (titles._tag === "Success") {
      storedTitle = titles.value[target.threadId];
      if (storedTitle === undefined) {
        toastManager.add({ type: "info", title: "This thread is no longer available" });
        return;
      }
    }
  }
  const { delegator } = options;
  const agent = findSubagent(delegator.projection, delegator.environmentId, target);
  const title = agent?.title ?? storedTitle ?? options.title;
  openThreadInWorkspace(host, target, shell, {
    ...(options.subagent === true || agent !== undefined ? { relation: "subagent" } : {}),
    ...(title ? { title } : {}),
  });
}
