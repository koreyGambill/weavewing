import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ThreadId,
  type ThreadNote,
} from "@t3tools/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { persistThreadNote, saveThreadNote, threadNoteGet } from "../../state/thread-notes";
import {
  discardNoteDraft,
  editNoteDraft,
  noteDraftChanged,
  noteDraftConflicts,
  saveNoteDraft,
  startNoteDraft,
  useNoteDraft,
} from "./threadNoteDraft";

const CONFLICT_MESSAGE =
  "This note changed elsewhere after you started editing. Copy your text, then discard your draft to see the latest note.";

type ThreadNoteSheetProps = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onClose: () => void;
};

export function ThreadNoteSheet(props: ThreadNoteSheetProps) {
  const { environmentId, threadId } = props;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return (
    <Sheet title="Personal note" onClose={props.onClose}>
      {canRead ? (
        <ThreadNoteContent
          key={scopedThreadKey(environmentId, threadId)}
          environmentId={environmentId}
          threadId={threadId}
        />
      ) : (
        <FitSheet header={null} contentContainerClassName="px-5 pt-2">
          <AppText className="text-sm text-foreground-muted">
            You need read access to see this note.
          </AppText>
        </FitSheet>
      )}
    </Sheet>
  );
}

function ThreadNoteContent(props: Pick<ThreadNoteSheetProps, "environmentId" | "threadId">) {
  const { environmentId, threadId } = props;
  const key = scopedThreadKey(environmentId, threadId);
  const canWrite = useAtomValue(saveThreadNote.permissionAtom(environmentId));
  // A successful save is newer than the sheet's last read. Reopening reads from the server.
  const [savedNote, setSavedNote] = useState<ThreadNote | null>(null);
  const query = useEnvironmentQuery(
    savedNote === null ? threadNoteGet({ environmentId, input: { threadId } }) : null,
  );
  const draft = useNoteDraft(key);
  const note = savedNote ?? query.successResult?.value ?? null;
  const conflict = draft !== null && noteDraftConflicts(draft, savedNote ?? query.data);

  const save = async () => {
    if (!canWrite || conflict) return;
    const saved = await saveNoteDraft(key, (input) => persistThreadNote(environmentId, input));
    if (saved !== null) setSavedNote(saved);
  };
  const discard = (message: string) => {
    if (draft === null) return;
    const finish = () => {
      if (conflict) {
        if (savedNote === null) query.refresh();
        else setSavedNote(null);
      }
      discardNoteDraft(key);
    };
    if (!noteDraftChanged(draft)) return finish();
    Dialog.confirm({
      title: "Discard your changes?",
      message,
      confirmText: "Discard",
      destructive: true,
      onConfirm: finish,
    });
  };

  const status = draft
    ? draft.saving
      ? "Saving…"
      : noteDraftChanged(draft)
        ? "Unsaved"
        : "Editing"
    : note?.revision
      ? "Saved"
      : null;

  return (
    <FitSheet
      header={null}
      avoidsKeyboard={draft !== null}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerClassName="gap-3 px-5 pt-2"
      footer={
        draft ? (
          <View className="flex-row gap-3">
            <View className="flex-1">
              <Button
                label="Cancel"
                fullWidth
                disabled={draft.saving}
                onPress={() => discard("Your unsaved note text will be lost.")}
              />
            </View>
            <View className="flex-1">
              <Button
                label="Save"
                tone="primary"
                fullWidth
                loading={draft.saving}
                disabled={!canWrite || conflict || draft.saving || !noteDraftChanged(draft)}
                onPress={() => void save()}
              />
            </View>
          </View>
        ) : undefined
      }
    >
      {status ? (
        <AppText
          accessibilityLiveRegion="polite"
          className="text-xs text-foreground-muted"
          textRole="footnote"
        >
          {status}
        </AppText>
      ) : null}
      {draft ? (
        <>
          {conflict ? (
            <View className="gap-2">
              <Notice tone="danger" icon="exclamationmark.triangle" message={CONFLICT_MESSAGE} />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label="Copy my text"
                  size="compact"
                  onPress={() =>
                    void tryCopyTextWithHaptic(draft.text, { target: "personal note" })
                  }
                />
                <Button
                  label="Discard my draft"
                  tone="danger"
                  size="compact"
                  onPress={() => discard("Copy your text first if you want to keep it.")}
                />
              </View>
            </View>
          ) : draft.error ? (
            <Notice tone="danger" icon="exclamationmark.triangle" message={draft.error.message} />
          ) : !canWrite ? (
            <Notice message="Your access to this environment is read-only, so this draft cannot be saved." />
          ) : null}
          <AppTextInput
            multiline
            autoFocus
            scrollEnabled={false}
            accessibilityLabel="Personal note"
            value={draft.text}
            editable={!draft.saving}
            onChangeText={(text) => editNoteDraft(key, text)}
            placeholder="Write a note for this thread…"
            textAlignVertical="top"
            className="min-h-48 rounded-xl bg-subtle px-4 py-3 text-base"
          />
        </>
      ) : note === null && query.error ? (
        <View className="items-start gap-2">
          <AppText selectable className="text-sm text-danger-foreground">
            {query.error}
          </AppText>
          <Button label="Try again" onPress={query.refresh} />
        </View>
      ) : note === null ? (
        <AppText className="text-sm text-foreground-muted">Loading note…</AppText>
      ) : (
        <>
          {note.text.trim() === "" ? (
            <AppText className="text-sm text-foreground-muted">
              No note for this thread yet.
            </AppText>
          ) : (
            <AppText selectable className="text-base">
              {note.text}
            </AppText>
          )}
          {canWrite ? (
            <View className="items-start">
              <Button
                label={note.text.trim() === "" ? "Write note" : "Edit"}
                icon="square.and.pencil"
                onPress={() => startNoteDraft(key, note)}
              />
            </View>
          ) : (
            <AppText className="text-sm text-foreground-muted">
              Your access to this environment is read-only.
            </AppText>
          )}
        </>
      )}
    </FitSheet>
  );
}
