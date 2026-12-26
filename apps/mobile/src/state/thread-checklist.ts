import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  WS_METHODS,
  type ListItem,
  type ScopedThreadRef,
  type ThreadListUpdateInput,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import type { AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { pollSettledQuery } from "./poll-settled-query";
import { useReadScopedQuery } from "./read-scoped-query";
import { refreshThreadQuestions, rememberThreadWorkspace } from "./thread-questions";

/** One thread's checklist at a revision: every item, open or closed, in list order. */
export interface ThreadChecklist {
  readonly revision: number;
  readonly items: ReadonlyArray<ListItem>;
}

/** Mount only while the checklist is on screen; every open reads it again. */
const readThreadChecklist = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-checklist:read",
  tag: WS_METHODS.threadListRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const checklistRead = (ref: ScopedThreadRef) =>
  readThreadChecklist({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, all: true },
  });

const checklistQuery = (ref: ScopedThreadRef) => pollSettledQuery(checklistRead(ref));

/** The checklist as saved, read once per open, so it shows before the linked work is looked up. */
const readSavedThreadChecklist = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-checklist:read-saved",
  tag: WS_METHODS.threadListRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const savedChecklistRead = (ref: ScopedThreadRef) =>
  readSavedThreadChecklist({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, all: true, savedOnly: true },
  });

/** Refetches the open checklist and the thread's workspace, so no reader keeps a stale revision. */
export function refreshThreadChecklist(registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) {
  const query = checklistRead(ref);
  if (registry.getNodes().has(query)) registry.refresh(query);
  refreshThreadQuestions(registry, ref);
}

export const updateThreadChecklist = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-checklist:update",
  tag: WS_METHODS.threadListUpdate,
  onSuccess: rememberThreadWorkspace,
  // A refused write, such as one on a stale revision, refetches too, so the next press can land.
  onSettled: (target, registry) =>
    Effect.sync(() =>
      refreshThreadChecklist(registry, {
        environmentId: target.environmentId,
        threadId: target.input.threadId,
      }),
    ),
});

/** Writes checklist changes; resolves with the new checklist or rejects with the server's error. */
export async function writeThreadChecklist(
  ref: ScopedThreadRef,
  input: Omit<ThreadListUpdateInput, "threadId">,
): Promise<ThreadChecklist> {
  const result = await runAtomCommand(
    appAtomRegistry,
    updateThreadChecklist,
    { environmentId: ref.environmentId, input: { ...input, threadId: ref.threadId } },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return { revision: result.value.revision, items: result.value.items };
}

/**
 * Only the live read includes the linked work's current state. Until it answers at the saved
 * revision or later, the saved read stands in and `verifying` and `read.isPending` stay true, so
 * nothing acts on the missing link states. A live answer with no thread wins over the saved read.
 */
export function useThreadChecklist(ref: ScopedThreadRef) {
  const live = useReadScopedQuery(ref.environmentId, () => checklistQuery(ref));
  const saved = useReadScopedQuery(ref.environmentId, () => savedChecklistRead(ref));
  const savedRevision = saved.data?.[0]?.revision;
  const liveRevision = live.data?.[0]?.revision;
  const verifying =
    live.error === null &&
    savedRevision !== undefined &&
    (live.data === null || (liveRevision !== undefined && liveRevision < savedRevision));
  const read = verifying ? { ...live, data: saved.data, isPending: true } : live;
  const entry = read.data?.[0];
  const checklist: ThreadChecklist | null =
    entry === undefined ? null : { revision: entry.revision, items: entry.items };
  return { read, checklist, verifying };
}

/**
 * The same checklist read without the open checklist's poll, for a view that refreshes on demand.
 * It shares the checklist's request, so either one's refresh updates both.
 */
export function useThreadChecklistRead(ref: ScopedThreadRef) {
  return useReadScopedQuery(ref.environmentId, () => checklistRead(ref));
}

/**
 * The states of the links `item` has, polled with the open checklist while a view shows them. What
 * the server remembers of a ticket stands in until the live answer.
 */
export function useLinkStates(ref: ScopedThreadRef, item: Pick<ListItem, "links" | "linkStates">) {
  const read = useReadScopedQuery(ref.environmentId, () =>
    item.links.length > 0 ? checklistQuery(ref) : null,
  );
  return [...(read.data?.[0]?.items ?? []), item].flatMap((entry) => entry.linkStates ?? []);
}
