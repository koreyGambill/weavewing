import type { ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";
import { View } from "react-native";

import {
  useThreadQuestionsWorkspace,
  useWaitingCardsEnabled,
} from "../../../state/thread-questions";
import { WaitingTaskCard } from "./ThreadTaskCard";

/**
 * The user tasks one `list_update` or `list_rewrite` call filed, where the agent filed them. Shows
 * the call's own tool row while waiting cards are off or the tasks are not loaded.
 */
export function ThreadTaskChatRows(props: {
  readonly threadRef: ScopedThreadRef;
  readonly taskRefs: ReadonlyArray<string>;
  readonly workspaceRoot: string | null;
  readonly renderToolRow: () => ReactNode;
}) {
  const cardsOn = useWaitingCardsEnabled(props.threadRef.environmentId) === true;
  const { workspace } = useThreadQuestionsWorkspace(props.threadRef);
  if (!cardsOn || workspace == null) return props.renderToolRow();
  return (
    <View className="gap-2 py-1">
      {props.taskRefs.map((ref) => (
        <WaitingTaskCard
          key={ref}
          threadRef={props.threadRef}
          taskRef={ref}
          workspaceRoot={props.workspaceRoot}
        />
      ))}
    </View>
  );
}
