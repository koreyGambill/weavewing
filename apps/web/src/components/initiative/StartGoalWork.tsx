import { scopeProjectRef } from "@weave/client-runtime/environment";
import type { GoalBrief } from "@weave/client-runtime/goal-brief";
import { goalReason } from "@weave/client-runtime/goals";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type GoalContextRecord,
  type Group,
} from "@weave/contracts";
import {
  formatComposerContextReference,
  goalContextRecord,
} from "@weave/shared/composerContextReferences";
import { useRouter } from "@tanstack/react-router";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useProject } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";

/** The goal's unsent message, if Start work already opened one. */
function unsentGoalDraft(record: GoalContextRecord): DraftId | null {
  const { draftsByThreadKey, draftThreadsByThreadKey } = useComposerDraftStore.getState();
  const found = Object.entries(draftThreadsByThreadKey).find(
    ([key, { groupSource, environmentId, promotedTo }]) =>
      groupSource?.groupId === record.groupId &&
      environmentId === record.environmentId &&
      promotedTo == null &&
      draftsByThreadKey[key]?.goals.some(
        ({ contextId, finding }) => contextId === record.contextId && finding === undefined,
      ),
  );
  return found ? DraftId.make(found[0]) : null;
}

/**
 * Opens a new thread's message with a goal attached, for the user to change and send. The thread
 * joins the goal when it is sent.
 */
export function useNewGoalThread() {
  const newThread = useNewThreadHandler();
  return async (
    homeProject: Group["homeProject"],
    record: GoalContextRecord,
    prompt: (goal: string) => string,
  ) => {
    const text = prompt(formatComposerContextReference(record));
    const opened = await newThread(
      scopeProjectRef(homeProject.environmentId, homeProject.projectId),
      { prompt: text, groupSource: { groupId: record.groupId } },
    );
    if (!opened) return;
    const store = useComposerDraftStore.getState();
    // A draft that gained the user's own words meanwhile keeps them, and what they cite.
    if (store.getComposerDraft(opened.draftId)?.prompt === text)
      store.setGoals(opened.draftId, [record]);
  };
}

/** Whether work can start on this goal from here: it is open, and its arc's project can be sent to. */
export function useCanStartGoalWork(
  initiative: Group,
  brief: GoalBrief,
  environmentId: EnvironmentId,
) {
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { homeProject } = initiative;
  const project = useProject(scopeProjectRef(homeProject.environmentId, homeProject.projectId));
  return canSend && project !== null && !brief.closed;
}

/** Quiet where work goes on, or where the goal waits for something else first. */
export function StartGoalWork({
  goal,
  initiative,
  brief,
  environmentId,
}: {
  goal: Group;
  initiative: Group;
  brief: GoalBrief;
  environmentId: EnvironmentId;
}) {
  const router = useRouter();
  const newGoalThread = useNewGoalThread();
  const waits = brief.asks.length > 0 || goalReason(goal) !== null;
  return (
    <Button
      size="xs"
      variant={brief.active || waits ? "ghost-muted" : "outline"}
      onClick={() => {
        const record = goalContextRecord({
          environmentId,
          groupId: goal.id,
          name: goal.name,
          initiative: { groupId: initiative.id, name: initiative.name },
        });
        const draftId = unsentGoalDraft(record);
        if (draftId) void router.navigate({ to: "/draft/$draftId", params: { draftId } });
        else
          void newGoalThread(
            initiative.homeProject,
            record,
            (cited) => `Please work on this goal: ${cited}\n`,
          );
      }}
    >
      {brief.active ? "Start another thread" : "Start work"}
    </Button>
  );
}
