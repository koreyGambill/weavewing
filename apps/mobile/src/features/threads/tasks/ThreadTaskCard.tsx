import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  TASK_STATUS_LABELS,
  taskCardOutcome,
  taskCardStatus,
  type TaskCardStatus,
} from "@weave/client-runtime/state/thread-task-card";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import { LIST_ITEM_NOTE_MAX_LENGTH, type ListItem, type ScopedThreadRef } from "@weave/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { cn } from "../../../lib/cn";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { updateThreadChecklist, useLinkStates } from "../../../state/thread-checklist";
import { useThreadQuestionsWorkspace } from "../../../state/thread-questions";
import { useAtomCommand } from "../../../state/use-atom-command";
import { composerDraftsLoadedAtom } from "../../../state/use-composer-drafts";
import { classifyChecklistError, isClosedChecklistItem } from "../checklist/checklist.logic";
import { useChatFormField, type ChatFormField } from "../chatFormField";
import { QuestionText } from "../PendingUserInputCard";
import { claimTaskWrite, useTaskWriting } from "./taskWrites";
import {
  addWaitingItemDiscuss,
  removeWaitingItemDiscuss,
  useWaitingItemKeysInComposer,
} from "../waiting/waitingItemDiscuss";

type UserTask = ListItem & { readonly ref: string };

const STATUS_TONES: Record<TaskCardStatus, { readonly pill: string; readonly text: string }> = {
  open: { pill: "bg-subtle", text: "text-foreground-secondary" },
  "in-composer": { pill: "bg-adaptive-sky-500-a12-a16", text: "text-adaptive-sky-700-300" },
  discussing: { pill: "bg-adaptive-sky-500-a12-a16", text: "text-adaptive-sky-700-300" },
  "done-by-you": {
    pill: "bg-adaptive-emerald-500-a12-a16",
    text: "text-adaptive-emerald-700-300",
  },
  recorded: { pill: "bg-adaptive-emerald-500-a12-a16", text: "text-adaptive-emerald-700-300" },
  dismissed: { pill: "bg-subtle", text: "text-foreground-muted" },
};

function TaskStatusBadge({ status }: { readonly status: TaskCardStatus }) {
  const tone = STATUS_TONES[status];
  return (
    <View className={cn("shrink-0 rounded-full px-2.5 py-1", tone.pill)}>
      <Text className={cn("font-weave-bold text-2xs", tone.text)}>
        {TASK_STATUS_LABELS[status]}
      </Text>
    </View>
  );
}

function TaskField(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1">
      <Text className="font-sans text-xs text-foreground-muted">{props.label}</Text>
      {props.children}
    </View>
  );
}

const isUserTask = (item: ListItem): item is UserTask =>
  item.owner === "you" && item.ref !== undefined;

function ReasonInput(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly editable: boolean;
  readonly onChange: (value: string) => void;
  readonly field: ChatFormField["field"];
}) {
  return (
    <TextInput
      {...props.field}
      accessibilityLabel={props.label}
      placeholder={props.placeholder}
      value={props.value}
      maxLength={LIST_ITEM_NOTE_MAX_LENGTH}
      multiline
      editable={props.editable}
      className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
      onChangeText={props.onChange}
    />
  );
}

interface TaskPlaceProps {
  readonly threadRef: ScopedThreadRef;
  /** Resolves relative file links in a task's details. */
  readonly workspaceRoot: string | null;
  /** Closes the sheet the task shows in, so Discuss lands on the composer. */
  readonly onLeave?: () => void;
}

/** The card of the task `taskRef` names, once the thread's workspace has loaded it. */
export function WaitingTaskCard(
  props: TaskPlaceProps & {
    readonly taskRef: string;
    /** The list row the card opened from, which stays above the note until the task loads. */
    readonly row?: ReactNode;
    /** Folds the open card back into its row. */
    readonly onCollapse?: () => void;
  },
) {
  const { taskRef, row, ...place } = props;
  const { workspace, error } = useThreadQuestionsWorkspace(props.threadRef);
  const task = workspace?.items.filter(isUserTask).find((item) => item.ref === taskRef);
  if (workspace == null || task === undefined) {
    return (
      <View className="gap-2">
        {row}
        <Text className="px-2 font-sans text-sm text-foreground-secondary">
          {workspace == null
            ? (error ?? `Loading ${taskRef}…`)
            : `${taskRef} is no longer in the list.`}
        </Text>
      </View>
    );
  }
  return <ThreadTaskCard {...place} task={task} revision={workspace.revision} />;
}

