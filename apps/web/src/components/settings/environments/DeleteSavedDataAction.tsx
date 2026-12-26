import { useAtomValue } from "@effect/atom-react";
import {
  COUNTS_GREW_TEXT,
  serverDataGrew,
  undeletedText,
  unsentDataText,
} from "@weave/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { type SavedServerData, useSavedServerData } from "~/environments/useSavedServerData";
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
  const { readSaved, reviewsToClear } = useSavedServerData();
  const deleteSavedData = useAtomCommand(environmentCatalog.deleteSavedData, {
    reportFailure: false,
  });
  const [saved, setSaved] = useState<SavedServerData | null>(null);
  const [grew, setGrew] = useState(false);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const [signIns, setSignIns] = useState(false);
  const readLatest = useEffectEvent(readSaved);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads browser storage, again whenever the server's saved list changes
  useEffect(() => {
    let current = true;
    void readLatest(environmentId).then((next) => {
      if (current) setSaved(next);
    });
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a changed saved list means the stored copy changed too
  }, [environmentId, snapshot]);
  // The built-in browser cannot say whether it holds sign-ins, so the desktop app always offers it.
  if (saved === null || !(saved.any || previewBridge)) return null;
  const { threads } = saved;
  const unsentText =
    saved.unsent && saved.unsent.drafts + saved.unsent.reviews > 0
      ? unsentDataText(saved.unsent)
      : null;

  const show = async () => {
    setSaved(await readSaved(environmentId));
    setUnsent(false);
    setSignIns(false);
    setGrew(false);
    setOpen(true);
  };
  const confirm = async () => {
    setDeleting(true);
    const now = await readSaved(environmentId);
    if (serverDataGrew(saved, now)) {
      setSaved(now);
      setGrew(true);
      setDeleting(false);
      return;
    }
    const clearReviews = reviewsToClear(environmentId);
    const result = await deleteSavedData({
      environmentId,
      kept: { unsent: !unsent, browserSignIns: !signIns },
    });
    if (result._tag === "Success" && unsent) clearReviews();
    setSaved(await readSaved(environmentId));
    setDeleting(false);
    setOpen(false);
    if (isAtomCommandInterrupted(result)) return;
    const problem =
      result._tag === "Failure"
        ? squashAtomCommandFailure(result)
        : result.value.length > 0
          ? `${undeletedText(result.value)} Try again.`
          : null;
    if (problem !== null)
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not delete everything",
          description: problem instanceof Error ? problem.message : String(problem),
        }),
      );
  };

  return (
    <>
      <Button type="button" size="xs" variant="outline" onClick={() => void show()}>
        Delete saved data
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!deleting) setOpen(next);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete what this device saved from {label}?</AlertDialogTitle>
            <AlertDialogDescription>
              {grew ? `${COUNTS_GREW_TEXT} ` : ""}
              This deletes{" "}
              {threads === 0
                ? ""
                : `the saved list of ${threads} ${threads === 1 ? "thread" : "threads"}, saved messages, `}
              a copy of the server’s settings and what you opened there. Nothing is deleted on the
              server. It stays listed here, so you can pair again. If Weavewing is open in another
              window, close that window first. Otherwise it can save this data again.
            </AlertDialogDescription>
            {unsentText !== null ? (
              <Choice checked={unsent} onChange={setUnsent}>
                Also delete {unsentText}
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
