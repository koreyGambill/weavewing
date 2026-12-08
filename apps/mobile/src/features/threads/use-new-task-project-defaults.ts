import { resolveFilesystemReadAccess } from "@weave/client-runtime/state/filesystem";
import { isScratchProject } from "@weave/client-runtime/state/projects";
import type { EnvironmentProject } from "@weave/client-runtime/state/shell";
import type { ProjectReadFileResult } from "@weave/contracts";
import { DEFAULT_SERVER_SETTINGS, WEAVE_PROJECT_FILE_NAME } from "@weave/contracts";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@weave/shared/projectSettings";
import { parseWeaveProjectFile } from "@weave/shared/weaveProjectFile";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";

/**
 * A project's new-task defaults: server settings merged with its weave.json. The
 * new-task flow and the home pending-drafts list both read the default
 * workspace mode here, so a draft that never picked one shows what it sends.
 * Every read is a shared per-environment or per-project atom.
 */
export function useNewTaskProjectDefaults(project: EnvironmentProject | null) {
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const isScratch = project !== null && isScratchProject(project, serverConfig);
  const hasWorkspace = project !== null && project.workspaceRoot !== "";
  const fileAccessSession = useEnvironmentQuery(
    hasWorkspace ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const fileEnvironment = useEnvironmentPresentation(project?.environmentId ?? null);
  const fileAccess = resolveFilesystemReadAccess({
    isCatalogReady: fileEnvironment.isReady,
    connection: fileEnvironment.presentation?.connection ?? null,
    session: fileAccessSession.data,
    sessionError: fileAccessSession.error,
  });
  const fileAccessPending = hasWorkspace && fileAccess.isPending;
  const weaveProjectFileQuery = useEnvironmentQuery(
    fileAccess.canReadFiles && hasWorkspace
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: WEAVE_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const weaveProjectFileData = weaveProjectFileQuery.data as ProjectReadFileResult | null;
  const weaveProjectFile =
    weaveProjectFileData === null ||
    weaveProjectFileData.exists === false ||
    weaveProjectFileData.truncated
      ? null
      : parseWeaveProjectFile(weaveProjectFileData.contents);
  const projectSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    project?.id ?? null,
    project,
    weaveProjectFile,
  );
  const projectHasThreads = useProjectHasThreads(project);
  const defaultWorkspaceMode = isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads,
      });
  // While weave.json loads, the environment default is provisional; weave.json may replace it.
  const defaultWorkspaceModeSettled =
    projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    (!weaveProjectFileQuery.isPending && !fileAccessPending);
  return {
    serverConfig,
    isScratch,
    projectSettings,
    defaultWorkspaceMode,
    defaultWorkspaceModeSettled,
  };
}