/** The thread's closed tasks, newest first, each one line with its outcome and Reopen. */
export function ThreadTaskHistory(props: TaskPlaceProps) {
  const { workspace } = useThreadQuestionsWorkspace(props.threadRef);
  if (workspace == null) return null;
  const closedAt = (task: UserTask) => task.userChangedAt ?? task.doneAt ?? task.createdAt;
  const closed = workspace.items
    .filter(isUserTask)
    .filter(isClosedChecklistItem)
    .sort((a, b) => closedAt(b).localeCompare(closedAt(a)));
  if (closed.length === 0) return null;
  return (
    <View className="gap-2">
      <Text className="px-1 font-weave-bold text-xs text-foreground-muted">Tasks</Text>
      {closed.map((task) => (
        <ThreadTaskCard key={task.id} {...props} task={task} revision={workspace.revision} />
      ))}
    </View>
  );
}

/**
 * One task only the user can do: its steps and links, with Dismiss, Discuss and Done. Closed, it is
 * one line that expands, with Reopen. None of them sends anything; the agent hears with the next
 * message.
 */
export function ThreadTaskCard(
  props: TaskPlaceProps & {
    readonly task: UserTask;
    /** The workspace revision `task` was read at, which a write must match. */
    readonly revision: number;
    readonly onCollapse?: () => void;
  },
) {
  const { threadRef, task } = props;
  const { environmentId, threadId } = threadRef;
  const draftKey = scopedThreadKey(environmentId, threadId);
  const canAct = useAtomValue(updateThreadChecklist.permissionAtom(environmentId));
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const update = useAtomCommand(updateThreadChecklist, { reportFailure: false });
  const inComposer = useWaitingItemKeysInComposer(draftKey, "task").has(task.id);
  const writeKey = `${draftKey}:${task.id}`;
  const busy = useTaskWriting(writeKey);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  // Asked for before the write, since a dismissed task leaves the list it was opened from.
  const [dismissing, setDismissing] = useState<string | null>(null);
  const waiting = !isClosedChecklistItem(task);
  const form = useChatFormField(waiting ? dismissing !== null : expanded && reason !== null);
  const usable = canAct && !busy;
  const status = taskCardStatus(task, inComposer);
  const outcome = taskCardOutcome(task);
  const note = task.note?.trim() ?? "";
  const details = task.details.trim();
  const linkStates = useLinkStates(threadRef, task);
  const links = task.links.map(
    (link) => linkStates.find((state) => state.target === link.target)?.label ?? link.target,
  );
  const userDismissed = task.state === "dropped" && task.settledBy !== "agent";

  const write = async (change: {
    readonly state?: "open" | "done" | "dropped";
    readonly note?: string;
  }) => {
    const settled = claimTaskWrite(writeKey, props.revision);
    if (settled === null) return false;
    setError(null);
    const result = await update({
      environmentId,
      input: {
        threadId,
        expectedRevision: props.revision,
        changes: [{ id: task.id, ...change }],
      },
    });
    settled(result._tag === "Success");
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const { kind, message } = classifyChecklistError(
        squashAtomCommandFailure(result),
        props.revision,
      );
      setError(
        kind === "conflict"
          ? `The list changed while saving ${task.ref}. Check it and try again.`
          : kind === "denied"
            ? "This connection can no longer change tasks."
            : `${task.ref} did not change. ${message}`,
      );
    }
    return false;
  };
  // Only once the server took it: a refused write leaves the task open with its draft intact.
  const complete = async () => {
    if (await write({ state: "done" })) removeWaitingItemDiscuss(draftKey, "task", task.id);
  };
  const dismiss = async () => {
    const why = dismissing?.trim() ?? "";
    if (!(await write({ state: "dropped", ...(why === "" ? {} : { note: why }) }))) return;
    setDismissing(null);
    removeWaitingItemDiscuss(draftKey, "task", task.id);
  };
  const reopen = () => {
    setExpanded(false);
    setReason(null);
    void write({ state: "open" });
  };
  const discuss = () => {
    if (inComposer) {
      removeWaitingItemDiscuss(draftKey, "task", task.id);
      return;
    }
    const added = addWaitingItemDiscuss(
      draftKey,
      waitingItemDiscussRecord({
        itemKind: "task",
        key: task.id,
        ref: task.ref,
        title: task.text,
      }),
    );
    if (added) props.onLeave?.();
    else setError("Your message has no room for another reference.");
  };
  const saveReason = async () => {
    if (reason === null) return;
    if (reason.trim() === note || (await write({ note: reason.trim() }))) setReason(null);
  };

  const body = (
    <>
      {details === "" ? null : (
        <QuestionText
          markdown={details}
          environmentId={environmentId}
          threadId={threadId}
          workspaceRoot={props.workspaceRoot}
          setDirection={undefined}
          preserveSoftBreaks
        />
      )}
      {links.length === 0 ? null : (
        <TaskField label="Links">
          <Text selectable className="font-sans text-sm text-foreground-secondary">
            {links.join(", ")}
          </Text>
        </TaskField>
      )}
    </>
  );
  const footnotes = (
    <>
      {canAct ? null : (
        <Text className="font-sans text-xs text-foreground-tertiary">
          This connection cannot change tasks.
        </Text>
      )}
      {error === null ? null : (
        <Notice
          tone="danger"
          message={error}
          dismissLabel="Dismiss error"
          onDismiss={() => setError(null)}
        />
      )}
    </>
  );

  if (!waiting) {
    return (
      <View className="gap-2 rounded-2xl border border-border bg-card-alt px-3.5 py-2.5">
        <View className="flex-row items-center gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${task.ref}: ${task.text}. ${TASK_STATUS_LABELS[status]}${note ? `. ${note}` : ""}`}
            accessibilityHint={expanded ? "Shows one line" : "Shows the whole task"}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded((current) => !current)}
            className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 active:opacity-70"
          >
            <Text
              numberOfLines={expanded ? undefined : 1}
              className="font-weave-medium text-sm text-foreground-secondary"
            >
              <Text className="font-weave-bold text-foreground-muted">{task.ref} </Text>
              {task.text}
            </Text>
            <Text
              numberOfLines={expanded ? undefined : 1}
              className="font-sans text-xs text-foreground-muted"
            >
              {[TASK_STATUS_LABELS[status], outcome].filter(Boolean).join(" · ")}
            </Text>
          </Pressable>
          <Button
            label="Reopen"
            size="compact"
            accessibilityLabel={`Reopen ${task.ref}`}
            accessibilityHint="Opens this again. Nothing is sent to the agent."
            disabled={!usable}
            onPress={reopen}
          />
        </View>
        {expanded ? body : null}
        {expanded && userDismissed && reason === null ? (
          <Button
            label={note ? "Edit reason" : "Add reason"}
            size="compact"
            accessibilityLabel={`${note ? "Edit" : "Add"} why ${task.ref} was dismissed`}
            disabled={!usable}
            onPress={() => setReason(task.note ?? "")}
          />
        ) : null}
        {expanded && reason !== null ? (
          <View className="gap-2">
            <ReasonInput
              label={`Why ${task.ref} was dismissed`}
              placeholder="Why you dismissed it"
              value={reason}
              editable={!busy}
              onChange={setReason}
              field={form.field}
            />
            <View className="flex-row flex-wrap justify-end gap-2" {...form.actions}>
              <Button
                label="Cancel"
                size="compact"
                disabled={busy}
                onPress={() => setReason(null)}
              />
              <Button
                label="Save"
                tone="primary"
                size="compact"
                accessibilityLabel={`Save why ${task.ref} was dismissed`}
                disabled={!usable}
                onPress={() => void saveReason()}
              />
            </View>
          </View>
        ) : null}
        {footnotes}
      </View>
    );
  }

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-start gap-2">
        <Text selectable className="min-w-0 flex-1 font-weave-bold text-base text-foreground">
          <Text className="text-foreground-muted">{task.ref} </Text>
          {task.text}
        </Text>
        <TaskStatusBadge status={status} />
        {props.onCollapse === undefined ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Collapse ${task.ref}`}
            hitSlop={12}
            onPress={props.onCollapse}
            className="h-6 w-6 items-center justify-center active:opacity-70"
          >
            <SymbolView name="chevron.up" size={11} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        )}
      </View>
      {body}
      {dismissing !== null ? (
        <View className="gap-2">
          <ReasonInput
            label={`Why you are dismissing ${task.ref}`}
            placeholder="Why? (optional)"
            value={dismissing}
            editable={!busy}
            onChange={setDismissing}
            field={form.field}
          />
          <View className="flex-row flex-wrap justify-end gap-2" {...form.actions}>
            <Button
              label="Back"
              size="compact"
              accessibilityLabel={`Keep ${task.ref} open`}
              disabled={busy}
              onPress={() => setDismissing(null)}
            />
            <Button
              label="Dismiss task"
              tone="primary"
              size="compact"
              accessibilityLabel={`Dismiss ${task.ref} now`}
              accessibilityHint="Cancels this task. The agent hears with your next message."
              disabled={!usable}
              onPress={() => void dismiss()}
            />
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap justify-end gap-2">
          <Button
            label="Dismiss"
            size="compact"
            accessibilityLabel={`Dismiss ${task.ref}`}
            accessibilityHint="Asks why first; you can leave that empty."
            disabled={!usable}
            onPress={() => setDismissing("")}
          />
          <Button
            label={inComposer ? "Don't discuss" : "Discuss"}
            size="compact"
            accessibilityLabel={
              inComposer ? `Remove ${task.ref} from your message` : `Discuss ${task.ref}`
            }
            accessibilityHint={
              inComposer ? undefined : "Puts a reference to this task in your message."
            }
            disabled={!canAct || !draftsLoaded}
            onPress={discuss}
          />
          <Button
            label="Done"
            tone="primary"
            size="compact"
            accessibilityLabel={`Done: ${task.ref}`}
            accessibilityHint="You did it. The agent hears with your next message."
            disabled={!usable}
            onPress={() => void complete()}
          />
        </View>
      )}
      {footnotes}
    </View>
  );
}
