import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { threadQuestionUpdate, type QuestionThreadRef } from "../../../state/thread-questions";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { QuestionDismissedEntry } from "./questionDismissedRows";

/** Where the user dismissed a question in the chat; Undo reopens it without starting a turn. */
export function QuestionDismissedRow(props: {
  readonly threadRef: QuestionThreadRef;
  readonly dismissal: QuestionDismissedEntry;
}) {
  const { environmentId, threadId } = props.threadRef;
  const { questionId, questionRef, title } = props.dismissal;
  const canAct = useAtomValue(threadQuestionUpdate.permissionAtom(environmentId));
  const update = useAtomCommand(threadQuestionUpdate);
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    setBusy(true);
    await update({ environmentId, input: { threadId, id: questionId, state: "open" } });
    setBusy(false);
  };
  return (
    <View className="flex-row items-center justify-center gap-1 px-2 py-1">
      <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
        You dismissed {questionRef} · {title}
      </Text>
      <Button
        label="Undo"
        size="compact"
        tone="text"
        accessibilityLabel={`Undo dismissing ${questionRef}`}
        accessibilityHint="Reopens the question. It returns to your count and starts no turn."
        disabled={!canAct || busy}
        onPress={() => void undo()}
      />
    </View>
  );
}
