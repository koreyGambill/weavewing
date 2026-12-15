import type { ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";

import { ComposerInlineControl } from "../../../components/ComposerToolbar";
import { MobileGoalsSheet, useMobileThreadGoals } from "./MobileGoalsContent";

/**
 * The composer's lasting ways into this thread's collaboration, beside Agents: Collaboration
 * opens everything with deferred, owed and history, which the row above the composer leaves
 * out once nothing waits, and Goals shows while the thread has any.
 */
export function CollaborationShortcuts(props: {
  readonly threadRef: ScopedThreadRef;
  readonly size: "regular" | "large";
  readonly onOpenCollaboration: () => void;
}) {
  const goals = useMobileThreadGoals(props.threadRef);
  const [goalsOpen, setGoalsOpen] = useState(false);
  // The sheet unmounts without closing when the goals go away, so it must not reopen on return.
  if (goals === null && goalsOpen) setGoalsOpen(false);
  return (
    <>
      <ComposerInlineControl
        size={props.size}
        icon="person.badge.clock"
        label="Collaboration"
        iconOnly
        showChevron={false}
        accessibilityHint="Shows this thread's questions, answers, tasks and decisions, with deferred, owed and history, and other threads waiting on you"
        onPress={props.onOpenCollaboration}
      />
      {goals === null ? null : (
        <ComposerInlineControl
          size={props.size}
          icon="target"
          label="Goals"
          iconOnly
          showChevron={false}
          accessibilityHint="Shows this thread's goals and who works on them"
          onPress={() => setGoalsOpen(true)}
        />
      )}
      {goalsOpen && goals !== null ? (
        <MobileGoalsSheet goals={goals} onClose={() => setGoalsOpen(false)} />
      ) : null}
    </>
  );
}
