import { useAtomValue } from "@effect/atom-react";
import { untilLabel } from "@weave/client-runtime/relative-time";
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
  ScopedThreadRef,
} from "@weave/contracts";
import type { TimestampFormat } from "@weave/contracts/settings";
import { ArrowUpIcon, CalendarClockIcon, ChevronDownIcon, PencilIcon, XIcon } from "lucide-react";
import { useState } from "react";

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
import {
  ComposerBannerStack,
  NoticeText,
  type ComposerBannerStackItem,
} from "./ComposerBannerStack";

const NO_MESSAGES: ReadonlyArray<ThreadScheduledMessage> = [];

/** Scheduled messages and their actions for the active thread's composer dock. */
export function useScheduledMessageBannerItems({
  threadRef,
  timestampFormat,
  editBlockedReason,
  onEdit,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly timestampFormat: TimestampFormat;
  readonly editBlockedReason: string | null;
  readonly onEdit: (message: {
    readonly text: string;
    readonly context: OrchestrationMessageContext | undefined;
  }) => void;
}): ReadonlyArray<ComposerBannerStackItem> {
  const messages = useAtomValue(scheduledTaskSummariesByEnvironmentAtom, (byEnvironment) => {
    if (threadRef === null) return NO_MESSAGES;
    const resolved = resolveThreadScheduledMessages(
      threadRef.threadId,
      byEnvironment.get(threadRef.environmentId) ?? null,
    );
    return resolved.length === 0 ? NO_MESSAGES : resolved;
  });
  const [busyId, setBusyId] = useState<ScheduledTaskId | null>(null);
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled message",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled message",
    reportFailure: false,
  });
  if (threadRef === null || messages.length === 0) return [];
  const { environmentId } = threadRef;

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
      remove({ environmentId, input: { id } }),
    );
    if (deleted !== null && "message" in deleted && deleted.message !== undefined) {
      onEdit({ text: deleted.message.text, context: deleted.message.context });
    }
  };

  const busy = busyId !== null;
  const items = messages.map((message): ComposerBannerStackItem => {
    const editBlocked =
      message.attachmentCount > 0
        ? "Messages with files can be sent now or cancelled."
        : editBlockedReason;
    return {
      id: message.id,
      group: "scheduled",
      variant: message.failed === null ? "default" : "error",
      icon: <CalendarClockIcon />,
      interactiveTitle: true,
      title: (
        <span className="flex min-w-0 items-center gap-1">
          <ScheduledMessagePreview environmentId={environmentId} message={message} />
          <ComposerBanner.Separator />
          <ScheduledMessageStatus message={message} timestampFormat={timestampFormat} />
        </span>
      ),
      actions: (
        <>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() =>
              void act(message.id, "Could not send the message", () =>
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
                      remove({ environmentId, input: { id: message.id } }),
                    )
                  }
                />
              }
            >
              <XIcon />
            </TooltipTrigger>
            <TooltipPopup>Cancel</TooltipPopup>
          </Tooltip>
        </>
      ),
    };
  });

  if (items.length <= 2) return items;
  const label = `${items.length} scheduled messages`;
  const failedCount = messages.filter((message) => message.failed !== null).length;
  return [
    {
      id: "scheduled-messages",
      group: "scheduled",
      variant: failedCount === 0 ? "default" : "error",
      icon: <CalendarClockIcon />,
      title: label,
      description: failedCount > 0 ? `${failedCount} not sent` : undefined,
      actions: (
        <Popover>
          <PopoverTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label="Show scheduled messages" />
            }
          >
            <ChevronDownIcon />
          </PopoverTrigger>
          <PopoverPopup aria-label={label} side="top" align="end" padding="compact">
            <ComposerBanner.Scroll className="w-[min(32rem,calc(100vw-4rem))]">
              <div className="flex flex-col gap-1">
                <ComposerBannerStack detached items={items} />
              </div>
            </ComposerBanner.Scroll>
          </PopoverPopup>
        </Popover>
      ),
    },
  ];
}

function ScheduledMessageStatus({
  message,
  timestampFormat,
}: {
  readonly message: ThreadScheduledMessage;
  readonly timestampFormat: TimestampFormat;
}) {
  const nowMs = minuteTickMs(useNowMinute());
  const relativeTime = untilLabel(Date.parse(message.at), nowMs).toLowerCase();
  return message.failed === null ? (
    <Tooltip>
      <TooltipTrigger render={<span className="shrink-0 font-normal text-muted-foreground" />}>
        Sends {relativeTime}
      </TooltipTrigger>
      <TooltipPopup>{formatChatTimestampTooltip(message.at, timestampFormat)}</TooltipPopup>
    </Tooltip>
  ) : (
    <NoticeText
      className="min-w-0 truncate text-destructive"
      detailsLabel="Show why the message failed"
    >
      Not sent: {message.failed}
    </NoticeText>
  );
}

function ScheduledMessagePreview({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: ThreadScheduledMessage;
}) {
  const fileLabel = message.attachmentCount === 1 ? "1 file" : `${message.attachmentCount} files`;
  return (
    <Popover>
      <PopoverTrigger render={<InlineButton className="min-w-0 shrink" />}>
        <span className="sr-only">Show scheduled message: </span>
        <span className="truncate">{message.preview || fileLabel}</span>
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
      <div className="whitespace-pre-wrap wrap-anywhere">{fullText ?? message.preview}</div>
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
