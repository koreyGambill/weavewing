import * as Effect from "effect/Effect";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Settings from "../serverSettings.ts";

export const sweep = Effect.gen(function* () {
  const serverSettings = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;

  const projects = yield* projectStore.list({ includeDeleted: true });
  const projectsById = new Map(projects.map((project) => [project.projectId, project]));
  yield* serverSettings.pruneProjectSettingsOverrides((id) => {
    const project = projectsById.get(id);
    return project === undefined ? "missing" : project.deletedAt === null ? "active" : "deleted";
  });
}).pipe(
  Effect.asVoid,
  Effect.catchCause((cause) =>
    Effect.logWarning("Failed to sweep orphaned project settings overrides.", cause),
  ),
);
