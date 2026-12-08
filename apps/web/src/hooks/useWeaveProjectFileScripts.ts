import {
  WEAVE_PROJECT_FILE_NAME,
  type EnvironmentId,
  type WeaveProjectFile,
  type WeaveProjectFileScript,
} from "@weave/contracts";
import { parseWeaveProjectFile } from "@weave/shared/weaveProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<WeaveProjectFileScript> = [];

export interface WeaveProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: WeaveProjectFile | null;
  scripts: ReadonlyArray<WeaveProjectFileScript>;
}

export function useWeaveProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): WeaveProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    WEAVE_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
    } as const;
  }
  const file = parseWeaveProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS } as const;
}

export function useWeaveProjectFileScripts(
  environmentId: EnvironmentId,
  cwd: string | null,
): ReadonlyArray<WeaveProjectFileScript> {
  return useWeaveProjectFileState(environmentId, cwd).scripts;
}
