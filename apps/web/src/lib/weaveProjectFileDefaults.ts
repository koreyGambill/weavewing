import {
  WEAVE_PROJECT_FILE_NAME,
  type EnvironmentId,
  type WeaveProjectFile,
} from "@weave/contracts";
import { parseWeaveProjectFile } from "@weave/shared/weaveProjectFile";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

export async function readWeaveProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): Promise<WeaveProjectFile | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, WEAVE_PROJECT_FILE_NAME),
    { reportDefect: false, reportFailure: false },
  );
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    WEAVE_PROJECT_FILE_NAME,
    result._tag === "Success" ? result.value : null,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseWeaveProjectFile(data.contents);
}
