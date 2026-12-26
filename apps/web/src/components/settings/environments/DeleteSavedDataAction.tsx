import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { type ReactNode, useState } from "react";

import { countUnsentDrafts } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { environmentShell } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { previewBridge } from "../../preview/previewBridge";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { stackedThreadToast, toastManager } from "../../ui/toast";

/** Deletes what this device saved from a server that took its access away. The server stays listed. */
export function DeleteSavedDataAction({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { snapshot } = useAtomValue(environmentShell.stateValueAtom(environmentId));
  const deleteSavedData = useAtomCommand(environmentCatalog.deleteSavedData, {
    reportFailure: false,
  });
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const [signIns, setSignIns] = useState(false);
  if (Option.isNone(snapshot)) return null;
  const threads = snapshot.value.threads.length;
  const drafts = open ? countUnsentDrafts(environmentId) : 0;

  const confirm = async () => {
    setDeleting(true);
    const result = await deleteSavedData({
      environmentId,
      kept: { unsent: !unsent, browserSignIns: !signIns },
    });
    setDeleting(false);
    setOpen(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not delete it",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  return (
    <>
      <Button type="button" size="xs" variant="outline" onClick={() => setOpen(true)}>
        Delete this computer’s data
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (deleting) return;
          setUnsent(false);
          setSignIns(false);
          setOpen(next);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete what this device saved from {label}?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the saved list of {threads} {threads === 1 ? "thread" : "threads"}, saved
              messages, a copy of the server’s settings and what you opened there. Nothing is
              deleted on the server. It stays listed here, so you can pair again.
            </AlertDialogDescription>
            {drafts > 0 ? (
              <Choice checked={unsent} onChange={setUnsent}>
                Also delete {drafts} unsent {drafts === 1 ? "draft" : "drafts"}
              </Choice>
            ) : null}
            {previewBridge ? (
              <Choice checked={signIns} onChange={setSignIns}>
                Also delete its sign-ins in the built-in browser
              </Choice>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
              Cancel
            </AlertDialogClose>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirm()}>
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function Choice(props: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2 text-left text-sm">
      <Checkbox checked={props.checked} onCheckedChange={(checked) => props.onChange(checked)} />
      <span>{props.children}</span>
    </label>
  );
}
