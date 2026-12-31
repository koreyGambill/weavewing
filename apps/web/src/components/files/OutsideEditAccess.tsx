import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OutsideWorkspaceEditGrant } from "@weave/contracts";
import { LockIcon, LockOpenIcon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { APP_BASE_NAME } from "~/branding";

import type { OutsideProjects } from "./fileTarget";
import { outsideEditStatus } from "./OutsideEditAccess.logic";

const EMPTY_GRANTS: ReadonlyArray<OutsideWorkspaceEditGrant> = [];

function grantLabel(grant: OutsideWorkspaceEditGrant): string {
  return grant.kind === "file" ? grant.path : `Any file on this machine, from ${grant.path}`;
}

/** Says above a read-only file in no project why nobody can type in it. */
export function OutsideProjectsNotice({
  environmentId,
  canGrantEdit,
  outside,
}: {
  readonly environmentId: EnvironmentId;
  readonly canGrantEdit: boolean;
  readonly outside: OutsideProjects;
}) {
  const canGrant = useAtomValue(projectEnvironment.allowOutsideEdits.permissionAtom(environmentId));
  return (
    <div className="shrink-0 border-b px-3 py-1.5 text-2xs text-muted-foreground">
      {outsideEditStatus({ editGrant: undefined, canGrantEdit, canGrant, outside })}
    </div>
  );
}

/**
 * The lock badge for a host file outside the workspace: says whether it can be edited,
 * asks before allowing edits, and lists every grant on the environment so each can be revoked.
 */
export function OutsideEditAccess({
  environmentId,
  cwd,
  relativePath,
  editGrant,
  canGrantEdit,
  outside,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  /** The grant that makes the file writable now; undefined when none does. */
  readonly editGrant: OutsideWorkspaceEditGrant | undefined;
  /** Whether a grant could make the file writable. */
  readonly canGrantEdit: boolean;
  /** Set where the file belongs to no project, so `cwd` is none of its own and only it is granted. */
  readonly outside?: OutsideProjects | undefined;
  readonly onChange: () => void;
}) {
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const grants = serverConfig?.settings.outsideWorkspaceEditGrants ?? EMPTY_GRANTS;
  const canGrant = useAtomValue(projectEnvironment.allowOutsideEdits.permissionAtom(environmentId));
  const allow = useAtomCommand(projectEnvironment.allowOutsideEdits);
  const revoke = useAtomCommand(projectEnvironment.revokeOutsideEdits);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<{ readonly _tag: string }>) => {
    setBusy(true);
    const result = await action();
    setBusy(false);
    if (result._tag === "Success") onChange();
  };
  const grantFile = (scope: "file" | "workspace") => {
    setConfirming(false);
    void run(() => allow({ environmentId, input: { cwd, relativePath, scope } }));
  };
  const revokeGrant = (grant: OutsideWorkspaceEditGrant) =>
    void run(() => revoke({ environmentId, input: { grant } }));

  const granted = editGrant !== undefined;
  const status = outsideEditStatus({ editGrant, canGrantEdit, canGrant, outside });
  const where = outside ? "your projects" : "workspace";

  return (
    <>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger
          render={
            <Badge
              variant={granted ? "warning" : "outline"}
              size="sm"
              render={<button type="button" />}
            />
          }
          data-outside-edit-access
        >
          {granted ? <LockOpenIcon aria-hidden="true" /> : <LockIcon aria-hidden="true" />}
          {granted ? `Editable outside ${where}` : "Read-only"}
        </PopoverTrigger>
        <PopoverPopup width="md" align="end">
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-muted-foreground">{status}</p>
            {granted && canGrant ? (
              <Button
                variant="destructive-outline"
                size="compact"
                disabled={busy}
                onClick={() => revokeGrant(editGrant)}
              >
                Turn off editing
              </Button>
            ) : null}
            {!granted && canGrantEdit && canGrant ? (
              <Button
                size="compact"
                disabled={busy}
                onClick={() => {
                  setPopoverOpen(false);
                  setConfirming(true);
                }}
              >
                Allow editing…
              </Button>
            ) : null}
            {grants.length > 0 ? (
              <div className="flex flex-col gap-1 border-t pt-3">
                <p className="text-xs font-medium">Edits allowed outside workspaces</p>
                <ul className="flex flex-col gap-1">
                  {grants.map((grant) => (
                    <li
                      key={`${grant.kind}:${grant.path}`}
                      className="flex items-center gap-2 text-xs text-muted-foreground"
                    >
                      <span className="min-w-0 flex-1 break-all">{grantLabel(grant)}</span>
                      {canGrant ? (
                        <Button
                          variant="ghost"
                          size="icon-micro"
                          aria-label={`Remove edit access: ${grantLabel(grant)}`}
                          disabled={busy}
                          onClick={() => revokeGrant(grant)}
                        >
                          <XIcon />
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {outside
                ? "Allow editing outside your projects?"
                : "Allow editing outside this workspace?"}
            </AlertDialogTitle>
            <AlertDialogDescription render={<div />}>
              <div className="flex flex-col gap-2">
                <p>
                  {outside
                    ? `${relativePath} is outside every project on this computer.`
                    : `${relativePath} is outside the workspace at ${cwd}.`}
                </p>
                <p>
                  <strong>Allow this file</strong> lets you edit only this file, from any workspace.
                </p>
                {outside ? null : (
                  <p>
                    <strong>Allow any file on this machine</strong> lets you edit every file on this
                    machine outside the workspace, from this workspace while it is open. Only
                    credential folders, git metadata, hard-linked files and {APP_BASE_NAME}'s own
                    folders stay read-only.
                  </p>
                )}
                <p>
                  Clients allowed to write files and run terminals can use{" "}
                  {outside ? "this grant" : "either grant"}. Agents edit through their own tools,
                  which these grants don't control. Turn editing off again from the file's lock
                  badge.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            {outside ? null : (
              <Button variant="outline" onClick={() => grantFile("workspace")}>
                Allow any file on this machine
              </Button>
            )}
            <Button onClick={() => grantFile("file")}>Allow this file</Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
