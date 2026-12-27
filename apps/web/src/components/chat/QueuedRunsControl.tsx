import ChatMarkdown from "../ChatMarkdown";
import { askBeforeDeclining } from "./ApprovalDeclineDialog";
import { SenderCard } from "./SenderCard";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { clearApprovalsForQueuedSteer } from "@weave/client-runtime/state/approval-guard";
import {
  deriveThreadQueueWorkflowState,
  queuedMessageFailure,
  refusedByServer,
  restartHoldText,
  takeBackBlockedReason,
} from "@weave/client-runtime/state/thread-workflows";
import { assistantCitationsToPlainText } from "@weave/shared/assistantCitations";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@weave/shared/composerContextReferences";
import { joinsMessages } from "@weave/shared/queuedRunOrder";
import type {
  ChatAttachment as ContractChatAttachment,
  EnvironmentId,
  MessageId,
  RunId,
  OrchestrationMessageContext,
  ThreadId,
} from "@weave/contracts";
import {
  nonUserMessageOrigin,
  resolveUserMessagePresentation,
} from "@weave/client-runtime/user-message";
import { Link } from "@tanstack/react-router";
import { ThreadOpenLink } from "../ThreadOpenLink";
import { markAnswersUnsent } from "../questions/sentAnswers";
import { workStatusTextClass } from "../WorkStatusMark";
import {
  ArrowUpIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  Clock3Icon,
  MessagesSquareIcon,
  PaperclipIcon,
  PencilIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import * as DateTime from "effect/DateTime";
import { useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { threadEnvironment } from "../../state/threads";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { isImageAttachment, type ChatImageAttachment, type ChatMessage } from "../../types";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import { cn } from "~/lib/utils";
import { Button, InlineButton } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { TimestampFormat } from "@weave/contracts/settings";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { FoldedMessageHeader, useScheduledTaskTitle } from "./TimelineUserMessageRow";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";

export interface EditQueuedRunRequest {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
}

export interface TakeBackQueuedRun {
  /** Why the composer cannot take a message now, such as a draft of its own. */
  readonly blockedReason: string | null;
  /** The composer the message goes back to: the one shown when the user asks for it. */
  readonly target: ComposerThreadTarget;
  /** Stores the message as the draft, and returns how to undo that; null when it did not fit. */
  readonly restore: (message: {
    readonly target: ComposerThreadTarget;
    readonly text: string;
    readonly context: OrchestrationMessageContext | undefined;
    readonly trackedAsks: NonNullable<ThreadQueueProjection["thread"]["trackedAsks"]>;
  }) => (() => void) | null;
}

// A longer queue shows its first messages and a button that shows the rest.
const QUEUE_VISIBLE_ROWS = 3;

export interface QueuedRunsControlHandle {
  steerNext: (repeat: boolean) => boolean;
  editLatest: (repeat: boolean) => boolean;
}

type ThreadQueueProjection = Parameters<typeof deriveThreadQueueWorkflowState>[0];

function reportFailure(title: string, result: Parameters<typeof queuedMessageFailure>[0]) {
  const description = queuedMessageFailure(result);
  if (description !== null)
    toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

function queuedImageResources(projection: ThreadQueueProjection | undefined) {
  if (!projection) return [];
  return deriveThreadQueueWorkflowState(projection).queuedRuns.flatMap(({ attachments }) =>
    attachments.flatMap((attachment) =>
      isImageAttachment(attachment)
        ? [{ _tag: "attachment" as const, attachmentId: attachment.id }]
        : [],
    ),
  );
}

export function QueuedRunsControl({
  ref,
  ...props
}: {
  readonly ref?: Ref<QueuedRunsControlHandle>;
  readonly steerShortcutLabel?: string | null;
  readonly editShortcutLabel?: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly optimisticMessages: ReadonlyArray<
    Pick<ChatMessage, "id" | "inputIntent" | "text" | "attachments">
  >;
  readonly editingRunId: RunId | null;
  /** Set while something else holds the composer, such as an open question. */
  readonly editBlockedReason: string | null;
  readonly onEditQueuedRun: (request: EditQueuedRunRequest) => void;
  readonly onCancelEdit: () => void;
  readonly takeBack: TakeBackQueuedRun;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const projection = useQuietThreadProjection(
    scopeThreadRef(props.environmentId, props.threadId),
  )?.projection;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval);
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const [showAll, setShowAll] = useState(false);
  const queueListId = useId();
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const steerInFlightRef = useRef(false);
  // Run-only acknowledgements can resurrect pending rows after cancellation or startup.
  const acknowledgedMessageIds = new Set((projection?.messages ?? []).map((message) => message.id));
  const queuedImageAttachmentResources = queuedImageResources(projection);
  const queuedImageAttachmentUrls = useAssetUrls(
    props.environmentId,
    queuedImageAttachmentResources,
  );
  const workflow = projection ? deriveThreadQueueWorkflowState(projection) : null;
  const queued = workflow?.queuedRuns ?? [];
  const activeRun = workflow?.activeRun ?? null;
  // A fresh message starts its own turn: it may skip compaction, but not steer into a turn.
  // A Bring back delivers its context only when its own turn starts.
  // Messages that wait together go out together, which a running turn cannot take.
  const canSendRun = (
    freshContext: boolean,
    bringsBack: boolean,
    joined: boolean,
    switchesProvider = false,
  ) =>
    workflow?.canSendNow === true ||
    (workflow?.canPromoteToSteer === true &&
      !joined &&
      !bringsBack &&
      !switchesProvider &&
      (!freshContext || workflow.promoteSkipsCompaction === true));
  const queuedImageUrlById = new Map(
    queuedImageAttachmentUrls.flatMap((url, index) => {
      const resource = queuedImageAttachmentResources[index];
      return url && resource ? [[resource.attachmentId, url] as const] : [];
    }),
  );
  const optimisticQueued = props.optimisticMessages.filter(
    (message) => message.inputIntent === "queued_turn" && !acknowledgedMessageIds.has(message.id),
  );
  const items = [
    ...queued.map(({ run, text, attachments, ...entry }, serverIndex) => ({
      key: run.id,
      message: entry.message,
      runId: run.id,
      messageId: run.userMessageId,
      // A stop or a restart holds a message; others can still go out around it.
      held: run.queueHeld === true,
      restartHold: restartHoldText(run),
      takeBackBlocked:
        entry.message?.createdBy === "user"
          ? takeBackBlockedReason(
              { messages: entry.messages, attachments },
              props.takeBack.blockedReason,
            )
          : undefined,
      keptHere: takeBackBlockedReason({ messages: entry.messages, attachments }),
      joined: joinsMessages(run),
      freshContext: run.freshContext === true,
      bringsBack: entry.bringsBack,
      switchesProvider: entry.switchesProvider,
      serverIndex,
      text,
      attachments,
      thumbnails: attachments.filter(isImageAttachment).map<ChatImageAttachment>((attachment) => {
        const previewUrl = queuedImageUrlById.get(attachment.id);
        return {
          ...attachment,
          type: "image",
          ...(previewUrl ? { previewUrl } : {}),
        };
      }),
      pending: false,
    })),
    ...optimisticQueued.map((message) => ({
      key: message.id,
      message: undefined,
      runId: null,
      messageId: null,
      held: false,
      restartHold: null,
      takeBackBlocked: undefined,
      keptHere: null,
      joined: false,
      freshContext: false,
      bringsBack: false,
      switchesProvider: false,
      serverIndex: null,
      text: message.text,
      attachments: [] as ReadonlyArray<ContractChatAttachment>,
      thumbnails: (message.attachments ?? []).filter(isImageAttachment),
      pending: true,
    })),
  ];

  const sendQueuedMessage = async (queuedRunId: RunId) => {
    const entry = queued.find(({ run }) => run.id === queuedRunId);
    if (
      !canSendRun(
        entry?.run.freshContext === true,
        entry?.bringsBack === true,
        entry !== undefined && joinsMessages(entry.run),
        entry?.switchesProvider === true,
      ) ||
      steerInFlightRef.current
    )
      return;
    steerInFlightRef.current = true;
    setBusyRunId(queuedRunId);
    const expectedMessageUpdatedAt = entry?.message?.updatedAt;
    if (workflow?.canSendNow) {
      const result = await resume({
        environmentId: props.environmentId,
        input: { threadId: props.threadId, runId: queuedRunId, expectedMessageUpdatedAt },
      });
      reportFailure("Message not sent", result);
    } else if (
      activeRun !== null &&
      projection !== undefined &&
      entry !== undefined &&
      (await clearApprovalsForQueuedSteer({
        projection,
        run: entry.run,
        ask: askBeforeDeclining,
        respond: (requestId, decision) =>
          respondToApproval({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, requestId, decision },
          }),
      }))
    ) {
      const result = await promote({
        environmentId: props.environmentId,
        input: {
          threadId: props.threadId,
          queuedRunId,
          targetRunId: activeRun.id,
          expectedMessageUpdatedAt,
        },
      });
      reportFailure("Message not sent", result);
    }
    steerInFlightRef.current = false;
    setBusyRunId(null);
  };

  useImperativeHandle(ref, () => ({
    steerNext(repeat) {
      const next = queued[0];
      if (
        !next ||
        !canSendRun(
          next.run.freshContext === true,
          next.bringsBack,
          joinsMessages(next.run),
          next.switchesProvider,
        )
      )
        return false;
      if (!repeat && busyRunId === null) void sendQueuedMessage(next.run.id);
      return true;
    },
    // Leave the key to caret navigation while editing.
    editLatest(repeat) {
      const latest = queued.at(-1);
      if (
        !latest ||
        joinsMessages(latest.run) ||
        props.editingRunId !== null ||
        props.editBlockedReason !== null ||
        busyRunId !== null
      ) {
        return false;
      }
      if (!repeat) {
        setShowAll(true);
        props.onEditQueuedRun({
          runId: latest.run.id,
          messageId: latest.run.userMessageId,
          text: latest.text,
          attachments: latest.attachments,
        });
      }
      return true;
    },
  }));

  if (items.length === 0) return null;

  const remove = async (runId: RunId) => {
    setBusyRunId(runId);
    const entry = queued.find(({ run }) => run.id === runId);
    const result = await cancel({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        runId,
        expectedMessageUpdatedAt: entry?.message?.updatedAt,
      },
    });
    reportFailure("Message not removed", result);
    if (result._tag === "Success")
      for (const messageId of entry?.run.inputMessageIds ?? [entry?.run.userMessageId])
        if (messageId !== undefined)
          markAnswersUnsent(scopeThreadRef(props.environmentId, props.threadId), messageId);
    setBusyRunId(null);
    return result;
  };
  // The draft is stored first, so closing the app in between cannot lose the message.
  const takeBack = async (runId: RunId) => {
    const entry = queued.find(({ run }) => run.id === runId);
    if (entry === undefined) return;
    // Read before the wait: the user may open another thread meanwhile.
    const { target, restore } = props.takeBack;
    const trackedAsks = projection?.thread.trackedAsks ?? [];
    const undo = restore({ target, text: entry.text, context: entry.context, trackedAsks });
    if (undo === null) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "The message stays here",
          description:
            "This browser has no space left to save it as a draft. Free some up, then try again.",
        }),
      );
      return;
    }
    if (refusedByServer(await remove(runId))) undo();
  };

  const collapsible = items.length > QUEUE_VISIBLE_ROWS;
  const visibleItems = collapsible && !showAll ? items.slice(0, QUEUE_VISIBLE_ROWS - 1) : items;

  return (
    <section
      aria-label={`${items.length} queued message${items.length === 1 ? "" : "s"}`}
      data-thread-queue="true"
      // Anchors the sr-only live region; unanchored, it escapes the timeline scroller and makes the chat column scroll.
      className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2 pb-4"
    >
      <span className="sr-only" aria-live="polite">
        {items.length} queued
      </span>
      <ol className="flex flex-col items-end gap-3" id={queueListId}>
        {visibleItems.map((item, position) => {
          const previewText = isAttachmentOnlyBootstrapPrompt(item.text)
            ? ""
            : assistantCitationsToPlainText(
                replaceComposerContextReferences(item.text, (reference) => reference.label),
              ).trim();
          // Pictures show as such, and a file that the text points at shows its name there.
          const otherFiles = item.attachments.filter(
            (attachment) =>
              !isImageAttachment(attachment) && !previewText.includes(attachment.name),
          );
          const isEditing = item.runId !== null && item.runId === props.editingRunId;
          const sendNowHint = item.switchesProvider
            ? "Starts on its new provider when the current run ends"
            : `${workflow?.canSendNow ? "Start a turn with this message" : workflow?.promoteSkipsCompaction ? "Skip compaction and send this message" : "Send into the current turn"}${item.serverIndex === 0 && props.steerShortcutLabel ? ` (${props.steerShortcutLabel})` : ""}`;
          return (
            <li
              key={item.key}
              aria-label={`Queued message ${position + 1} of ${items.length}, ${item.restartHold === null ? "not sent" : "paused"}`}
              aria-posinset={position + 1}
              aria-setsize={items.length}
              aria-current={isEditing ? "true" : undefined}
              className="group/queued flex w-full flex-col items-end gap-1"
            >
              <QueuedMessage
                environmentId={props.environmentId}
                threadId={props.threadId}
                message={item.message}
                previewText={previewText}
                thumbnails={item.thumbnails}
                fileNames={otherFiles.map(({ name }) => name).join(", ")}
                isEditing={isEditing}
                timestampFormat={props.timestampFormat}
                onOpenThread={props.onOpenThread}
                onImageExpand={props.onImageExpand}
              >
                {item.held && !isEditing ? (
                  <span
                    className={cn(
                      "px-1",
                      item.restartHold === null ? "whitespace-nowrap" : "basis-full text-end",
                      workStatusTextClass("needs you"),
                    )}
                  >
                    {item.restartHold ?? "Paused, not sent"}
                  </span>
                ) : null}
                {item.restartHold !== null && item.keptHere !== null && !isEditing ? (
                  <span className="basis-full px-1 text-end">{item.keptHere}</span>
                ) : null}
                {canSendRun(item.freshContext, item.bringsBack, item.joined) && !isEditing ? (
                  <>
                    <Tooltip>
                      <TooltipTrigger render={<span className="flex shrink-0" />}>
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={item.runId === null || busyRunId !== null}
                          // Focusable, so the tooltip's reason reaches keyboard and screen readers.
                          aria-disabled={item.switchesProvider || undefined}
                          aria-description={sendNowHint}
                          onClick={() => {
                            if (item.runId !== null) {
                              void sendQueuedMessage(item.runId);
                            }
                          }}
                        >
                          <ArrowUpIcon />
                          Send now
                        </Button>
                      </TooltipTrigger>
                      <TooltipPopup>{sendNowHint}</TooltipPopup>
                    </Tooltip>
                  </>
                ) : null}
                {item.restartHold !== null && item.takeBackBlocked !== undefined && !isEditing ? (
                  <Tooltip>
                    <TooltipTrigger render={<span className="flex shrink-0" />}>
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={busyRunId !== null}
                        aria-disabled={item.takeBackBlocked !== null || undefined}
                        aria-description={item.takeBackBlocked ?? undefined}
                        onClick={() => {
                          // Touch shows no tooltip, so a press says the reason too.
                          if (item.takeBackBlocked != null) {
                            toastManager.add(
                              stackedThreadToast({
                                type: "info",
                                title: "The message stays here",
                                description: item.takeBackBlocked,
                              }),
                            );
                          } else if (item.runId !== null) void takeBack(item.runId);
                        }}
                      >
                        <Undo2Icon />
                        Take back
                      </Button>
                    </TooltipTrigger>
                    <TooltipPopup>
                      {item.takeBackBlocked ?? "Move this message back to the composer"}
                    </TooltipPopup>
                  </Tooltip>
                ) : null}
                {item.pending ? (
                  <span className="flex items-center gap-1 px-1">
                    <Clock3Icon aria-hidden className="size-3" />
                    Saving
                  </span>
                ) : null}
                {isEditing ? (
                  <>
                    <span className="px-1 text-foreground">Editing in the composer</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label="Cancel editing queued message"
                      onClick={props.onCancelEdit}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <>
                    <Tooltip>
                      {/* The span keeps the tooltip, and its reason, on a disabled button. */}
                      <TooltipTrigger render={<span className="flex shrink-0" />}>
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label="Edit queued message"
                          disabled={
                            item.runId === null ||
                            busyRunId !== null ||
                            item.joined ||
                            props.editBlockedReason !== null
                          }
                          onClick={() => {
                            if (item.runId !== null && item.messageId !== null) {
                              props.onEditQueuedRun({
                                runId: item.runId,
                                messageId: item.messageId,
                                text: item.text,
                                attachments: item.attachments,
                              });
                            }
                          }}
                        >
                          <PencilIcon />
                        </Button>
                      </TooltipTrigger>
                      <TooltipPopup>
                        {props.editBlockedReason ??
                          (item.joined ? "Messages that wait together can't be edited" : null) ??
                          `Edit in the composer${item.serverIndex === queued.length - 1 && props.editShortcutLabel ? ` (${props.editShortcutLabel})` : ""}`}
                      </TooltipPopup>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label="Remove queued message"
                            disabled={item.runId === null || busyRunId !== null}
                            onClick={() => {
                              if (item.runId !== null) void remove(item.runId);
                            }}
                          />
                        }
                      >
                        <XIcon />
                      </TooltipTrigger>
                      <TooltipPopup>Remove from queue</TooltipPopup>
                    </Tooltip>
                  </>
                )}
              </QueuedMessage>
            </li>
          );
        })}
      </ol>
      {collapsible ? (
        <div className="self-end pe-1 text-xs pointer-coarse:[&_[data-slot=inline-button]]:relative pointer-coarse:[&_[data-slot=inline-button]]:after:absolute pointer-coarse:[&_[data-slot=inline-button]]:after:-inset-x-1.5 pointer-coarse:[&_[data-slot=inline-button]]:after:-inset-y-3.5">
          <InlineButton
            tone="muted"
            aria-expanded={showAll}
            aria-controls={queueListId}
            // Keep the composer focused; keyboard activation still works.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll ? "Show fewer" : `Show all ${items.length} queued`}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                showAll && "rotate-180",
              )}
            />
          </InlineButton>
        </div>
      ) : null}
    </section>
  );
}

