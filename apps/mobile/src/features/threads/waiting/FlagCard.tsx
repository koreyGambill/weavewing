import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { threadFlagMarkInput } from "@weave/client-runtime/state/thread-flags";
import type {
  ScopedThreadRef,
  ThreadFlagWaitingRow,
  ThreadUpdateFlagInput,
} from "@weave/contracts";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { updateMessageFollowUp } from "../../../state/message-follow-ups";
import { threadUpdateFlag, useThreadFlagSource } from "../../../state/thread-flags";
import { useAtomCommand } from "../../../state/use-atom-command";
import { QuestionText } from "../PendingUserInputCard";
import { requestThreadMessageJump } from "../threadMessageJump";

/**
 * A flagged passage: the passage as it reads now, Copy, Save to Marks, and Got it, Dismiss or their
 * undo. None of them sends anything or starts a turn.
 */
export function FlagCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly flag: ThreadFlagWaitingRow;
  readonly workspaceRoot: string | null;
  /** Closes the sheet so the thread can scroll to the flagged message. */
  readonly onLeave: () => void;
}) {
  const { threadRef, flag } = props;
  const source = useThreadFlagSource(threadRef, flag.ref);
  const canUpdate = useAtomValue(threadUpdateFlag.permissionAtom(threadRef.environmentId));
  const canMark = useAtomValue(updateMessageFollowUp.permissionAtom(threadRef.environmentId));
  const update = useAtomCommand(threadUpdateFlag, { reportFailure: false });
  const mark = useAtomCommand(updateMessageFollowUp, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = source.data;
  // A copy has no place in the thread, so there is nothing to open or mark.
  const found = data !== null && "messageId" in data ? data : null;

  const write = async (action: ThreadUpdateFlagInput["action"]) => {
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: flag.ref, action },
    });
    setBusy(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result))
      setError(`Could not save: ${String(squashAtomCommandFailure(result))}`);
  };
  const save = async () => {
    if (found === null) return;
    setBusy(true);
    setError(null);
    const result = await mark({
      environmentId: threadRef.environmentId,
      input: threadFlagMarkInput(threadRef.threadId, found),
    });
    setBusy(false);
    if (result._tag === "Success") setSaved(true);
    else if (!isAtomCommandInterrupted(result))
      setError(`Could not save to Marks: ${String(squashAtomCommandFailure(result))}`);
  };

  return (
    <View className="gap-3 rounded-2xl border border-border-subtle bg-card px-3.5 py-3">
      {data !== null ? (
        <QuestionText
          markdown={data.text}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          workspaceRoot={props.workspaceRoot}
          setDirection={undefined}
        />
      ) : (
        <Text selectable className="font-sans text-sm text-foreground-secondary">
          {source.denied ? "This device can't read this thread." : (source.error ?? "Loading…")}
        </Text>
      )}
      {data !== null && found === null ? (
        <Text className="font-sans text-xs text-foreground-secondary">
          This passage isn't in the thread, so you're reading the copy saved when it was flagged.
        </Text>
      ) : null}
      {error === null ? null : (
        <Text selectable className="font-sans text-sm text-danger-foreground">
          {error}
        </Text>
      )}
      <View className="flex-row flex-wrap justify-end gap-2">
        {data === null ? null : (
          <>
            {/* A written passage is its own card, shown here whole; a message is scrolled to. */}
            {found?.flag.source.kind === "message" ? (
              <Button
                label="Open in thread"
                size="compact"
                onPress={() => {
                  props.onLeave();
                  requestThreadMessageJump(scopedThreadKey(threadRef), found.messageId);
                }}
              />
            ) : null}
            <Button
              label={copied ? "Copied" : "Copy"}
              size="compact"
              onPress={() =>
                void Clipboard.setStringAsync(data.text).then(
                  () => setCopied(true),
                  () => setError("Could not copy."),
                )
              }
            />
            {found === null ? null : (
              <Button
                label={saved ? "Saved to Marks" : "Save to Marks"}
                size="compact"
                disabled={!canMark || saved || busy}
                onPress={() => void save()}
              />
            )}
          </>
        )}
        {canUpdate ? (
          flag.state === "open" ? (
            <>
              <Button
                label="Dismiss"
                size="compact"
                accessibilityHint="Hides this flag. Nothing is sent to the agent."
                loading={busy}
                onPress={() => void write("dismiss")}
              />
              <Button
                label="Got it"
                tone="primary"
                size="compact"
                accessibilityHint="Marks this flag received. Nothing is sent to the agent."
                loading={busy}
                onPress={() => void write("receive")}
              />
            </>
          ) : (
            <Button
              label={flag.state === "received" ? "Undo Got it" : "Restore"}
              size="compact"
              loading={busy}
              onPress={() => void write(flag.state === "received" ? "unreceive" : "restore")}
            />
          )
        ) : null}
      </View>
    </View>
  );
}
