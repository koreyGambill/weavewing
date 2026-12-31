import { deadlineStore } from "@weave/client-runtime/clock";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  MESSAGE_BOOKMARK_NOTE_MAX_LENGTH,
  type EnvironmentId,
  type MessageFollowUp,
  type MessageFollowUpUpdateInput,
  type MessageId,
  type ThreadId,
  threadQuestionCitationSource,
} from "@weave/contracts";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { subscribeAppActive } from "../../lib/appState";
import { useNowAfter } from "../../lib/clock";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { updateMessageFollowUp, useThreadMessageFollowUps } from "../../state/message-follow-ups";
import { useAtomCommand } from "../../state/use-atom-command";
import { createInboxDismissal } from "../inbox/inboxDismissal";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { activeFollowUps, nextFollowUpDueMs, snoozedUntil } from "./followUpMarks.logic";
import { formatMessageTimestamp } from "./messageTimestamp";
import { requestThreadMessageJump } from "./threadMessageJump";

type ThreadTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type NoteEdit = {
  readonly thread: string;
  readonly bookmarkId: string;
  readonly text: string;
  readonly error: string | null;
};
/** The mark last finished or snoozed out of the open list, as it was before. */
type UndoableMark = {
  readonly thread: string;
  readonly mark: MessageFollowUp;
  readonly undone: "done" | "remind";
};
/** Older servers give marks no ID of their own. */
const followUpKey = (item: MessageFollowUp) => item.id ?? item.messageId;
export type MessageMarkKind = "bookmark" | "todo";
const markKinds = ["bookmark", "todo"] as const;
/**
 * The current time, moved on when the soonest snoozed to-do comes due, so a snoozed to-do
 * returns to open views on time, including after the app returns from the background.
 */
function useFollowUpClock(items: ReadonlyArray<MessageFollowUp> | null | undefined) {
  const [latestMs, setLatestMs] = useState(Date.now);
  const dueMs = nextFollowUpDueMs(items, latestMs);
  const nowMs = Math.max(latestMs, useNowAfter(dueMs));
  // Each pass moves the deadline to the next later reminder, so this settles.
  if (nowMs !== latestMs) setLatestMs(nowMs);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- background suspends timers, so the reminder deadline is re-checked on return
  useEffect(() => subscribeAppActive(deadlineStore(dueMs).refresh), [dueMs]);
  return nowMs;
}

/** This thread's open to-dos not snoozed, which the Marks control above the composer counts. */
export function useActiveThreadFollowUps(environmentId: EnvironmentId, threadId: ThreadId) {
  const { query } = useThreadMessageFollowUps(environmentId, threadId);
  const now = useFollowUpClock(query.data);
  return activeFollowUps(query.data, now);
}

export function MessageFollowUpButton(
  props: ThreadTarget & {
    readonly role: "user" | "assistant";
    readonly messageId: MessageId;
    readonly sourceThreadId: ThreadId;
    /** What the buttons name to a screen reader; a message when absent. */
    readonly noun?: string;
  },
) {
  const { environmentId, threadId, messageId, role, noun = "message" } = props;
  const { modern, supported, canWrite, query } = useThreadMessageFollowUps(
    environmentId,
    threadId,
    role,
  );
  const update = useAtomCommand(updateMessageFollowUp, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const existing = query.data?.find(
    (item) => item.messageId === messageId && item.anchor === undefined,
  );
  const activeKind = existing ? (existing.todo === false ? "bookmark" : "todo") : null;
  if (props.sourceThreadId !== threadId || !supported || (!canWrite && activeKind === null))
    return null;

  const disabled = !canWrite || busy || query.isPending || query.data === null;
  const toggle = async (kind: MessageMarkKind) => {
    if (disabled) return;
    setBusy(true);
    const result = await update({
      environmentId,
      input: {
        threadId,
        messageId,
        action:
          activeKind === kind
            ? "unflag"
            : existing
              ? kind === "todo"
                ? "todo"
                : "untodo"
              : "flag",
        ...(existing?.id ? { bookmarkId: existing.id } : {}),
        ...(modern && !existing ? { todo: kind === "todo" } : {}),
      },
    });
    if (result._tag === "Success") {
      query.refresh();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        kind === "bookmark" ? "Could not update bookmark" : "Could not update follow-up",
        error instanceof Error ? error.message : "Try again.",
      );
    }
    setBusy(false);
  };
  const from = noun === "message" ? "" : ` from ${noun}`;
  return markKinds.map((kind) => {
    const selected = kind === activeKind;
    const bookmark = kind === "bookmark";
    if ((bookmark && !modern) || (!canWrite && !selected)) return null;
    return (
      <Pressable
        key={kind}
        accessibilityRole="button"
        accessibilityLabel={
          bookmark
            ? selected
              ? `Remove bookmark${from}`
              : `Bookmark ${noun}`
            : selected
              ? `Remove follow-up flag${from}`
              : noun === "message"
                ? "Flag for follow-up"
                : `Flag ${noun} for follow-up`
        }
        accessibilityState={{ selected }}
        {...(bookmark || selected
          ? {}
          : { accessibilityHint: "Lists it under Marks above the message box" })}
        disabled={disabled}
        hitSlop={6}
        className="size-7 items-center justify-center active:opacity-60"
        onPress={() => void toggle(kind)}
      >
        <SymbolView
          name={
            bookmark ? (selected ? "bookmark.fill" : "bookmark") : selected ? "flag.fill" : "flag"
          }
          size={14}
          tintColorClassName={selected ? "accent-primary-text" : "accent-icon-muted"}
        />
      </Pressable>
    );
  });
}