type QueuedRunMessage = NonNullable<ThreadQueueProjection["messages"][number]>;

/** A queued turn wears its sent form's attribution; only the dashed edge and controls differ. */
function QueuedMessage(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly message: QueuedRunMessage | undefined;
  readonly previewText: string;
  readonly thumbnails: ReadonlyArray<ChatImageAttachment>;
  readonly fileNames: string;
  readonly isEditing: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly children: ReactNode;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const presentation = props.message ? resolveUserMessagePresentation(props.message) : null;
  const attribution = presentation?.attribution ?? null;
  const scheduledTaskId = presentation?.scheduledTaskId;
  const sender = presentation?.sender;
  const [expanded, setExpanded] = useState(false);
  const taskTitle = useScheduledTaskTitle(props.environmentId, scheduledTaskId);
  const senderShell = useQuietThreadShell(sender ?? null);
  const fold =
    attribution === "automation"
      ? {
          icon: CalendarClockIcon,
          label: "Automation",
          summary: taskTitle ?? props.previewText.split(/\r?\n/, 1)[0] ?? "",
        }
      : attribution === "agent"
        ? {
            icon: MessagesSquareIcon,
            label: sender?.title.trim() || senderShell?.title.trim() || "Agent",
            summary: props.previewText.split(/\r?\n/).find((line) => line.trim()) ?? "",
          }
        : null;
  const bodyVisible = fold === null || expanded;

  const origin = props.message ? nonUserMessageOrigin(props.message) : null;
  return (
    <>
      {origin ? (
        <SenderCard
          text={props.previewText}
          origin={origin}
          threadRef={scopeThreadRef(props.environmentId, props.threadId)}
          onOpenThread={props.onOpenThread}
          queued
        >
          <ChatMarkdown text={props.previewText} cwd={undefined} lineBreaks parseRawHtml={false} />
        </SenderCard>
      ) : (
        <div
          className={cn(
            "flex min-w-0 max-w-[80%] flex-col rounded-2xl border border-dashed text-sm",
            props.isEditing
              ? "border-primary/60 text-foreground"
              : "border-muted-foreground/40 text-muted-foreground",
            fold === null && "px-3 py-2",
            fold !== null && expanded && "w-full",
          )}
        >
          {fold ? (
            <FoldedMessageHeader
              icon={fold.icon}
              label={fold.label}
              summary={fold.summary}
              expanded={expanded}
              onToggle={() => setExpanded((value) => !value)}
            />
          ) : null}
          {bodyVisible ? (
            <div
              className={cn(
                "flex flex-col gap-2",
                fold !== null && "max-h-96 overflow-auto px-3 pb-2",
              )}
            >
              {props.thumbnails.length > 0 ? (
                <span className="flex flex-wrap items-center gap-1">
                  {props.thumbnails.map((thumbnail) => (
                    <button
                      key={thumbnail.id}
                      type="button"
                      aria-label={`Preview ${thumbnail.name}`}
                      disabled={!thumbnail.previewUrl}
                      className="size-8 overflow-hidden rounded-md border border-border/70 bg-background enabled:cursor-zoom-in"
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => {
                        const preview = buildExpandedImagePreview(props.thumbnails, thumbnail.id);
                        if (preview) props.onImageExpand(preview);
                      }}
                    >
                      {thumbnail.previewUrl ? (
                        <img
                          src={thumbnail.previewUrl}
                          alt={thumbnail.name}
                          className="size-full object-cover"
                        />
                      ) : (
                        <span aria-label={thumbnail.name} className="block size-full bg-muted/60" />
                      )}
                    </button>
                  ))}
                </span>
              ) : null}
              {/* In full, like a sent turn: a queued message is read before it is sent. */}
              {props.previewText ? (
                <p className="whitespace-pre-wrap wrap-anywhere">{props.previewText}</p>
              ) : null}
              {props.fileNames ? (
                <p className="flex items-start gap-1 text-xs wrap-anywhere">
                  <PaperclipIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                  {props.fileNames}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-0.5 pe-1 text-xs text-muted-foreground">
        {props.message ? (
          <span className="me-1 flex items-center gap-2 px-1 opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/queued:opacity-100">
            {sender ? (
              <InlineButton
                tone="muted"
                render={
                  sender.environmentId === props.environmentId ? undefined : (
                    <ThreadOpenLink thread={sender} />
                  )
                }
                onClick={
                  sender.environmentId === props.environmentId
                    ? () => props.onOpenThread(sender.threadId)
                    : undefined
                }
              >
                {attribution !== "agent" && senderShell?.lineage.sideChat
                  ? "Open side chat"
                  : "Open thread"}
              </InlineButton>
            ) : null}
            {scheduledTaskId ? (
              <InlineButton
                tone="muted"
                render={
                  <Link
                    to="/settings/scheduled-tasks"
                    search={{ environmentId: props.environmentId, taskId: scheduledTaskId }}
                  />
                }
              >
                Open automation
              </InlineButton>
            ) : null}
            <TimelineRowTimestamp
              createdAt={DateTime.formatIso(props.message.createdAt)}
              timestampFormat={props.timestampFormat}
              alwaysVisible
            />
          </span>
        ) : null}
        {props.children}
      </div>
    </>
  );
}
