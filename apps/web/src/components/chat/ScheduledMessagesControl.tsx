import { useDraftBlocksTakeBack } from "~/composerDraftStore";
import { useAtomValue } from "@effect/atom-react";
import { untilLabel } from "@weave/client-runtime/relative-time";
import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import { minuteTickMs } from "@weave/client-runtime/clock";
import {
  resolveThreadScheduledMessages,
  type ThreadScheduledMessage,
} from "@weave/client-runtime/thread-wakes";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ScheduledTaskMessage,
  ScheduledTaskId,
  ScopedThreadRef,
} from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";
import * as Equal from "effect/Equal";
import { Atom } from "effect/reactivity";
import { ArrowUpIcon, PaperclipIcon, PencilIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { formatChatTimestampTooltip } from "~/timestampFormat";
import { useEnvironmentQuery } from "../../state/query";
import { scheduledTaskSummariesByEnvironmentAtom } from "../../state/scheduledTasks";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

import { ComposerBanner } from "./ComposerBanner";

const threadScheduledMessagesAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => {
    const ref = parseScopedThreadKey(threadKey);
    if (ref === null) return [];
    return resolveThreadScheduledMessages(
      ref.threadId,
      get(scheduledTaskSummariesByEnvironmentAtom).get(ref.environmentId) ?? null,
    );
  }).pipe(Atom.withEquality(Equal.equals)),
);

/** Reads the thread's scheduled messages without updating on other threads' task changes. */
export function useThreadScheduledMessages(threadRef: ScopedThreadRef) {
  return useAtomValue(threadScheduledMessagesAtom(scopedThreadKey(threadRef)));
}

export interface ScheduledMessageEdit {
  readonly blockedReason: string | null;
  readonly restore: (threadRef: ScopedThreadRef, message: ScheduledTaskMessage) => void;
}

/** Shows a thread's scheduled messages and the actions available on this connection. */
export function ScheduledMessagesControl({
  threadRef,
  messages,
  edit,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly messages: ReadonlyArray<ThreadScheduledMessage>;
  readonly edit?: ScheduledMessageEdit | undefined;
}) {
  const { environmentId } = threadRef;
  const { timestampFormat } = useEnvironmentSettings(environmentId);
  const nowMs = minuteTickMs(useNowMinute());
  const draftBlocks = useDraftBlocksTakeBack(threadRef);
  const [busy, setBusy] = useState(false);
  const canRemove = useAtomValue(
    serverEnvironment.deleteScheduledTask.permissionAtom(environmentId),
  );
  const canSend = useAtomValue(serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId));
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled message",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled message",
    reportFailure: false,
  });

  const act = async (
    failureTitle: string,
    command: () => ReturnType<typeof remove> | ReturnType<typeof runNow>,
  ) => {
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: failureTitle,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
      return null;
    }
    return result._tag === "Success" ? result.value : null;
  };
  const editMessage = async (id: ScheduledTaskId) => {
    const deleted = await act("Could not edit the message", () =>
      remove({ environmentId, input: { id } }),
    );
    if (deleted !== null && "message" in deleted && deleted.message !== undefined) {
      edit?.restore(threadRef, deleted.message);
    }
  };

  return (
    <ul aria-label="Scheduled messages" className="divide-y divide-border px-2">
      {messages.map((message) => {
        const fileLabel =
          message.attachmentCount === 1 ? "1 file" : `${message.attachmentCount} files`;
        const editBlocked = !canRemove
          ? "This connection cannot edit scheduled messages."
          : message.attachmentCount > 0
            ? "Messages with files can be sent now or cancelled."
            : edit
              ? (edit.blockedReason ?? draftBlocks)
              : null;
        const relativeTime = untilLabel(Date.parse(message.at), nowMs).toLowerCase();
        return (
          <li
            key={message.id}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 py-2"
          >
            <div className="flex min-w-0 flex-1 basis-48 flex-col items-start gap-1 text-sm">
              <div className="flex w-full items-center gap-2">
                <ScheduledMessagePreview environmentId={environmentId} message={message} />
                {message.attachmentCount > 0 ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                    <PaperclipIcon aria-hidden className="size-3" />
                    {fileLabel}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span
                  className={message.failed === null ? "text-muted-foreground" : "text-destructive"}
                >
                  {message.failed === null
                    ? `Sends ${relativeTime}`
                    : `Not sent: ${message.failed}`}
                </span>
                <time className="text-muted-foreground" dateTime={message.at}>
                  {formatChatTimestampTooltip(message.at, timestampFormat)}
                </time>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy || !canSend}
                onClick={() =>
                  void act("Could not send the message", () =>
                    runNow({ environmentId, input: { id: message.id } }),
                  )
                }
              >
                <ArrowUpIcon />
                Send now
              </Button>
              <Tooltip>
                <TooltipTrigger render={<span className="flex shrink-0" />}>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Edit scheduled message"
                    disabled={busy || editBlocked !== null || edit === undefined}
                    onClick={() => void editMessage(message.id)}
                  >
                    <PencilIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipPopup>{editBlocked ?? "Edit in the composer"}</TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger render={<span className="flex shrink-0" />}>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Cancel scheduled message"
                    disabled={busy || !canRemove}
                    onClick={() =>
                      void act("Could not cancel the message", () =>
                        remove({ environmentId, input: { id: message.id } }),
                      )
                    }
                  >
                    <XIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipPopup>
                  {canRemove ? "Cancel" : "This connection cannot cancel scheduled messages."}
                </TooltipPopup>
              </Tooltip>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ScheduledMessagePreview({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: ThreadScheduledMessage;
}) {
  if (!message.preview) return null;
  return (
    <Popover>
      <PopoverTrigger render={<InlineButton className="min-w-0 shrink" />}>
        <span className="sr-only">Show scheduled message: </span>
        <span className="truncate">{message.preview}</span>
      </PopoverTrigger>
      <PopoverPopup
        aria-label="Scheduled message details"
        tooltipStyle
        side="top"
        className="max-w-[min(30rem,calc(100vw-2rem))]"
      >
        <ScheduledMessageDetails environmentId={environmentId} message={message} />
      </PopoverPopup>
    </Popover>
  );
}

function ScheduledMessageDetails({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: ThreadScheduledMessage;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const fullText = query.data?.tasks.find((task) => task.id === message.id)?.message?.text;
  return (
    <ComposerBanner.Scroll>
      <div className="whitespace-pre-wrap wrap-anywhere">
        {fullText === undefined ? message.preview : readableMessageText(fullText)}
      </div>
      {message.attachmentCount > 0 ? (
        <div className="text-muted-foreground">
          {message.attachmentCount === 1 ? "1 file" : `${message.attachmentCount} files`}
        </div>
      ) : null}
      {fullText === undefined && message.preview.endsWith("…") ? (
        <div role="status" className="text-muted-foreground">
          {query.isPending ? "Loading full message…" : "Full message unavailable."}
        </div>
      ) : null}
    </ComposerBanner.Scroll>
  );
}
