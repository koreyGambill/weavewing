import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type ListItem,
  type ScopedThreadRef,
  type ThreadListUpdateInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { useReadScopedQuery } from "./read-scoped-query";
import { refreshThreadQuestions } from "./thread-questions";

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

const checklistQuery = (ref: ScopedThreadRef) =>
  readThreadChecklist({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, all: true },
  });

// The checklist a write returned, so the change shows before the read refetches.
const returnedChecklist = Atom.family((_threadKey: string) =>
  Atom.make<ThreadChecklist | null>(null),
);

/** Refetches the open checklist and the thread's workspace, so no reader keeps a stale revision. */
export function refreshThreadChecklist(
  registry: AtomRegistry.AtomRegistry,
  ref: ScopedThreadRef,
) {
  const query = checklistQuery(ref);
  if (registry.getNodes().has(query)) registry.refresh(query);
  refreshThreadQuestions(registry, ref);
}

export const updateThreadChecklist = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-checklist:update",
  tag: WS_METHODS.threadListUpdate,
  onSuccess: (target, registry, workspace) =>
    Effect.sync(() =>
      registry.set(
        returnedChecklist(
          threadKey({ environmentId: target.environmentId, threadId: target.input.threadId }),
        ),
        { revision: workspace.revision, items: workspace.items },
      ),
    ),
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
 * The thread's checklist read while the caller is mounted. `data` is null while loading and an
 * empty array when the server no longer has the thread; `checklist` is the newest of the read
 * and the last write's reply.
 */
export function useThreadChecklist(ref: ScopedThreadRef) {
  const read = useReadScopedQuery(ref.environmentId, () => checklistQuery(ref));
  const returned = useAtomValue(returnedChecklist(threadKey(ref)));
  const entry = read.data?.[0];
  const fetched: ThreadChecklist | null =
    entry === undefined ? null : { revision: entry.revision, items: entry.items };
  const checklist =
    returned !== null && returned.revision > (fetched?.revision ?? -1) ? returned : fetched;
  return { read, checklist };
}
