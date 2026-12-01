import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  artifactContentParts,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ArtifactAnswer,
  type ArtifactQuestion,
  type ScopedThreadRef,
  type ThreadArtifactVersion,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { cn } from "../../../lib/cn";
import { readEnvironmentScope } from "../../../state/session";
import { threadArtifactAnswer, useArtifactAnswerWorkspace } from "../../../state/thread-questions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { composerDraftsLoadedAtom } from "../../../state/use-composer-drafts";
import { OptionRow } from "../questions/ThreadQuestionCard";
import { toggleQuestionOption } from "../questions/questionCard.logic";
import { stageArtifactAnswers, useArtifactAnswerIdsInComposer } from "./artifactAnswerComposer";
import {
  ARTIFACT_ANSWER_STATUS_LABELS,
  artifactAnswerRecord,
  artifactAnswerRecords,
  artifactAnswerSaveFailure,
  artifactAnswerStatus,
  artifactAnswersSync,
  artifactAnswersToSave,
  sameArtifactAnswer,
  type ArtifactAnswerDraft,
  type ArtifactAnswersSync,
  type ArtifactAnswerStatus,
} from "./artifactAnswers.logic";

const STATUS_TONES: Record<ArtifactAnswerStatus, { pill: string; text: string }> = {
  unsaved: { pill: "bg-adaptive-amber-500-a12-a16", text: "text-adaptive-amber-700-300" },
  sent: { pill: "bg-adaptive-emerald-500-a12-a16", text: "text-adaptive-emerald-700-300" },
  "in-composer": { pill: "bg-adaptive-sky-500-a12-a16", text: "text-adaptive-sky-700-300" },
  saved: { pill: "bg-subtle", text: "text-foreground-secondary" },
  unanswered: { pill: "bg-subtle", text: "text-foreground-muted" },
};

const NO_ANSWER: ArtifactAnswerDraft = { chosenOptionIds: [], notes: "" };
type AnswerEdit = Partial<ArtifactAnswerDraft> & { readonly basedOn: string };
const savedAnswerKey = (answer: ArtifactAnswer | undefined) =>
  JSON.stringify([
    answer?.draftRevision,
    answer?.submittedAt,
    answer?.chosenOptionIds,
    answer?.notes,
  ]);

interface EditorNotice {
  readonly tone: "default" | "danger";
  readonly message: string;
}

/**
 * The latest version of a Markdown artifact with its embedded questions answerable: choices and
 * notes are edited here and checked against the saved answers before writing them. The saved
 * answers are added to the thread's composer, which sends them. Mount it keyed by thread, artifact
 * and version, so unsaved edits never carry over to another one.
 */
