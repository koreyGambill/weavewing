import {
  OrchestratorMcpFailure,
  type Project,
  type RepositoryIdentity,
  repositoryGroupingKeyOf,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ResolvedPeerLink } from "./PeerLinks.ts";

interface LinkedProjectPage {
  readonly projects: ReadonlyArray<Project>;
  readonly nextCursor: number | null;
}

/**
 * Refuses matching this machine's repositories to a peer's projects when the peer names a fork
 * by its upstream, which can match the upstream or another fork. Naming a project skips it.
 */
export const requireForkAwarePeer = (peer: Pick<ResolvedPeerLink, "link" | "capabilities">) =>
  peer.capabilities.forkAwareRepositoryIdentity === true
    ? Effect.void
    : Effect.fail(updateFirst(peer.link.label));

/** Why a machine without fork-aware repository identity is refused. */
export const updateFirst = (label: string) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `Update Weavewing on ${label} first. Its version can match this repository to another fork.`,
  });

/** The projects in `repository` from `list`, by grouping key, so a fork never matches another. */
export const listMatchingLinkedProjects = Effect.fn("listMatchingLinkedProjects")(function* <E>(
  repository: RepositoryIdentity,
  list: (cursor: number) => Effect.Effect<LinkedProjectPage, E>,
) {
  const key = repositoryGroupingKeyOf(repository);
  const matches: Project[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page: LinkedProjectPage = yield* list(cursor);
    matches.push(
      ...page.projects.filter(
        (project) =>
          project.repositoryIdentity != null &&
          repositoryGroupingKeyOf(project.repositoryIdentity) === key,
      ),
    );
    cursor = page.nextCursor;
  }
  return matches;
});
