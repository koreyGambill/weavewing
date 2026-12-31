import { createChildThreadApprovalsAtom } from "@weave/client-runtime/state/thread-requests";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { useLayoutEffect } from "react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { enabledEnvironmentIds } from "@weave/client-runtime/state/connections";
import { EMPTY_SHELL_STATE } from "@weave/client-runtime/state/shell";
import { arrayElementsEqual } from "@weave/client-runtime/state/entities";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  createOlderSettledThreadAtoms,
  createThreadEnvironmentAtoms,
  createThreadFamilyAtoms,
} from "@weave/client-runtime/state/threads";
import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { isRefusedAtom } from "./localSignIns";
import { serverEnvironment } from "./server";
import { environmentShell } from "./shell";

export const threadFamilies = createThreadFamilyAtoms(
  connectionAtomRuntime,
  environmentShell.stateAtom,
);
/** Counts nothing for a machine whose server refused the saved list. */
export const olderSettledThreads = createOlderSettledThreadAtoms(
  connectionAtomRuntime,
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      get(isRefusedAtom(environmentId))
        ? AsyncResult.success(EMPTY_SHELL_STATE)
        : get(environmentShell.stateAtom(environmentId)),
    ).pipe(Atom.withLabel(`web-shown-older-settled:${environmentId}`)),
  ),
);
export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  threadFamilies.snapshotAtom,
);
const trackedAnswerTimelineCount = Atom.family((_key: string) => Atom.make(0));
const trackedAnswerTimelineVisible = Atom.family((key: string) =>
  Atom.map(trackedAnswerTimelineCount(key), (count) => count > 0),
);
const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime, {
  trackedAnswersVisible: (ref) => trackedAnswerTimelineVisible(scopedThreadKey(ref)),
});

/** Holds the same detail stream an open timeline reads. The caller releases its hold. */
export function mountThreadDetail({ environmentId, threadId }: ScopedThreadRef): () => void {
  return appAtomRegistry.mount(environmentThreads.stateAtom(environmentId, threadId));
}

export const environmentThreadDetails = createEnvironmentThreadDetailAtoms(
  environmentThreads.stateAtom,
);
/** The rows of a machine, or none when its server refused the saved ones. */
const shownSnapshotAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    get(isRefusedAtom(environmentId)) ? null : get(threadEnvironment.snapshotAtom(environmentId)),
  ).pipe(Atom.withLabel(`web-shown-thread-snapshot:${environmentId}`)),
);
export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: shownSnapshotAtom,
  hiddenThreadTagsAtom: serverEnvironment.hiddenThreadTagsAtom,
});
export const childThreadApprovalsAtom = createChildThreadApprovalsAtom({
  childThreadInputsAtom: environmentThreadShells.childThreadInputsAtom,
  pendingRequestsAtom: environmentThreadDetails.pendingRequestsAtom,
  approvalCardsAtom: environmentThreadDetails.approvalCardsAtom,
});

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("web-environment-thread:empty"),
);

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): EnvironmentThreadState {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? environmentThreads.stateAtom(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
  return state;
}

const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;

function isDetailDone<E>(result: AsyncResult.AsyncResult<EnvironmentThreadState, E>): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isRunning(run.status)))
  );
}

/** Keeps stopped threads mounted until their independent detail stream is live and also reports stopped. */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status">>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get) => {
      const running = get(input.threadsAtom(environmentId)).flatMap((thread) =>
        isRunning(thread.status) ? [thread.id] : [],
      );
      if (arrayElementsEqual(previous, running)) return previous;
      previous = running;
      return running;
    }).pipe(Atom.withLabel(`web-running-thread-ids:${environmentId}`));
  });

  return Atom.make((get): KeptThreads => {
    const previous = Option.getOrUndefined(get.self<KeptThreads>());
    const kept = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
    for (const environmentId of get(input.environmentIdsAtom)) {
      const threadIds = new Set(get(runningThreadIdsAtom(environmentId)));
      for (const threadId of previous?.get(environmentId) ?? []) {
        if (threadIds.has(threadId)) continue;
        const stateAtom = input.stateAtom(environmentId, threadId);
        // A get dependency would hold stopped streams open until another change rebuilds this atom.
        if (isDetailDone(get.once(stateAtom))) continue;
        threadIds.add(threadId);
        get.subscribe(stateAtom, (state) => {
          if (isDetailDone(state)) get.refreshSelf();
        });
      }
      for (const threadId of threadIds) get.mount(input.stateAtom(environmentId, threadId));
      kept.set(environmentId, threadIds);
    }
    return kept;
  }).pipe(Atom.withLabel("web-running-thread-keep-alive"));
}

export const runningThreadKeepAliveAtom = createRunningThreadKeepAliveAtom({
  environmentIdsAtom: Atom.map(environmentCatalog.catalogValueAtom, (catalog) => [
    ...enabledEnvironmentIds(catalog),
  ]),
  threadsAtom: environmentThreadShells.environmentThreadsAtom,
  stateAtom: environmentThreads.stateAtom,
});

const trackedAsksAtom = Atom.family((ref: import("@weave/contracts").ScopedThreadRef) =>
  Atom.map(
    environmentThreads.stateAtom(ref.environmentId, ref.threadId),
    (result) =>
      Option.getOrUndefined(
        AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE).data,
      )?.thread.trackedAsks,
  ),
);
const noTrackedAsksAtom = Atom.make(undefined);

export function useMountedTrackedAnswerTimeline(
  threadRef: import("@weave/contracts").ScopedThreadRef | null,
) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The shared connection follows the lifetime of mounted timelines, including split views.
  useLayoutEffect(() => {
    if (key === null) return;
    const count = trackedAnswerTimelineCount(key);
    const release = appAtomRegistry.mount(count);
    appAtomRegistry.set(count, appAtomRegistry.get(count) + 1);
    return () => {
      appAtomRegistry.set(count, appAtomRegistry.get(count) - 1);
      release();
    };
  }, [key]);
}

export function useThreadTrackedAsks(threadRef: import("@weave/contracts").ScopedThreadRef | null) {
  return useAtomValue(threadRef === null ? noTrackedAsksAtom : trackedAsksAtom(threadRef));
}
