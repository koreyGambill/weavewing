import type { ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";
import { View } from "react-native";

import { ComposerInlineControl } from "../../../components/ComposerToolbar";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { useThreadShell } from "../../../state/entities";
import { useWaitingCardsEnabled } from "../../../state/thread-questions";
import { flaggedPhrase, openFlagCount } from "./waitingStrip.logic";
import { MobileGoalsSheet, useMobileThreadGoals } from "./MobileGoalsContent";

/**
 * The composer's lasting ways into this thread's collaboration, beside Agents: Collaboration
 * opens everything with deferred, owed and history, which the row above the composer leaves
 * out once nothing waits, and Goals shows while the thread has any. Open flagged passages put a
 * quiet dot on Collaboration, since they add no control of their own and ask nothing.
 */
export function CollaborationShortcuts(props: {
  readonly threadRef: ScopedThreadRef;
  readonly size: "regular" | "large";
  readonly onOpenCollaboration: () => void;
}) {
  const goals = useMobileThreadGoals(props.threadRef);
  const cardsOn = useWaitingCardsEnabled(props.threadRef.environmentId) === true;
  const flagRows = useThreadShell(props.threadRef)?.waitingFlags;
  const flagged = cardsOn ? openFlagCount(flagRows) : 0;
  const [goalsOpen, setGoalsOpen] = useState(false);
  // The sheet unmounts without closing when the goals go away, so it must not reopen on return.
  if (goals === null && goalsOpen) setGoalsOpen(false);
  return (
    <>
      <ComposerInlineControl
        size={props.size}
        icon="person.badge.clock"
        {...(flagged === 0
          ? {}
          : {
              renderIcon: (size: number) => (
                <View>
                  <SymbolView
                    name="person.badge.clock"
                    size={size}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                  <View className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary" />
                </View>
              ),
            })}
        label="Collaboration"
        accessibilityLabel={
          flagged === 0 ? "Collaboration" : `Collaboration, ${flaggedPhrase(flagged)}`
        }
        iconOnly
        showChevron={false}
        accessibilityHint="Shows this thread's questions, answers and tasks, with deferred, owed and history, and other threads waiting on you"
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
