import type { ScopedThreadRef, TrackedAnswer, TrackedAsk } from "@weave/contracts";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Sheet } from "../../../components/ui/Sheet";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { requestThreadMessageJump } from "../threadMessageJump";
import { AnswerArtifact } from "./AnswerArtifact";
import { TrackedAnswerActions, TrackedAnswerMore } from "./TrackedAnswerCard";

/** The question reference and supplemental content beside an answer in chat. */
export function TrackedAnswerReplyDetails(props: {
  readonly threadRef: ScopedThreadRef;
  readonly ask: TrackedAsk;
  readonly answer: TrackedAnswer;
  readonly workspaceRoot: string | null;
  readonly inline?: boolean;
}) {
  const { threadRef, answer, workspaceRoot } = props;
  const [previewOpen, setPreviewOpen] = useState(false);
  const [artifactId, setArtifactId] = useState<string | null>(null);
  const [change, setChange] = useState<{ from: TrackedAsk; to: TrackedAsk }>();
  const ask = change?.from === props.ask ? change.to : props.ask;
  const latest = ask.answers.at(-1)?.n === answer.n;
  const status =
    !latest || ask.state === "owed"
      ? "Earlier answer"
      : ask.state === "closed"
        ? "Read"
        : ask.state === "withdrawn"
          ? "Withdrawn"
          : null;
  const { bottom } = useSafeAreaInsets();
  const more = (
    <TrackedAnswerMore
      more={answer.more}
      threadRef={threadRef}
      workspaceRoot={workspaceRoot}
      onOpenArtifact={setArtifactId}
    />
  );

  return (
    <View className="gap-1">
      <View className="flex-row flex-wrap items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Preview question ${ask.id}`}
          accessibilityState={{ expanded: previewOpen }}
          className="min-h-11 min-w-11 justify-center active:opacity-70"
          onPress={() => setPreviewOpen((open) => !open)}
        >
          <Text className="font-weave-medium text-sm text-primary-text">↩ {ask.id}</Text>
        </Pressable>
        {status === null ? null : (
          <Text className="font-sans text-xs text-foreground-muted">{status}</Text>
        )}
      </View>
      {previewOpen ? (
        <View className="gap-2 rounded-xl border border-border-subtle bg-card px-3 py-2">
          <Text selectable className="font-sans text-sm text-foreground">
            {ask.question}
          </Text>
          <Button
            label="Go to question"
            tone="text"
            size="row"
            onPress={() => {
              setPreviewOpen(false);
              requestThreadMessageJump(
                scopedThreadKey(threadRef.environmentId, threadRef.threadId),
                ask.askedInMessageId,
              );
            }}
          />
          {latest ? (
            <TrackedAnswerActions
              threadRef={threadRef}
              ask={ask}
              onChanged={(to) => setChange({ from: props.ask, to })}
            />
          ) : null}
          {props.inline ? more : null}
        </View>
      ) : null}
      {props.inline ? null : more}
      {artifactId === null ? null : (
        <Sheet title="Artifact" onClose={() => setArtifactId(null)}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            className="flex-1"
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: Math.max(20, bottom),
            }}
          >
            <AnswerArtifact
              threadRef={threadRef}
              artifactId={artifactId}
              workspaceRoot={workspaceRoot}
            />
          </ScrollView>
        </Sheet>
      )}
    </View>
  );
}
