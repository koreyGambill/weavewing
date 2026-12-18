import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { trackedAnswerArtifactId, type ScopedThreadRef, type TrackedAsk } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { threadUpdateAsk } from "../../../state/tracked-answers";
import { useAtomCommand } from "../../../state/use-atom-command";
import { QuestionText } from "../PendingUserInputCard";

function Detail(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="gap-0.5">
      <Text className="font-sans text-xs text-foreground-muted">{props.label}</Text>
      {props.children}
    </View>
  );
}

const WAITING_NOTE: Partial<Record<TrackedAsk["state"], string>> = {
  queued: "Asked in a queued message. The agent owes an answer once it sends.",
  owed: "The agent owes an answer.",
};

/**
 * One tracked ask: the question, the latest answer and its pointer to more, with Got it while
 * the answer waits to be read and Reopen once closed. A device that cannot change the thread
 * reads it without either.
 */
export function TrackedAnswerCard(props: {
  readonly threadRef: ScopedThreadRef;
  readonly ask: TrackedAsk;
  /** Resolves relative file links in the answer. */
  readonly workspaceRoot: string | null;
  /** The ask the server returned after Got it or Reopen. */
  readonly onChanged: (ask: TrackedAsk) => void;
  /** Shows the artifact the answer's More points to. */
  readonly onOpenArtifact: (artifactId: string) => void;
}) {
  const { ask, threadRef } = props;
  const answer = ask.answers.at(-1);

  return (
    <View className="gap-3 rounded-2xl border border-border-subtle bg-card px-3.5 py-3">
      <Detail label={ask.about ? `Follow-up on ${ask.about.ref}` : "Asked in your message"}>
        <Text selectable className="font-sans text-sm text-foreground">
          {ask.question}
        </Text>
      </Detail>
      {WAITING_NOTE[ask.state] === undefined ? null : (
        <Text className="font-sans text-sm text-foreground-secondary">
          {WAITING_NOTE[ask.state]}
        </Text>
      )}
      {answer === undefined ? null : (
        <Detail label={ask.state === "owed" ? "Earlier answer" : "Answer"}>
          <QuestionText
            markdown={answer.text}
            environmentId={threadRef.environmentId}
            threadId={threadRef.threadId}
            workspaceRoot={props.workspaceRoot}
            setDirection={undefined}
          />
        </Detail>
      )}
      <TrackedAnswerMore
        more={answer?.more}
        threadRef={threadRef}
        workspaceRoot={props.workspaceRoot}
        onOpenArtifact={props.onOpenArtifact}
      />
      <TrackedAnswerActions threadRef={threadRef} ask={ask} onChanged={props.onChanged} />
    </View>
  );
}

/** Renders supplemental Markdown or opens the artifact named by a saved answer revision. */
export function TrackedAnswerMore(props: {
  readonly more: string | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly onOpenArtifact: (artifactId: string) => void;
}) {
  const more = props.more?.trim();
  if (!more) return null;
  const artifactId = trackedAnswerArtifactId(more);
  return (
    <Detail label="More">
      {artifactId !== null ? (
        <View className="items-start gap-1">
          <Button
            label="Open artifact"
            icon="doc.text"
            size="compact"
            accessibilityLabel={`Open artifact ${artifactId}`}
            onPress={() => props.onOpenArtifact(artifactId)}
          />
          <Text selectable className="font-mono text-xs text-foreground-muted">
            {artifactId}
          </Text>
        </View>
      ) : (
        <QuestionText
          markdown={more}
          environmentId={props.threadRef.environmentId}
          threadId={props.threadRef.threadId}
          workspaceRoot={props.workspaceRoot}
          setDirection={undefined}
        />
      )}
    </Detail>
  );
}

/** Offers the explicit close or reopen action when the ask and device allow it. */
export function TrackedAnswerActions(props: {
  readonly threadRef: ScopedThreadRef;
  readonly ask: TrackedAsk;
  readonly onChanged?: (ask: TrackedAsk) => void;
}) {
  const { ask, threadRef } = props;
  const canUpdate = useAtomValue(threadUpdateAsk.permissionAtom(threadRef.environmentId));
  const update = useAtomCommand(threadUpdateAsk, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = ask.state === "answered" ? "close" : ask.state === "closed" ? "reopen" : null;

  const write = async (next: "close" | "reopen") => {
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, id: ask.id, action: next },
    });
    setBusy(false);
    if (result._tag === "Success") props.onChanged?.(result.value);
    else if (!isAtomCommandInterrupted(result))
      setError(`Could not save: ${String(squashAtomCommandFailure(result))}`);
  };
  return (
    <>
      {error === null ? null : (
        <Text selectable className="font-sans text-sm text-danger-foreground">
          {error}
        </Text>
      )}
      {action === null ? null : !canUpdate ? (
        <Text className="font-sans text-xs text-foreground-muted">
          This device can read answers here but not change them.
        </Text>
      ) : (
        <View className="flex-row flex-wrap justify-end gap-2">
          {action === "close" ? (
            <Button
              label="Got it"
              accessibilityLabel={`Got it: ${ask.id}`}
              accessibilityHint="Closes this answer. It stays under History. Nothing is sent to the agent."
              tone="primary"
              loading={busy}
              onPress={() => void write("close")}
            />
          ) : (
            <Button
              label="Reopen"
              accessibilityLabel={`Reopen ${ask.id}`}
              accessibilityHint="Shows this answer as new again. Nothing is sent to the agent."
              loading={busy}
              onPress={() => void write("reopen")}
            />
          )}
        </View>
      )}
    </>
  );
}
