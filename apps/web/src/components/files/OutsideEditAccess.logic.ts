import type { OutsideWorkspaceEditGrant, ProjectReadFileResult } from "@weave/contracts";
import { APP_BASE_NAME } from "~/branding";

import type { OutsideProjects } from "./fileTarget";

/** What a host file's lock says. `outside` is set where the file belongs to no project at all. */
export function outsideEditStatus({
  editGrant,
  canGrantEdit,
  canGrant,
  outside,
}: {
  readonly editGrant: OutsideWorkspaceEditGrant | undefined;
  /** Whether a grant could make the file writable. */
  readonly canGrantEdit: boolean;
  /** Whether this connection may give one. */
  readonly canGrant: boolean;
  readonly outside: OutsideProjects | undefined;
}): string {
  const place = outside ? "every project" : "the workspace";
  if (editGrant?.kind === "file") return `You allowed editing this file outside ${place}.`;
  if (editGrant) return "You allowed editing any file on this machine, from this workspace.";
  if (outside === "no-project")
    return "This file is outside every project. Editing it here needs a project on this computer first.";
  if (outside === "network")
    return `This file stays read-only: ${APP_BASE_NAME} edits files on a network share only inside a project.`;
  if (!canGrantEdit)
    return `This file stays read-only: ${APP_BASE_NAME} never edits credential folders, git metadata, hard-linked files, or its own state outside ${place}.`;
  return canGrant
    ? `This file is outside ${place}, so it opens read-only until you allow editing.`
    : `This file is outside ${place}. Editing it needs a connection that can write files and run terminals.`;
}

/**
 * Whether a host file is editable now. A grant added or revoked elsewhere arrives in settings
 * before the read refreshes, so the live grant list decides when the read names its target.
 * Undefined grants mean settings have not arrived, and the read decides. `fileGrantsOnly` leaves out
 * a grant that a workspace was given for its own use, where the file is not shown from it.
 */
export function hostEditState(
  file: Pick<ProjectReadFileResult, "writable" | "editGrant" | "grantTarget">,
  allGrants: ReadonlyArray<OutsideWorkspaceEditGrant> | undefined,
  fileGrantsOnly = false,
): { readonly writable: boolean; readonly editGrant: OutsideWorkspaceEditGrant | undefined } {
  const read =
    fileGrantsOnly && file.editGrant?.kind === "workspace"
      ? { writable: false, editGrant: undefined }
      : { writable: file.writable === true, editGrant: file.editGrant };
  const grants = fileGrantsOnly ? allGrants?.filter(({ kind }) => kind === "file") : allGrants;
  if (grants === undefined) return read;
  // Writable without a grant: the instruction file allowlist.
  if (read.writable && read.editGrant === undefined) return read;
  const target = file.grantTarget;
  const editGrant =
    target === undefined
      ? grants.find(
          (grant) => grant.kind === read.editGrant?.kind && grant.path === read.editGrant.path,
        )
      : (grants.find((grant) => grant.kind === "file" && grant.path === target.path) ??
        grants.find((grant) => grant.kind === "workspace" && grant.path === target.workspaceRoot));
  return { writable: editGrant !== undefined, editGrant };
}

/** Unsaved edits keep the read's edit access, so the editor and badge stay as they were. */
export function editedHostFileData(
  relativePath: string,
  contents: string,
  read: ProjectReadFileResult | undefined,
): ProjectReadFileResult {
  return {
    relativePath,
    contents,
    byteLength: new TextEncoder().encode(contents).byteLength,
    truncated: false,
    ...(read?.writable === true ? { writable: true } : {}),
    ...(read?.editGrant === undefined ? {} : { editGrant: read.editGrant }),
    ...(read?.canGrantEdit === undefined ? {} : { canGrantEdit: read.canGrantEdit }),
    ...(read?.grantTarget === undefined ? {} : { grantTarget: read.grantTarget }),
  };
}