export function ArtifactAnswerEditor(props: {
  readonly threadRef: ScopedThreadRef;
  readonly artifactId: string;
  readonly version: ThreadArtifactVersion;
  readonly markdown: (text: string) => ReactNode;
  /** Reads the artifact's latest version again, which replaces this one. */
  readonly onShowLatest: () => void;
}) {
  const { threadRef, artifactId, version } = props;
  const { workspace, refresh, refreshForStage, error } = useArtifactAnswerWorkspace(threadRef);
  const canAnswer = useAtomValue(threadArtifactAnswer.permissionAtom(threadRef.environmentId));
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const save = useAtomCommand(threadArtifactAnswer, { reportFailure: false });
  const inComposer = useArtifactAnswerIdsInComposer(threadRef);
  const [drafts, setDrafts] = useState<Readonly<Record<string, AnswerEdit>>>({});
  const [busy, setBusy] = useState<"save" | "stage" | null>(null);
  const working = useRef(false);
  const [notice, setNotice] = useState<EditorNotice | null>(null);
  // After a conflict, the revision the server reported; saving waits until the read reaches it.
  const [awaitedRevision, setAwaitedRevision] = useState<number | null>(null);

  const sync = artifactAnswersSync(workspace, artifactId, version.version);
  const current = sync.kind === "ready" ? sync.version : null;
  const revision = workspace?.revision ?? null;
  const caughtUp = awaitedRevision === null || (revision !== null && revision >= awaitedRevision);
  const editable = current !== null && error === null && canAnswer && !busy;
  const edits = Object.entries(drafts);
  const edited = edits.length > 0;
  const needsReview =
    current !== null &&
    edits.some(([id, edit]) => edit.basedOn !== savedAnswerKey(current.answers[id]));
  const records =
    current === null ? [] : artifactAnswerRecords(threadRef.threadId, artifactId, current);
  const unstaged = records.filter((record) => !inComposer.has(record.contextId));
  const hasAccess = () =>
    readEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope) &&
    readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);

  const saveAnswers = async () => {
    if (
      current === null ||
      revision === null ||
      !edited ||
      !editable ||
      !caughtUp ||
      needsReview ||
      working.current ||
      !hasAccess()
    )
      return;
    working.current = true;
    setBusy("save");
    setNotice(null);
    const result = await save({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        id: artifactId,
        version: current.version,
        expectedRevision: revision,
        answers: artifactAnswersToSave(
          Object.fromEntries(
            edits.map(([id, edit]) => [id, { ...NO_ANSWER, ...current.answers[id], ...edit }]),
          ),
        ),
      },
    });
    working.current = false;
    setBusy(null);
    if (AsyncResult.isSuccess(result)) {
      setDrafts({});
      setAwaitedRevision(null);
      setNotice({
        tone: "default",
        message: "Answers saved. Add them to the composer to send them.",
      });
      return;
    }
    const failure = artifactAnswerSaveFailure(squashAtomCommandFailure(result));
    if (failure.kind === "denied") {
      setNotice({
        tone: "danger",
        message: "This connection can no longer answer artifact questions. Your edits are kept.",
      });
      return;
    }
    refresh();
    if (failure.kind === "conflict") {
      setAwaitedRevision(failure.currentRevision ?? revision + 1);
      setNotice({
        tone: "danger",
        message:
          "The answers changed since this view loaded. Your edits are kept; review them, then save again.",
      });
      return;
    }
    setNotice({
      tone: "danger",
      message: `Answers did not save. ${failure.message} Your edits are kept.`,
    });
  };

  const addToComposer = async () => {
    if (
      !editable ||
      edited ||
      !draftsLoaded ||
      unstaged.length === 0 ||
      working.current ||
      !hasAccess()
    )
      return;
    working.current = true;
    setBusy("stage");
    setNotice(null);
    const fresh = await refreshForStage();
    working.current = false;
    setBusy(null);
    if (!hasAccess()) return;
    const latest = artifactAnswersSync(fresh, artifactId, version.version);
    if (latest.kind !== "ready") {
      setNotice({
        tone: "danger",
        message:
          latest.kind === "newer"
            ? `Version ${latest.latest} is now the latest. Show it before adding answers.`
            : "Could not confirm the saved answers. Try again.",
      });
      return;
    }
    const freshRecords = artifactAnswerRecords(threadRef.threadId, artifactId, latest.version);
    if (
      freshRecords.length !== records.length ||
      records.some(
        (record, index) =>
          record.contextId !== freshRecords[index]?.contextId ||
          !sameArtifactAnswer(freshRecords[index], record),
      )
    ) {
      setNotice({
        tone: "default",
        message: "The saved answers changed. Review them before adding them.",
      });
      return;
    }
    const outcome = stageArtifactAnswers(threadRef, freshRecords);
    setNotice(
      outcome === "full"
        ? { tone: "danger", message: "The message has too many references to add these answers." }
        : {
            tone: "default",
            message: `${records.length} ${records.length === 1 ? "answer is" : "answers are"} in the composer. Send your message there.`,
          },
    );
  };

  const question = (entry: ArtifactQuestion) => {
    const saved: ArtifactAnswer | undefined = (current ?? version).answers[entry.id];
    const draft = drafts[entry.id];
    const shown = { ...NO_ANSWER, ...saved, ...draft };
    const record =
      current === null
        ? null
        : artifactAnswerRecord(threadRef.threadId, artifactId, current, entry, saved);
    const status = artifactAnswerStatus(
      draft !== undefined,
      saved,
      record !== null && inComposer.has(record.contextId),
    );
    const edit = (change: Partial<ArtifactAnswerDraft>) =>
      setDrafts((all) => ({
        ...all,
        [entry.id]: { basedOn: savedAnswerKey(saved), ...all[entry.id], ...change },
      }));
    return (
      <QuestionEditor
        question={entry}
        status={status}
        answer={shown}
        editable={editable}
        markdown={props.markdown}
        onChoose={(optionId) =>
          edit({ chosenOptionIds: toggleQuestionOption(entry, shown.chosenOptionIds, optionId) })
        }
        onNotes={(notes) => edit({ notes })}
      />
    );
  };

  return (
    <>
      {artifactContentParts(version.content, version.questions).map(
        ({ part, question: entry }, index) => (
          <View key={entry ? `question:${entry.id}` : `tail:${index}`} className="gap-3">
            {part.trim() ? props.markdown(part) : null}
            {entry ? question(entry) : null}
          </View>
        ),
      )}
      <SyncNote
        sync={sync}
        error={error}
        canAnswer={canAnswer}
        caughtUp={caughtUp}
        onRetry={refresh}
        onShowLatest={props.onShowLatest}
      />
      {needsReview && editable && caughtUp ? (
        <View className="items-start gap-2 px-1">
          <Text className="font-sans text-xs text-foreground-secondary">
            A saved answer changed. The fields you left alone show the saved values. Review your
            edits before saving.
          </Text>
          <Button
            label="Review edits"
            size="compact"
            onPress={() => {
              if (current === null || !hasAccess()) return;
              setDrafts(
                Object.fromEntries(
                  edits.map(([id, edit]) => [
                    id,
                    { ...edit, basedOn: savedAnswerKey(current.answers[id]) },
                  ]),
                ),
              );
            }}
          />
        </View>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-2 px-1">
        <Button
          label={busy === "save" ? "Saving…" : "Save answers"}
          tone={edited && editable && caughtUp && !needsReview ? "primary" : "secondary"}
          size="compact"
          disabled={!edited || !editable || !caughtUp || needsReview}
          onPress={() => void saveAnswers()}
        />
        <Button
          label={busy === "stage" ? "Checking…" : "Add to composer"}
          accessibilityLabel={`Add ${unstaged.length} saved ${unstaged.length === 1 ? "answer" : "answers"} to the composer`}
          accessibilityHint="Adds the saved answers to your next message. Nothing is sent until you send it."
          size="compact"
          disabled={unstaged.length === 0 || edited || !editable || !draftsLoaded}
          onPress={() => void addToComposer()}
        />
      </View>
      {edited && unstaged.length > 0 ? (
        <Text className="px-1 font-sans text-xs text-foreground-muted">
          Save your edits before adding answers to the composer.
        </Text>
      ) : null}
      {notice === null ? null : (
        <Notice
          tone={notice.tone}
          message={notice.message}
          dismissLabel="Dismiss message"
          onDismiss={() => setNotice(null)}
        />
      )}
    </>
  );
}

function SyncNote(props: {
  readonly sync: ArtifactAnswersSync;
  readonly error: string | null;
  readonly canAnswer: boolean;
  readonly caughtUp: boolean;
  readonly onRetry: () => void;
  readonly onShowLatest: () => void;
}) {
  const { sync } = props;
  let text: string | null = null;
  let action: { readonly label: string; readonly onPress: () => void } | null = null;
  if (sync.kind === "newer") {
    text = `Version ${sync.latest} is now the latest, and answers go on it. Edits here stay until you show it.`;
    action = { label: "Show latest", onPress: props.onShowLatest };
  } else if (sync.kind === "missing") {
    text = "This artifact is no longer in the thread.";
  } else if (sync.kind === "loading" || !props.caughtUp || props.error !== null) {
    text = props.error === null ? "Loading answers…" : `Could not load answers. ${props.error}`;
    if (props.error !== null) action = { label: "Try again", onPress: props.onRetry };
  } else if (!props.canAnswer) {
    text = "This connection cannot answer artifact questions.";
  }
  if (text === null) return null;
  return (
    <View className="items-start gap-2 px-1">
      <Text selectable className="font-sans text-xs text-foreground-secondary">
        {text}
      </Text>
      {action ? <Button label={action.label} size="compact" onPress={action.onPress} /> : null}
    </View>
  );
}

function QuestionEditor(props: {
  readonly question: ArtifactQuestion;
  readonly status: ArtifactAnswerStatus;
  readonly answer: ArtifactAnswerDraft;
  readonly editable: boolean;
  readonly markdown: (text: string) => ReactNode;
  readonly onChoose: (optionId: string) => void;
  readonly onNotes: (notes: string) => void;
}) {
  const { question, answer } = props;
  const tone = STATUS_TONES[props.status];
  return (
    <View className="gap-3 rounded-2xl border border-border-subtle bg-card px-3.5 py-3">
      <View className="flex-row items-start gap-2">
        <Text selectable className="min-w-0 flex-1 font-t3-medium text-sm text-foreground">
          {question.prompt}
        </Text>
        <View className={cn("shrink-0 rounded-full px-2.5 py-1", tone.pill)}>
          <Text className={cn("font-t3-bold text-2xs", tone.text)}>
            {ARTIFACT_ANSWER_STATUS_LABELS[props.status]}
          </Text>
        </View>
      </View>
      {question.details ? props.markdown(question.details) : null}
      {question.options.length > 0 ? (
        <View accessibilityRole={question.multiSelect ? undefined : "radiogroup"} className="gap-2">
          {question.multiSelect ? (
            <Text className="font-sans text-xs text-foreground-muted">Choose any that apply</Text>
          ) : null}
          {question.options.map((option) => (
            <OptionRow
              key={option.id}
              label={option.label}
              description={option.description}
              recommended={question.recommendedOptionIds.includes(option.id)}
              selected={answer.chosenOptionIds.includes(option.id)}
              multiSelect={question.multiSelect}
              disabled={!props.editable}
              onPress={() => props.onChoose(option.id)}
            />
          ))}
        </View>
      ) : null}
      <TextInput
        accessibilityLabel={`Notes for ${question.prompt}`}
        placeholder="Add an answer, a constraint, or a reason…"
        value={answer.notes}
        editable={props.editable}
        multiline
        className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
        onChangeText={props.onNotes}
      />
    </View>
  );
}
