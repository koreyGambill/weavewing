import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  completeConfirmDialogClose,
  readConfirmDialogState,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "../confirmDialog";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogAction,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

type ConfirmationCopy = {
  readonly title: string;
  readonly description: string | null;
};

function resolveConfirmDialogCopy(message: string): ConfirmationCopy {
  const normalizedMessage = message.trim();
  const lines = normalizedMessage.split("\n");
  const questionLineIndex = lines.findIndex((line) => line.trim().endsWith("?"));

  if (questionLineIndex >= 0) {
    const title = lines[questionLineIndex]!.trim();
    const description = lines
      .filter((_, index) => index !== questionLineIndex)
      .join("\n")
      .trim();
    return { title, description: description || null };
  }

  const questionMarkIndex = normalizedMessage.indexOf("?");
  if (questionMarkIndex >= 0) {
    return {
      title: normalizedMessage.slice(0, questionMarkIndex + 1).trim(),
      description: normalizedMessage.slice(questionMarkIndex + 1).trim() || null,
    };
  }

  return {
    title: "Confirm action",
    description: normalizedMessage || "This action requires your confirmation.",
  };
}

function DelayedConfirmButton({
  delayMs,
  label,
  variant,
  onConfirm,
}: {
  readonly delayMs: number;
  readonly label: string;
  readonly variant: "default" | "destructive";
  readonly onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- waits on a browser timer from the moment the button shows
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);
  return (
    <Button disabled={!armed} variant={variant} onClick={onConfirm}>
      {label}
    </Button>
  );
}

export function ConfirmDialogHost() {
  const state = useSyncExternalStore(
    subscribeConfirmDialogHost,
    readConfirmDialogState,
    readConfirmDialogState,
  );

  const copy = resolveConfirmDialogCopy(state.status === "idle" ? "" : state.message);
  const confirmVariant = state.status === "idle" ? "default" : state.variant;
  const confirmLabel = state.status === "idle" ? "Confirm" : state.confirmLabel;
  const note = state.status === "idle" ? undefined : state.note;
  const focusConfirm = state.status !== "idle" && state.initialFocus === "confirm";
  const confirmRef = useRef<HTMLButtonElement>(null);
  const onCancel = () => respondToConfirmDialog(false);
  const onConfirm = () => respondToConfirmDialog(true);

  return (
    <AlertDialog
      open={state.status === "confirming"}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) completeConfirmDialogClose();
      }}
    >
      <AlertDialogPopup
        {...(focusConfirm && confirmVariant === "destructive"
          ? {
              initialFocus: (openType: string) =>
                openType === "touch" ? true : (confirmRef.current ?? true),
            }
          : {})}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          {copy.description ? (
            <AlertDialogDescription className="whitespace-pre-line">
              {copy.description}
            </AlertDialogDescription>
          ) : null}
          {note === undefined ? null : <p className="text-xs text-muted-foreground/80">{note}</p>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          {state.status !== "idle" && state.confirmDelayMs > 0 ? (
            <DelayedConfirmButton
              key={state.message}
              delayMs={state.confirmDelayMs}
              label={confirmLabel}
              variant={confirmVariant}
              onConfirm={onConfirm}
            />
          ) : focusConfirm && confirmVariant === "default" ? (
            <AlertDialogAction onClick={onConfirm}>{confirmLabel}</AlertDialogAction>
          ) : (
            <Button ref={confirmRef} variant={confirmVariant} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
