import type { Project } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

export const listMatchingLinkedProjects = Effect.fn("listMatchingLinkedProjects")(function* <E>(
  repositoryKey: string,
  list: (cursor: number) => Effect.Effect<
    {
      readonly projects: ReadonlyArray<Project>;
      readonly nextCursor: number | null;
    },
    E
  >,
) {
  const matches: Project[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page = yield* list(cursor);
    matches.push(
      ...page.projects.filter(
        (project) => project.repositoryIdentity?.canonicalKey === repositoryKey,
      ),
    );
    cursor = page.nextCursor;
  }
  return matches;
});
