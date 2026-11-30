import type { Project } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

interface LinkedProjectPage {
  readonly projects: ReadonlyArray<Project>;
  readonly nextCursor: number | null;
}

export const listMatchingLinkedProjects = Effect.fn("listMatchingLinkedProjects")(function* <E>(
  repositoryKey: string,
  list: (cursor: number) => Effect.Effect<LinkedProjectPage, E>,
) {
  const matches: Project[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page: LinkedProjectPage = yield* list(cursor);
    matches.push(
      ...page.projects.filter(
        (project) => project.repositoryIdentity?.canonicalKey === repositoryKey,
      ),
    );
    cursor = page.nextCursor;
  }
  return matches;
});
