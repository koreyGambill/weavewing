import type { EnvironmentId, Group } from "@weave/contracts";
import { useState } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { goalReason, type ReasonStatus } from "@weave/client-runtime/goals";
import { useGoalMutation } from "./state";

const DIALOG_TITLE: Record<ReasonStatus, string> = {
  paused: "Pause goal",
  blocked: "Mark goal blocked",
};

const SUBMIT: Record<ReasonStatus, string> = { paused: "Pause", blocked: "Mark blocked" };

const PROMPT: Record<ReasonStatus, string> = {
  paused: "Why is it paused?",
  blocked: "What is it waiting on?",
};

/** Records a goal as paused or blocked, or edits the reason while it stays so. */
export function GoalReasonDialog({
  environmentId,
  goal,
  status,
  onClose,
}: {
  environmentId: EnvironmentId;
  goal: Group;
  status: ReasonStatus;
  onClose: () => void;
}) {
  const mutation = useGoalMutation(environmentId);
  const [reason, setReason] = useState(goal.status === status ? (goal.statusReason ?? "") : "");
  const trimmed = reason.trim();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{goal.status === status ? "Edit reason" : DIALOG_TITLE[status]}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!trimmed) return;
            const saved = await mutation.change({
              type: "group.set-status",
              groupId: goal.id,
              status,
              reason: trimmed,
            });
            if (saved) onClose();
          }}
        >
          <DialogPanel>
            <div className="space-y-3">
              <label className="block text-sm">
                {PROMPT[status]}
                <Textarea
                  required
                  maxLength={280}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              {mutation.error && <p role="alert">{mutation.error}</p>}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="submit" disabled={!mutation.allowed || mutation.pending || !trimmed}>
              {goal.status === status ? "Save" : SUBMIT[status]}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A paused or blocked goal's reason, with ways to edit it and to resume the goal when allowed. */
export function GoalStatusReason({
  goal,
  actions,
}: {
  goal: Group;
  actions: {
    pending: boolean;
    onEdit: (status: ReasonStatus) => void;
    onResume: () => void;
  } | null;
}) {
  const recorded = goalReason(goal);
  if (!recorded) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <p className="min-w-0 flex-1 break-words text-muted-foreground">
        <span className="font-medium text-foreground/85">{recorded.label}:</span> {recorded.reason}
      </p>
      {actions && (
        <span className="flex shrink-0 gap-1">
          <Button
            size="xs"
            variant="ghost"
            disabled={actions.pending}
            onClick={() => actions.onEdit(recorded.status)}
          >
            Edit reason
          </Button>
          <Button size="xs" variant="outline" disabled={actions.pending} onClick={actions.onResume}>
            Resume
          </Button>
        </span>
      )}
    </div>
  );
}