/** A question card's bookmark and to-do; marking a question answers and reopens nothing. */
export function QuestionFollowUpButton(props: ThreadTarget & { readonly questionId: string }) {
  const { questions } = useThreadMessageFollowUps(props.environmentId, props.threadId, "assistant");
  if (!questions) return null;
  return (
    <View className="flex-row gap-2">
      <MessageFollowUpButton
        environmentId={props.environmentId}
        threadId={props.threadId}
        sourceThreadId={props.threadId}
        messageId={threadQuestionCitationSource(props.questionId)}
        role="assistant"
        noun={props.questionId}
      />
    </View>
  );
}

export function ThreadFollowUpsSheet(
  props: ThreadTarget & {
    readonly onClose: () => void;
    readonly kind: MessageMarkKind;
    /**
     * Marks: only the open to-dos not snoozed, each with Snooze, until the user shows the
     * snoozed and done ones too.
     */
    readonly marks?: boolean;
  },
) {
  const { environmentId, threadId, kind } = props;
  const { canWrite, notes, reminders, query } = useThreadMessageFollowUps(environmentId, threadId);
  const update = useAtomCommand(updateMessageFollowUp, { reportFailure: false });
  const [leavingTo, setLeavingTo] = useState<MessageId | null>(null);
  const [busy, setBusy] = useState(false);
  const thread = scopedThreadKey(environmentId, threadId);
  const [noteEdit, setNoteEdit] = useState<NoteEdit | null>(null);
  const [reminderFor, setReminderFor] = useState<MessageFollowUp | null>(null);
  const bookmarks = kind === "bookmark";
  const [showAll, setShowAll] = useState(false);
  const [undoable, setUndoable] = useState<UndoableMark | null>(null);
  const marks = props.marks === true && !bookmarks;
  const activeOnly = marks && !showAll;
  const canEditNotes = bookmarks && notes && canWrite;
  const noun = bookmarks ? "bookmarks" : activeOnly ? "open marks" : marks ? "marks" : "follow-ups";
  const now = useFollowUpClock(query.data);
  const items = activeOnly
    ? activeFollowUps(query.data, now)
    : (query.data?.filter((item) => (item.todo === false) === bookmarks) ?? []);
  // Bookmark IDs are unique only within one environment, so an edit belongs to its thread.
  const editing =
    canEditNotes &&
    leavingTo === null &&
    noteEdit?.thread === thread &&
    items.some((item) => item.id === noteEdit.bookmarkId)
      ? noteEdit
      : null;
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- clears the native dismissal fallback when the sheet unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const finish = (messageId: MessageId | null) => {
    props.onClose();
    if (messageId !== null)
      requestThreadMessageJump(scopedThreadKey(environmentId, threadId), messageId);
  };
  const openMessage = (messageId: MessageId) => {
    setLeavingTo(messageId);
    dismissal.arm(() => finish(messageId));
  };
  const changeDisabled = !canWrite || busy || query.isPending || leavingTo !== null;
  const change = async (
    item: MessageFollowUp,
    action: MessageFollowUpUpdateInput["action"],
    value?: { readonly note?: string; readonly remindAt?: string },
    onFailure?: (message: string) => void,
  ) => {
    if (changeDisabled) return false;
    setBusy(true);
    const result = await update({
      environmentId,
      input: {
        threadId,
        messageId: item.messageId,
        action,
        ...(item.id ? { bookmarkId: item.id } : {}),
        ...value,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      query.refresh();
      return true;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      const message = error instanceof Error ? error.message : "Try again.";
      if (onFailure) onFailure(message);
      else
        Dialog.alert(
          action === "remind" ? "Could not update reminder" : "Could not update follow-up",
          message,
        );
    }
    return false;
  };
  // A failed save keeps the editor and its text so the user can retry.
  const saveNote = async (item: MessageFollowUp, edit: NoteEdit, text: string) => {
    const saved = await change(item, "note", { note: text }, (error) => {
      setNoteEdit((current) => (current === edit ? { ...current, error } : current));
    });
    if (saved) setNoteEdit((current) => (current === edit ? null : current));
  };
  /** Finishes or snoozes a mark, which then leaves the open list, and offers to bring it back. */
  const putAway = async (
    mark: MessageFollowUp,
    undone: "done" | "remind",
    value?: { readonly remindAt: string },
  ) => {
    const changed = await change(mark, undone, value);
    if (changed && activeOnly) setUndoable({ thread, mark, undone });
  };
  const undo = async ({ mark, undone }: UndoableMark) => {
    // Without a time, "remind" ends the snooze.
    if (await change(mark, undone === "done" ? "reopen" : "remind")) setUndoable(null);
  };
  // A mark back in the list, such as one whose snooze has ended, has nothing left to undo.
  const offeredUndo =
    activeOnly &&
    undoable?.thread === thread &&
    !items.some((item) => followUpKey(item) === followUpKey(undoable.mark))
      ? undoable
      : null;
  const canRemind = reminders && canWrite;
  const editReminder = (item: MessageFollowUp) => {
    if (item.remindAt === undefined || activeOnly) {
      setReminderFor(item);
      return;
    }
    const snoozed = snoozedUntil(item, now) !== null;
    Dialog.alert(
      snoozed ? "Snoozed" : "Reminder",
      `${snoozed ? "Returns" : "Due"} ${formatMessageTimestamp(item.remindAt)}.`,
      [
        { text: "Change", onPress: () => setReminderFor(item) },
        {
          text: snoozed ? "Unsnooze" : "Remove reminder",
          style: "destructive",
          onPress: () => void change(item, "remind"),
        },
        { text: "Cancel", style: "cancel" },
      ],
    );
  };
  return (
    <Sheet
      title={bookmarks ? "Bookmarks" : marks ? "Marks" : "Follow-ups"}
      open={leavingTo === null}
      onClose={() => dismissal.complete(() => finish(leavingTo))}
    >
      <FitSheet
        header={null}
        keyboardShouldPersistTaps="always"
        contentContainerClassName="gap-2 px-4 pt-2"
      >
        {query.error ? (
          <View className="items-start gap-2">
            <AppText className="text-sm text-danger-foreground">{query.error}</AppText>
            <Button label="Try again" onPress={query.refresh} />
          </View>
        ) : query.data === null ? (
          <AppText className="text-sm text-foreground-muted">Loading {noun}…</AppText>
        ) : items.length === 0 ? (
          <AppText className="text-sm text-foreground-muted">No {noun} in this chat.</AppText>
        ) : (
          items.map((item) => {
            const snoozed = snoozedUntil(item, now);
            const itemEdit = editing !== null && editing.bookmarkId === item.id ? editing : null;
            const tooLong = (itemEdit?.text.length ?? 0) > MESSAGE_BOOKMARK_NOTE_MAX_LENGTH;
            return (
              <View key={followUpKey(item)} className="border-b border-border-subtle">
                <View className="flex-row items-center gap-2">
                  <Pressable
                    accessibilityRole="button"
                    disabled={leavingTo !== null || item.sourceGone === true}
                    className="min-h-11 flex-1 justify-center py-2 active:opacity-60"
                    onPress={() => openMessage(item.messageId)}
                  >
                    <AppText numberOfLines={3}>{item.excerpt || "Message without text"}</AppText>
                    {item.sourceGone ? (
                      <AppText className="text-sm text-foreground-muted">
                        No longer available
                      </AppText>
                    ) : null}
                    {item.note ? (
                      <AppText className="text-sm text-foreground-muted">{item.note}</AppText>
                    ) : null}
                    {reminders && item.remindAt !== undefined ? (
                      <AppText className="text-sm text-foreground-muted">
                        {snoozed === null ? "Reminder" : "Snoozed until"}{" "}
                        {formatMessageTimestamp(item.remindAt)}
                      </AppText>
                    ) : null}
                  </Pressable>
                  {canRemind && item.id !== undefined ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        activeOnly
                          ? "Snooze"
                          : snoozed !== null
                            ? "Change or unsnooze"
                            : item.remindAt === undefined
                              ? "Set reminder"
                              : "Change or remove reminder"
                      }
                      {...(activeOnly
                        ? { accessibilityHint: "Hides it from Marks until the time you choose" }
                        : {})}
                      disabled={changeDisabled}
                      className="size-11 items-center justify-center active:opacity-60"
                      onPress={() => editReminder(item)}
                    >
                      <SymbolView
                        name="clock"
                        size={19}
                        tintColorClassName={
                          item.remindAt === undefined || activeOnly
                            ? "accent-icon"
                            : "accent-primary-text"
                        }
                      />
                    </Pressable>
                  ) : null}
                  {!bookmarks ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={item.doneAt ? "Reopen follow-up" : "Mark follow-up done"}
                      disabled={changeDisabled}
                      className="size-11 items-center justify-center active:opacity-60"
                      onPress={() =>
                        void (item.doneAt ? change(item, "reopen") : putAway(item, "done"))
                      }
                    >
                      <SymbolView
                        name={item.doneAt ? "checkmark.circle.fill" : "circle"}
                        size={21}
                        tintColorClassName="accent-icon"
                      />
                    </Pressable>
                  ) : canEditNotes && item.id !== undefined && itemEdit === null ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={item.note ? "Edit note" : "Add note"}
                      disabled={changeDisabled || editing !== null}
                      className="size-11 items-center justify-center active:opacity-60"
                      onPress={() => {
                        if (item.id === undefined) return;
                        setNoteEdit({
                          thread,
                          bookmarkId: item.id,
                          text: item.note ?? "",
                          error: null,
                        });
                      }}
                    >
                      <SymbolView
                        name="square.and.pencil"
                        size={19}
                        tintColorClassName="accent-icon"
                      />
                    </Pressable>
                  ) : null}
                </View>
                {itemEdit !== null ? (
                  <View className="gap-2 pb-3">
                    <AppTextInput
                      multiline
                      autoFocus
                      editable={!busy}
                      accessibilityLabel="Bookmark note"
                      placeholder="Add a note…"
                      textAlignVertical="top"
                      className="max-h-40"
                      value={itemEdit.text}
                      onChangeText={(text) => setNoteEdit({ ...itemEdit, text, error: null })}
                    />
                    {tooLong ? (
                      <AppText className="text-sm text-danger-foreground">
                        Notes can contain up to {MESSAGE_BOOKMARK_NOTE_MAX_LENGTH.toLocaleString()}{" "}
                        characters.
                      </AppText>
                    ) : null}
                    {itemEdit.error ? (
                      <AppText
                        accessibilityRole="alert"
                        accessibilityLiveRegion="polite"
                        className="text-sm text-danger-foreground"
                      >
                        Could not save note. {itemEdit.error}
                      </AppText>
                    ) : null}
                    <View className="flex-row flex-wrap items-center gap-2">
                      <Button
                        label="Cancel"
                        size="compact"
                        disabled={busy}
                        onPress={() => setNoteEdit(null)}
                      />
                      {item.note ? (
                        <Button
                          label="Remove note"
                          tone="danger"
                          size="compact"
                          disabled={changeDisabled}
                          onPress={() => void saveNote(item, itemEdit, "")}
                        />
                      ) : null}
                      <Button
                        label="Save"
                        tone="primary"
                        size="compact"
                        disabled={changeDisabled || tooLong}
                        loading={busy}
                        onPress={() => {
                          if (itemEdit.text.trim() === (item.note ?? "")) setNoteEdit(null);
                          else void saveNote(item, itemEdit, itemEdit.text);
                        }}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            );
          })
        )}
        {offeredUndo !== null ? (
          <View className="min-h-11 flex-row items-center gap-3">
            <AppText
              accessibilityLiveRegion="polite"
              className="min-w-0 flex-1 text-sm text-foreground-muted"
              numberOfLines={2}
            >
              {offeredUndo.undone === "done" ? "Done" : "Snoozed"}:{" "}
              {offeredUndo.mark.excerpt || "Message without text"}
            </AppText>
            <Button
              label="Undo"
              size="compact"
              disabled={changeDisabled}
              onPress={() => void undo(offeredUndo)}
            />
          </View>
        ) : null}
        {marks && query.data !== null && !query.error ? (
          <View className="items-start pt-1">
            <Button
              label={showAll ? "Show open only" : "Show snoozed and done"}
              size="compact"
              onPress={() => setShowAll(!showAll)}
            />
          </View>
        ) : null}
      </FitSheet>
      {reminderFor !== null ? (
        <CustomSnoozeSheet
          title={marks ? "Snooze until" : "Remind me"}
          confirmLabel={marks ? "Snooze" : "Remind"}
          onClose={() => setReminderFor(null)}
          onSnooze={(remindAt) => void putAway(reminderFor, "remind", { remindAt })}
        />
      ) : null}
    </Sheet>
  );
}
