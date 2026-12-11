import type { ScheduledTaskDraftPreset } from "../settings/scheduledTasksSettings.logic";

/**
 * A ready-made automation the editor opens filled in; nothing is saved until the user saves.
 * Templates watch all projects (`eventProjectIds: null`), since they suit any thread.
 */
export interface AutomationTemplate {
  readonly label: string;
  readonly detail: string;
  readonly preset: ScheduledTaskDraftPreset;
}

export const AUTOMATION_TEMPLATES: ReadonlyArray<AutomationTemplate> = [
  {
    label: "Checkpoint before compaction",
    detail: "At 80% context, the thread records its state",
    preset: {
      title: "Checkpoint before compaction",
      prompt:
        "Your context is about 80% full. Before it is compacted, update this thread's record with the current goal, the state of the work and the next step, and confirm the goals of any initiative this thread helps are still right. Then continue what you were doing.",
      scheduleMode: "event",
      eventKind: "run_ended",
      eventProjectIds: null,
      eventContextPercent: "80",
      threadMode: "triggering_thread",
    },
  },
  {
    label: "Tool reminder",
    detail: "Every 20 turns, unless question_ask was used",
    preset: {
      title: "Tool reminder",
      prompt:
        "Reminder only: question_ask exists for decisions that are the user's to make. Use it only if you have such a decision now; otherwise carry on.",
      scheduleMode: "event",
      eventKind: "run_ended",
      eventProjectIds: null,
      eventEveryTurns: "20",
      eventUnlessToolUsed: "question_ask",
      threadMode: "triggering_thread",
    },
  },
];
