import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  TurnOrigin,
} from "@weave/contracts";
import { numberedTurnOrigins } from "@weave/shared/messageReactions";
import { quotedAttribute } from "./quotedText.ts";

export type SentMessage = Pick<
  OrchestrationV2ConversationMessage,
  "createdBy" | "origin" | "senderThreadId" | "linkedSender" | "scheduledTaskId"
>;

/** Who sent a message, worded for the heading above its text, or null for the user. */
export function messageSender(message: SentMessage): string | null {
  const kind = message.origin?.kind ?? "user";
  if (kind === "scheduled-task" || message.scheduledTaskId !== undefined) return "a scheduled task";
  if (kind === "wake") return "a scheduled wake";
  if (kind === "system") return "Weavewing";
  return kind !== "user" ||
    message.createdBy !== "user" ||
    message.senderThreadId !== undefined ||
    message.linkedSender !== undefined
    ? "another agent"
    : null;
}

/** Bounds a parent title, which another agent chose, so it cannot crowd the message it labels. */
const PARENT_TITLE_MAX_LENGTH = 120;

function boundedTitle(title: string): string {
  const characters = Array.from(title);
  return characters.length <= PARENT_TITLE_MAX_LENGTH
    ? title
    : `${characters.slice(0, PARENT_TITLE_MAX_LENGTH - 1).join("")}…`;
}

export function renderTurnOriginText(
  origin: TurnOrigin,
  text: string,
  receivingEnvironmentId: EnvironmentId | null,
  index = 1,
): string {
  if (numberedTurnOrigins([{ origin, text }]).length === 0) return text;
  const event =
    origin.kind === "thread"
      ? origin.event === "message"
        ? undefined
        : origin.event
      : origin.kind === "subagent"
        ? origin.event
        : origin.kind === "scheduled-task" || origin.kind === "wake"
          ? "fired"
          : undefined;
  const title =
    origin.kind === "system"
      ? origin.event
      : origin.kind === "wake"
        ? origin.detail
        : "title" in origin
          ? origin.title
          : undefined;
  const sender = origin.kind === "thread" || origin.kind === "subagent" ? origin : undefined;
  const parent = origin.kind === "thread" ? origin.parent : undefined;
  const attributes = {
    n: String(index),
    from: origin.kind,
    event,
    title,
    thread: sender?.threadId,
    environment:
      sender?.environmentId === receivingEnvironmentId ? undefined : sender?.environmentId,
    reply: origin.kind === "thread" ? origin.reply : undefined,
    parent: parent === undefined ? undefined : boundedTitle(parent.title),
    parent_thread: parent?.threadId,
    parent_environment:
      parent?.environmentId === undefined || parent.environmentId === receivingEnvironmentId
        ? undefined
        : parent.environmentId,
  };
  const header = Object.entries(attributes)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}="${quotedAttribute(value)}"`)
    .join(" ");
  const statement =
    sender === undefined
      ? "Weavewing, not the user."
      : parent === undefined
        ? "An agent, not the user."
        : "Another thread's subagent, not the user.";
  return `<weave_origin ${header}>${statement}</weave_origin>\n\n${text}`;
}

export function withTurnOriginPrefix(
  text: string,
  origin: TurnOrigin | undefined,
  wrap: (body: string) => string,
): string {
  if (origin === undefined || origin.kind === "user" || !text.startsWith("<weave_origin "))
    return wrap(text);
  const boundary = text.indexOf("</weave_origin>\n\n");
  if (boundary === -1) return wrap(text);
  const bodyStart = boundary + "</weave_origin>\n\n".length;
  return text.slice(0, bodyStart) + wrap(text.slice(bodyStart));
}
