import { useAtomValue } from "@effect/atom-react";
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
  OrchestrationMessageContext,
  ScheduledTaskId,
  ThreadId,
} from "@weave/contracts";
import type { TimestampFormat } from "@weave/contracts/settings";
import { ArrowUpIcon, CalendarClockIcon, PaperclipIcon, PencilIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { scheduledTaskSummariesByEnvironmentAtom } from "../../state/scheduledTasks";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const NO_MESSAGES: ReadonlyArray<ThreadScheduledMessage> = [];

/**
 * The messages the user scheduled in this thread, above its composer like queued ones: each
 * with its send time, and Edit, Send now and Cancel.
 */
export function ScheduledMessagesControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly timestampFormat: TimestampFormat;
  /** Why Edit cannot put a message back in the composer now, such as a draft already there. */
  readonly editBlockedReason: string | null;
  readonly onEdit: (message: {
    readonly text: string;
    readonly context: OrchestrationMessageContext | undefined;
  }) => void;
}) {
  const messages = useAtomValue(scheduledTaskSummariesByEnvironmentAtom, (byEnvironment) => {
    const resolved = resolveThreadScheduledMessages(
      props.threadId,
      byEnvironment.get(props.environmentId) ?? null,
    );
    return resolved.length === 0 ? NO_MESSAGES : resolved;
  });
  const nowMs = minuteTickMs(useNowMinute());
  const [busyId, setBusyId] = useState<ScheduledTaskId | null>(null);
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled message",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled message",
    reportFailure: false,
  });
  if (messages.length === 0) return null;

  const act = async (
    id: ScheduledTaskId,
    failureTitle: string,
    command: () => ReturnType<typeof remove> | ReturnType<typeof runNow>,
  ) => {
    setBusyId(id);
    const result = await command();
    setBusyId(null);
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
  const edit = async (id: ScheduledTaskId) => {
    const deleted = await act(id, "Could not edit the message", () =>
      remove({ environmentId: props.environmentId, input: { id } }),
    );
    if (deleted !== null && "message" in deleted && deleted.message !== undefined) {
      props.onEdit({ text: deleted.message.text, context: deleted.message.context });
    }
  };

  return (
    <section
      aria-label={`${messages.length} scheduled message${messages.length === 1 ? "" : "s"}`}
      className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col items-end gap-3 pb-4"
    >
      {messages.map((message) => {
        const sendsAt = formatUpcomingTimestamp(message.at, props.timestampFormat, nowMs);
        const busy = busyId !== null;
        const editBlocked =
          message.attachmentCount > 0
            ? "Messages with files can be sent now or cancelled."
            : props.editBlockedReason;
        return (
          <div key={message.id} className="flex w-full flex-col items-end gap-1">
            <div className="flex min-w-0 max-w-[80%] flex-col gap-1 rounded-2xl border border-dashed border-muted-foreground/40 px-3 py-2 text-sm text-muted-foreground">
              {message.preview ? (
                <p className="line-clamp-3 whitespace-pre-wrap wrap-anywhere">{message.preview}</p>
              ) : null}
              {message.attachmentCount > 0 ? (
                <span className="flex items-center gap-1 text-xs">
                  <PaperclipIcon aria-hidden className="size-3" />
                  {message.attachmentCount === 1 ? "1 file" : `${message.attachmentCount} files`}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-0.5 pe-1 text-xs text-muted-foreground">
              <span
                className={
                  message.failed === null
                    ? "flex items-center gap-1 px-1"
                    : "flex items-center gap-1 px-1 text-destructive-foreground"
                }
              >
                <CalendarClockIcon aria-hidden className="size-3" />
                {message.failed === null ? `Sends ${sendsAt}` : `Not sent: ${message.failed}`}
              </span>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                onClick={() =>
                  void act(message.id, "Could not send the message", () =>
                    runNow({ environmentId: props.environmentId, input: { id: message.id } }),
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
                    disabled={busy || editBlocked !== null}
                    onClick={() => void edit(message.id)}
                  >
                    <PencilIcon />
                  </Button>
                </TooltipTrigger>
                <TooltipPopup>{editBlocked ?? "Edit in the composer"}</TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label="Cancel scheduled message"
                      disabled={busy}
                      onClick={() =>
                        void act(message.id, "Could not cancel the message", () =>
                          remove({ environmentId: props.environmentId, input: { id: message.id } }),
                        )
                      }
                    />
                  }
                >
                  <XIcon />
                </TooltipTrigger>
                <TooltipPopup>Cancel</TooltipPopup>
              </Tooltip>
            </div>
          </div>
        );
      })}
    </section>
  );
}
