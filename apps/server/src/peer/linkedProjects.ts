import { type Project, type RepositoryIdentity, repositoryGroupingKeyOf } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

interface LinkedProjectPage {
  readonly projects: ReadonlyArray<Project>;
  readonly nextCursor: number | null;
}

/**
 * The other machine's projects in `repository`, by grouping key: either machine may name a
 * fork by its upstream, and an older one always does when the checkout has an upstream remote.
 */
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
