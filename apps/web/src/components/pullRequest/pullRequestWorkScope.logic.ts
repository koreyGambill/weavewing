import {
  EnvironmentId,
  ThreadId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadPullRequestLink,
} from "@weave/contracts";
import {
  resolveThreadCurrentPullRequestLink,
  resolveThreadPullRequestChains,
} from "@weave/client-runtime/thread-pull-requests";

import * as Schema from "effect/Schema";
import { PULL_REQUESTS_PANEL_REF } from "../../rightPanelStore";

const decodeBoard = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([EnvironmentId, EnvironmentId, ThreadId])),
);

/** A closed Work detail belongs to the real thread, while its tab stays on the synthetic board. */
export function pullRequestWorkOwner(ref: ScopedThreadRef): ScopedThreadRef | null {
  if (
    ref.threadId !== PULL_REQUESTS_PANEL_REF.threadId ||
    !ref.environmentId.startsWith("work-pr-")
  )
    return null;
  let key: string;
  try {
    key = decodeURIComponent(ref.environmentId.slice("work-pr-".length));
  } catch {
    return null;
  }
  const parsed = decodeBoard(key);
  if (parsed._tag === "None" || parsed.value[0] !== PULL_REQUESTS_PANEL_REF.environmentId)
    return null;
  const [, environmentId, threadId] = parsed.value;
  return { environmentId, threadId };
}

export function pullRequestWorkPanelRef(
  board: ScopedThreadRef,
  thread: ScopedThreadRef | null,
): ScopedThreadRef {
  if (thread === null) return board;
  return {
    ...board,
    environmentId: EnvironmentId.make(
      `work-pr-${encodeURIComponent(JSON.stringify([board.environmentId, thread.environmentId, thread.threadId]))}`,
    ),
  };
}

export function pullRequestWorkChains(links: ReadonlyArray<ThreadPullRequestLink>) {
  const current = resolveThreadCurrentPullRequestLink(links);
  return current === null
    ? []
    : resolveThreadPullRequestChains(links).filter((chain) => chain.layers.includes(current));
}

interface ListQueryScope {
  readonly environmentId: EnvironmentId;
  readonly projectIds?: ReadonlyArray<ProjectId>;
}

export function pullRequestWorkListScope(
  thread: ScopedThreadRef | null,
  showProject: boolean,
  projectId: ProjectId | undefined,
  queries: ReadonlyArray<ListQueryScope>,
): ReadonlyArray<ListQueryScope> {
  if (thread === null) return queries;
  if (!showProject || projectId === undefined) return [];
  return queries
    .filter(({ environmentId }) => environmentId === thread.environmentId)
    .map(({ environmentId }) => ({ environmentId, projectIds: [projectId] }));
}
