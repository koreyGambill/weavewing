import {
  isCommentCheckMessage,
  type ChatAttachment,
  type TurnOrigin,
  type ChatFileAttachment,
  type OrchestrationMessageContext,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2IdleCompaction,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2ThreadLinkMetadata,
  type OrchestrationV2UserMessageInputIntent,
  OUTSIDE_PROGRAM_EVENT,
  type ScheduledTaskId,
  type ScopedThreadRef,
  UNKNOWN_SENDER_EVENT,
} from "@weave/contracts";
import type { EnvironmentThreadShell } from "./state/shell.ts";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@weave/shared/composerContextReferences";
import { filePreviewKind } from "@weave/shared/filePreview";
import { imageMimeType } from "@weave/shared/image";
import { videoMimeType } from "@weave/shared/video";
import { PRODUCT_NAME } from "./productName.ts";

/** The working row while the app's own compaction runs. */
export const IDLE_COMPACTING_LABELS = {
  beforeCacheExpires: "Compacting before the cache expires…",
  onReturn: "Compacting…",
} satisfies Record<OrchestrationV2IdleCompaction, string>;

/** Leads the finished compaction's token counts, in place of "Context compacted". */
export const IDLE_COMPACTION_TITLES = {
  beforeCacheExpires: "Context automatically compacted before cache expiry",
  onReturn: "Context compacted before sending",
} satisfies Record<OrchestrationV2IdleCompaction, string>;

export function resolveUserMessageFileCards(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
}): ReadonlyArray<ChatFileAttachment> | null {
  const files = message.attachments.filter(
    (attachment): attachment is ChatFileAttachment =>
      attachment.type === "file" &&
      imageMimeType(attachment) === null &&
      videoMimeType(attachment) === null &&
      filePreviewKind(attachment) !== "audio",
  );
  if (files.length === 0 || files.length !== message.attachments.length) return null;
  const fileIds = new Set(files.map((file) => file.id));
  const remaining = replaceComposerContextReferences(message.text, (reference) => {
    const record = message.context?.records.find((item) => item.contextId === reference.contextId);
    return reference.kind === "file" &&
      record?.kind === "file" &&
      "attachmentId" in record &&
      fileIds.has(record.attachmentId)
      ? ""
      : reference.label || reference.kind;
  });
  return remaining.trim() === "" ? files : null;
}

export function resolveUserMessagePresentation(message: {
  readonly id?: string;
  readonly role: string;
  readonly text: string;
  readonly origin?: TurnOrigin | undefined;
  readonly createdBy?: OrchestrationV2Actor;
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly senderThreadId?: string | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly delegatedCompletion?: { readonly taskIds: ReadonlyArray<string> } | undefined;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
}): {
  readonly text: string;
  readonly sender?: Extract<TurnOrigin, { readonly threadId: unknown }>;
  readonly attribution: "automation" | "agent" | "weave" | null;
  readonly scheduledTaskId: ScheduledTaskId | undefined;
} {
  if (message.role !== "user") {
    return { text: message.text, attribution: null, scheduledTaskId: undefined };
  }
  // Stored as the user's, who never wrote it.
  if (isCommentCheckMessage(message))
    return { text: message.text, attribution: "weave", scheduledTaskId: undefined };
  // A server without structured origins still names a linked environment's sending thread.
  const origin =
    message.origin ??
    (message.linkedSender === undefined
      ? undefined
      : ({ kind: "thread", event: "message", ...message.linkedSender } satisfies TurnOrigin));
  if (origin !== undefined) {
    const sender = "threadId" in origin ? origin : undefined;
    return {
      text: isAttachmentOnlyBootstrapPrompt(message.text) ? "" : message.text,
      attribution:
        origin.kind === "user"
          ? null
          : origin.kind === "scheduled-task"
            ? "automation"
            : sender
              ? "agent"
              : "weave",
      scheduledTaskId: message.scheduledTaskId,
      ...(sender ? { sender } : {}),
    };
  }
  if (message.scheduledTaskId !== undefined) {
    return {
      text: message.text,
      attribution: "automation",
      scheduledTaskId: message.scheduledTaskId,
    };
  }
  return {
    // The agent needs words to start a turn; people sent only the attachments.
    text: isAttachmentOnlyBootstrapPrompt(message.text) ? "" : message.text,
    attribution:
      message.createdBy !== "agent"
        ? null
        : message.creationSource === "server" &&
            message.senderThreadId === undefined &&
            message.delegatedCompletion === undefined
          ? "weave"
          : "agent",
    scheduledTaskId: undefined,
  };
}

type GroupableUserMessage = Parameters<typeof resolveUserMessagePresentation>[0] & {
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent;
};

export function resolveUserMessageGrouping(
  message: GroupableUserMessage | undefined,
  previous: GroupableUserMessage | undefined,
  next: GroupableUserMessage | undefined,
) {
  const isOwnMessage = (value: GroupableUserMessage | undefined) =>
    value?.role === "user" && resolveUserMessagePresentation(value).attribution === null;
  const isSteer = (value: GroupableUserMessage | undefined) =>
    value?.inputIntent === "steer" || value?.inputIntent === "promoted_queued_to_steer";
  const groupedWithPrevious = isOwnMessage(message) && isOwnMessage(previous);
  return {
    groupedWithPrevious,
    groupedWithNext: isOwnMessage(message) && isOwnMessage(next),
    continuesSteer: groupedWithPrevious && isSteer(message) && isSteer(previous),
  };
}

