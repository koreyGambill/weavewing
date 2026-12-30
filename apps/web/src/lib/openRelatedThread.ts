import { learnHome, livesElsewhere } from "../profiles/profiles";
import type { ThreadStructure } from "@weave/client-runtime/state/models";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import { resolveListedAncestorThreadRef } from "@weave/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";

import { toastManager } from "../components/ui/toast";
import { rightPanelHostRef } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell, readThreadShells, waitForThreadShell } from "../state/entities";
import { threadTitlesRead } from "../state/orchestration";
import { serverEnvironment } from "../state/server";
import { readThreadRelatives } from "./threadRelatives";
import { environmentShell } from "../state/shell";
import { makeRoomBesideSideArea } from "../toolSidebarStore";
import { openThreadInWorkspace, resolveThreadOpenRoute } from "./sideChatPane";

const RELATED_THREAD_SHELL_WAIT_MS = 1_000;
/** Counts openings, so one that waited for a lookup gives way to any later click. */
let latestOpening = 0;

/** The delegated task in `projection`, a thread of `environmentId`, whose child is `thread`. */
export function findSubagent(
  projection: Pick<ThreadStructure, "subagents"> | null | undefined,
  environmentId: EnvironmentId,
  thread: ScopedThreadRef,
) {
  return projection?.subagents.find(
    ({ childThreadId, remoteChild }) =>
      (thread.environmentId === environmentId && childThreadId === thread.threadId) ||
      (remoteChild?.environmentId === thread.environmentId &&
        remoteChild.threadId === thread.threadId),
  );
}

interface Delegator {
  readonly environmentId: EnvironmentId;
  readonly projection: Pick<ThreadStructure, "subagents"> | null | undefined;
}

/**
 * Whether a link to `target` opens beside the chat of `from` rather than in its place: the chat's
 * own thread, a child `delegator` delegated, or a subagent, delegated task or side chat the sidebar
 * shows under the same thread as the chat.
 */
export function opensBeside(
  from: ScopedThreadRef,
  target: ScopedThreadRef,
  delegator: Delegator,
  /** Threads the shell leaves out, such as finished helpers of helpers. */
  relatives: ReturnType<typeof readThreadShells> = [],
): boolean {
  const host = rightPanelHostRef(from);
  if (scopedThreadKey(host) === scopedThreadKey(target)) return true;
  if (findSubagent(delegator.projection, delegator.environmentId, target)) return true;
  const threads = [...readThreadShells(), ...relatives];
  const home = scopedThreadKey(resolveListedAncestorThreadRef(target, threads));
  return (
    home !== scopedThreadKey(target) &&
    home === scopedThreadKey(resolveListedAncestorThreadRef(host, threads))
  );
}

/**
 * Opens `target`, unless it was deleted, in `host`'s tiles when it {@link opensBeside} or `beside`
 * asks for it. Any other goes through `go`, the one way a link leaves the thread
 * on screen. The shell omits archived threads and idle children, so those are looked up by title.
 */
export async function openRelatedThread(
  host: ScopedThreadRef,
  target: ScopedThreadRef,
  options: {
    readonly delegator: Delegator;
    readonly subagent?: boolean;
    readonly title?: string;
    readonly beside?: boolean;
    readonly go: (thread: ScopedThreadRef) => void;
    readonly isCurrent?: () => boolean;
  },
) {
  const opening = ++latestOpening;
  const isCurrent = () => opening === latestOpening && options.isCurrent?.() !== false;
  const isEnvironmentLive = () =>
    appAtomRegistry.get(environmentShell.stateValueAtom(target.environmentId)).status === "live";
  const shellOmitsChildren =
    appAtomRegistry.get(serverEnvironment.configValueAtom(target.environmentId))
      ?.shellThreadFamilies === true;
  // A just-launched child can reach a link before its shell syncs.
  if (!shellOmitsChildren && isEnvironmentLive() && readThreadShell(target) === null) {
    await waitForThreadShell(target, RELATED_THREAD_SHELL_WAIT_MS);
    if (!isCurrent()) return;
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
    if (!isCurrent()) return;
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
  await learnHome(target);
  if (!isCurrent()) return;
  // A thread of another profile never opens beside this one: `go` asks whether to switch.
  const elsewhere = livesElsewhere(target);
  const relatives =
    !elsewhere && shell === null && shellOmitsChildren ? await readThreadRelatives(target) : [];
  if (!isCurrent()) return;
  if (elsewhere || (!options.beside && !opensBeside(host, target, delegator, relatives))) {
    makeRoomBesideSideArea();
    options.go(resolveThreadOpenRoute(target, shell));
    return;
  }
  const agent = findSubagent(delegator.projection, delegator.environmentId, target);
  const title = agent?.title ?? storedTitle ?? options.title;
  openThreadInWorkspace(host, target, shell, {
    ...(options.subagent === true || agent !== undefined ? { relation: "subagent" } : {}),
    ...(title ? { title } : {}),
  });
}
