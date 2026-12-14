import { goalStatusNeedsReason, type EnvironmentId, type Group } from "@weave/contracts";
import { useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { useGoalMutation } from "./state";

export type ReasonStatus = "paused" | "blocked";

const DIALOG_TITLE: Record<ReasonStatus, string> = {
  paused: "Pause goal",
  blocked: "Mark goal blocked",
};

const SUBMIT: Record<ReasonStatus, string> = { paused: "Pause", blocked: "Mark blocked" };

const PROMPT: Record<ReasonStatus, string> = {
  paused: "Why is it paused?",
  blocked: "What is it waiting on?",
};

/** The recorded reason of a paused or blocked goal, or null when it has none to show. */
export function goalReason(goal: Pick<Group, "status" | "statusReason">) {
  return goalStatusNeedsReason(goal.status) && goal.statusReason
    ? { status: goal.status, reason: goal.statusReason }
    : null;
}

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
        <DialogTitle>{goal.status === status ? "Edit reason" : DIALOG_TITLE[status]}</DialogTitle>
        <form
          className="space-y-3"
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
        <span className="font-medium text-foreground/85">
          {recorded.status === "paused" ? "Paused" : "Blocked"}:
        </span>{" "}
        {recorded.reason}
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