export type MessageThreadParent = ScopedThreadRef & { readonly title?: string };

/** Resolves the peer's subagent parent from its shell or its link metadata. */
export function messageThreadParent(
  peer: ScopedThreadRef | null,
  shell: Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom"> | null,
  metadata?: OrchestrationV2ThreadLinkMetadata["subagentParent"],
): MessageThreadParent | null {
  if (peer === null) return null;
  if (shell === null) {
    return metadata
      ? { ...metadata, environmentId: metadata.environmentId ?? peer.environmentId }
      : null;
  }
  if (shell.delegatedFrom != null) return shell.delegatedFrom;
  const { relationshipToParent, parentThreadId } = shell.lineage;
  return relationshipToParent === "subagent" && parentThreadId !== null
    ? { environmentId: peer.environmentId, threadId: parentThreadId }
    : null;
}

/** Names a thread's relationship to the other side of a message row. */
export function messageThreadRole(
  self: ScopedThreadRef | null,
  parent: MessageThreadParent | null,
  ownSubagent: boolean,
): string {
  if (
    ownSubagent ||
    (parent !== null &&
      self !== null &&
      parent.environmentId === self.environmentId &&
      parent.threadId === self.threadId)
  ) {
    return "your subagent";
  }
  if (parent === null) return "thread";
  const title = parent.title?.trim();
  return title ? `subagent of ${title}` : "another thread's subagent";
}

/** Who a message without a thread is from, as its heading names them. */
export const systemSenderName = (origin: Exclude<TurnOrigin, { kind: "user" }>) =>
  origin.kind === "system" && origin.event === UNKNOWN_SENDER_EVENT
    ? "Unknown sender"
    : PRODUCT_NAME;

function senderOriginLabel(
  origin: Exclude<TurnOrigin, { kind: "user" }>,
  receiver: ScopedThreadRef | null,
  senderParent: MessageThreadParent | null,
): { readonly label: string; readonly name?: string } {
  switch (origin.kind) {
    case "thread": {
      const reply = origin.event === "reply" || origin.replyToMessageId !== undefined;
      const role = messageThreadRole(receiver, senderParent, origin.relationship === "child");
      return {
        label: `${reply ? "Reply" : "Message"} from ${role}`,
        name: origin.title || "Thread",
      };
    }
    case "subagent":
      return {
        label: `${origin.event === "failed" ? "Failure report" : "Report"} from your subagent`,
        name: origin.title || "Agent",
      };
    case "scheduled-task":
      return { label: "Automation", name: origin.title };
    case "wake": {
      const label = "Agent's own wake";
      return origin.detail ? { label, name: origin.detail } : { label };
    }
    case "system":
      return {
        label:
          origin.event === "message" || origin.event === UNKNOWN_SENDER_EVENT
            ? systemSenderName(origin)
            : origin.event === OUTSIDE_PROGRAM_EVENT
              ? `Program outside ${PRODUCT_NAME}`
              : `${PRODUCT_NAME} · ${origin.event}`,
      };
  }
}

const COMMENT_CHECK_EVENT = "comment check";

/** The prompt opens with the comments so far; what it asks for comes last. */
function commentCheckPreview(origin: Exclude<TurnOrigin, { kind: "user" }>, text: string) {
  if (origin.kind !== "system" || origin.event !== COMMENT_CHECK_EVENT) return null;
  const number = /\nYou are a background check for comment #(\d+)\./.exec(text)?.[1];
  return number === undefined ? null : `Check the answer to comment #${number}`;
}

/** The first nonempty line used by collapsed message summaries. */
function messageFirstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0] ?? "";
}

/**
 * The collapsed row of a message another thread, task or the app sent to `receiver`.
 * A generated `summary` stands in for the first line once it arrives.
 */
export function senderCardDetails(
  origin: Exclude<TurnOrigin, { kind: "user" }>,
  text: string,
  receiver: ScopedThreadRef | null,
  senderParent: MessageThreadParent | null,
  summary?: string,
) {
  return {
    ...senderOriginLabel(origin, receiver, senderParent),
    preview: summary || commentCheckPreview(origin, text) || messageFirstLine(text),
  };
}

export function nonUserMessageOrigin(
  message: Parameters<typeof resolveUserMessagePresentation>[0],
): Exclude<TurnOrigin, { kind: "user" }> | null {
  if (message.role === "user" && isCommentCheckMessage(message))
    return { kind: "system", event: COMMENT_CHECK_EVENT };
  if (message.origin !== undefined) return message.origin.kind === "user" ? null : message.origin;
  const presentation = resolveUserMessagePresentation(message);
  if (presentation.sender !== undefined) return presentation.sender;
  return presentation.attribution === "automation"
    ? { kind: "scheduled-task", title: "Automation" }
    : presentation.attribution === "agent" || presentation.attribution === "weave"
      ? { kind: "system", event: "message" }
      : null;
}
