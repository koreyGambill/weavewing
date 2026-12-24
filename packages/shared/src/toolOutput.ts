import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  LIST_FILED_TASKS_LIMIT,
} from "@weave/contracts";
import * as Predicate from "effect/Predicate";

import {
  HTML_RENDER_TOOL_NAME,
  readHtmlRenderReference,
  type HtmlRenderReference,
} from "./htmlRender.ts";
import {
  claudeMcpToolName,
  MCP_APP_OUTPUT_KEY,
  readMcpAppReference,
  type McpAppReference,
} from "./mcpApp.ts";
import { resolveWeaveMcpToolId, resolveWeaveMcpMessageTool } from "./weaveMcpToolPresentation.ts";

export const SEND_TO_USER_TOOL_NAME = "send_to_user";
export const FLAG_FOR_USER_TOOL_NAME = "flag_for_user";
// 4,000 UTF-16 units stay inside MAX_PARSED_BYTES even as 3-byte characters.
export const SEND_TO_USER_MAX_LENGTH = 4_000;

const MAX_PARSED_BYTES = 16_384;
const MAX_METADATA_BYTES = 8_192;
const MAX_ID_LENGTH = 256;
const MAX_THREADS = 100;
// design_ask publishes a mock page for at most 8 choices of 6 options; grid options publish none.
const MAX_DESIGN_MOCKS = 48;
// Both tools ask thread questions, so clients place each question's card at the call.
const QUESTION_ASKING_TOOL_NAMES: ReadonlySet<string> = new Set(["question_ask", "design_ask"]);
// The server prefix: "weave", the display name, or a pre-rename "t3-code" form stored activity still carries.
const WEAVE_TOOL_PREFIX =
  "(?:(?:(?:Run|Running)\\s+)?(?:mcp[-_]{1,2})?(?:weavewing|weave(?:[-_ ]direct)?|t3[-_ ]?code(?:[-_ ]direct)?)(?:\\s*·\\s*|__|[-_.:/ ]))?";
const WEAVE_TOOL_SUFFIX = "(?:\\s+(?:complete|completed))?";
const TRACKED_ANSWER_TOOL = new RegExp(
  `^${WEAVE_TOOL_PREFIX}answer_give${WEAVE_TOOL_SUFFIX}$`,
  "i",
);
const DECISION_RECORD_TOOL = new RegExp(
  `^${WEAVE_TOOL_PREFIX}decision_record${WEAVE_TOOL_SUFFIX}$`,
  "i",
);
const ARTIFACT_WRITE_TOOL = new RegExp(
  `^${WEAVE_TOOL_PREFIX}artifact_write${WEAVE_TOOL_SUFFIX}$`,
  "i",
);
// The name the Codex adapter gives its native image generation.
const IMAGE_GENERATION_TOOL_NAME = "image_gen.imagegen";
// Review tools have no presentation entry, so the Weave server prefix is matched here.
const LIST_WRITE_TOOL = new RegExp(
  `^${WEAVE_TOOL_PREFIX}list_(?:update|rewrite)${WEAVE_TOOL_SUFFIX}$`,
  "i",
);
// Antigravity prepends timestamp and command headers before native MCP and acp-mcp-call JSON results.
const ANTIGRAVITY_RESULT_HEADER =
  /^(?:Created At:[^\n]*\r?\n)(?:Completed At:[^\n]*\r?\n)?(?:Command exited with code 0\.?\r?\n)?(?:\r?\n)*(?:Command output:\r?\n)?/;
const MAX_CONTENT_BLOCKS = 32;
const MAX_ENVELOPE_DEPTH = 4;
const MAX_ENVELOPE_NODES = 128;
const encoder = new TextEncoder();

interface ResultReadBudget {
  remainingBytes: number;
  remainingNodes: number;
  exceeded: boolean;
}

interface ResultEnvelope {
  data?: Record<PropertyKey, unknown>;
  failed: boolean;
}

interface CompactToolOutput {
  isError?: true;
  threadId?: string;
  messageId?: string;
  replyToMessageId?: string;
  taskId?: string;
  scheduledTaskId?: string;
  status?: "rolled_back";
  htmlRender?: HtmlRenderReference;
  [MCP_APP_OUTPUT_KEY]?: McpAppReference;
  thread?: { threadId: string };
  threads?: Array<{ threadId?: string; status?: "rolled_back" }>;
  linkedCount?: number;
  unlinkedCount?: number;
  childThreadId?: string;
  remoteChild?: { threadId: string; environmentId: string };
  link?: string;
  delivery?: "started" | "queued" | "steered" | "restarted";
  reply?: boolean;
  error?: string;
  sentMessage?: string;
  /** The ids `question_ask` assigned, so clients place each question's card at the call. */
  questionIds?: string[];
  trackedAnswer?: { id: string; n: number };
  /** The user tasks a `list_update` or `list_rewrite` call filed, so clients place their cards. */
  filedTasks?: string[];
  /** The decision a `decision_record` call wrote, so clients place its card at the call. */
  decisionId?: string;
  /** The flag a `flag_for_user` call made, so a flag finds the card that shows its passage. */
  flagId?: string;
  /** The mock pages a `design_ask` call published, which go when its thread is deleted. */
  designMocks?: string[];
}

function parseResultJson(
  value: string,
  budget: ResultReadBudget,
): { readonly parsed: unknown } | undefined {
  if (value.length > budget.remainingBytes) {
    budget.exceeded = true;
    return undefined;
  }
  const bytes = encoder.encode(value).byteLength;
  if (bytes > budget.remainingBytes) {
    budget.exceeded = true;
    return undefined;
  }
  budget.remainingBytes -= bytes;
  try {
    return { parsed: JSON.parse(value) };
  } catch {
    const header = ANTIGRAVITY_RESULT_HEADER.exec(value);
    if (!header) return undefined;
    const body = value.slice(header[0].length).trim();
    if (!body) return undefined;
    try {
      return { parsed: JSON.parse(body) };
    } catch {
      return undefined;
    }
  }
}

function readResult(value: unknown, budget: ResultReadBudget, depth = 0): ResultEnvelope {
  if (depth > MAX_ENVELOPE_DEPTH || budget.remainingNodes-- <= 0) {
    budget.exceeded = true;
    return { failed: false };
  }
  if (typeof value === "string") {
    const result = parseResultJson(value, budget);
    return result === undefined ? { failed: false } : readResult(result.parsed, budget, depth + 1);
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CONTENT_BLOCKS) {
      budget.exceeded = true;
      return { failed: false };
    }
    let data: ResultEnvelope["data"];
    let failed = false;
    for (const block of value) {
      const text = Predicate.isObject(block) ? block.text : undefined;
      const result = readResult(
        Predicate.isObject(text) ? (text.text ?? text) : text,
        budget,
        depth + 1,
      );
      data ??= result.data;
      failed ||= result.failed;
      if (budget.exceeded) break;
    }
    return { ...(data === undefined ? {} : { data }), failed };
  }
  if (!Predicate.isObject(value)) return { failed: false };
  const failed =
    value.isError === true ||
    value.is_error === true ||
    value._tag === "OrchestratorMcpFailure" ||
    value.error != null ||
    (typeof value.exitCode === "number" && value.exitCode !== 0);
  const content = value.structuredContent ?? value.content;
  if (content !== undefined) {
    const nested = readResult(content, budget, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  // Only unwrap Antigravity timestamped command output wrappers, preserving outer metadata
  // and using an isolated budget so an oversized `output` never discards valid outer fields.
  if (typeof value.output === "string" && ANTIGRAVITY_RESULT_HEADER.test(value.output)) {
    const subBudget: ResultReadBudget = { ...budget };
    const parsedOutput = parseResultJson(value.output, subBudget);
    if (parsedOutput !== undefined && !subBudget.exceeded) {
      const nested = readResult(parsedOutput.parsed, subBudget, depth + 1);
      if (!subBudget.exceeded && nested.data !== undefined) {
        return { data: { ...value, ...nested.data }, failed: failed || nested.failed };
      }
      if (!subBudget.exceeded) {
        return { data: value, failed: failed || nested.failed };
      }
    }
  }
  return { data: value, failed };
}

function boundedId(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_ID_LENGTH || value.trim() === "") {
    return undefined;
  }
  return Array.from(value).join("");
}

/** Bounded error text for a failed tool result, including provider content envelopes. */
export function toolResultErrorText(value: unknown, depth = 0): string | undefined {
  if (depth > MAX_ENVELOPE_DEPTH + 1) return undefined;
  if (typeof value === "string") {
    if (value.length <= MAX_PARSED_BYTES) {
      try {
        return toolResultErrorText(JSON.parse(value), depth + 1);
      } catch {
        return value.trim() ? value.slice(0, 2048) : undefined;
      }
    }
    return value.trim() ? value.slice(0, 2048) : undefined;
  }
  if (Array.isArray(value)) {
    return (
      value
        .slice(0, MAX_CONTENT_BLOCKS)
        .map((block) => toolResultErrorText(block, depth + 1))
        .filter(Boolean)
        .join("\n")
        .slice(0, 2048) || undefined
    );
  }
  if (!Predicate.isObject(value)) return undefined;
  return (
    toolResultErrorText(value.message, depth + 1) ??
    toolResultErrorText(value.error, depth + 1) ??
    toolResultErrorText(value.structuredContent, depth + 1) ??
    toolResultErrorText(value.content ?? value.text, depth + 1)
  );
}

/** Keeps a readable outgoing preview when the full tool input exceeds the timeline budget. */
export function compactWeaveMessageInput(toolName: string | null, value: unknown) {
  const tool = resolveWeaveMcpMessageTool(toolName);
  if (!tool) return undefined;
  let input = value;
  if (typeof input === "string" && input.length <= 256 * 1024) {
    try {
      input = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  if (!Predicate.isObject(input)) return undefined;
  if (typeof input.toolName === "string") input = input.args;
  if (!Predicate.isObject(input)) return undefined;
  const key = tool === "delegate_task" ? "task" : "message";
  const body = input[key];
  if (typeof body !== "string" || !body.trim()) return undefined;
  const target = Predicate.isObject(input.target) ? input.target : undefined;
  const origin = Predicate.isObject(input.origin) ? input.origin : undefined;
  return {
    [key]:
      body.length > 1024
        ? `${body.slice(0, 1024)}\n… Open tool details for the full message.`
        : body,
    threadId: boundedId(input.threadId),
    environmentId: boundedId(input.environmentId),
    target: { environmentId: boundedId(target?.environmentId) },
    reply: typeof input.reply === "boolean" ? input.reply : undefined,
    replyTo:
      tool === "weave_thread_send" &&
      typeof input.replyTo === "number" &&
      Number.isSafeInteger(input.replyTo) &&
      input.replyTo > 0
        ? input.replyTo
        : undefined,
    origin: {
      event: origin?.event === "reply" ? "reply" : undefined,
      reply: origin?.reply === "not expected" ? "not expected" : undefined,
    },
  };
}

export function compactDynamicToolOutput(
  value: unknown,
  toolName?: string | null,
  failed = false,
): CompactToolOutput | undefined {
  const budget: ResultReadBudget = {
    remainingBytes: MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(value, budget);
  const output: CompactToolOutput = result.failed ? { isError: true } : {};
  const data = budget.exceeded ? undefined : result.data;
  if (resolveWeaveMcpMessageTool(toolName)) {
    if (result.failed || failed) {
      output.isError = true;
      const error = toolResultErrorText(value);
      if (error !== undefined) output.error = error;
    }
    const childThreadId = boundedId(data?.childThreadId);
    if (childThreadId) output.childThreadId = childThreadId;
    const remote = data?.remoteChild;
    if (Predicate.isObject(remote)) {
      const threadId = boundedId(remote.threadId);
      const environmentId = boundedId(remote.environmentId);
      if (threadId && environmentId) output.remoteChild = { threadId, environmentId };
    }
    if (typeof data?.link === "string" && data.link.length <= 2048) output.link = data.link;
    if (typeof data?.reply === "boolean") output.reply = data.reply;
    const delivery = data?.delivery;
    if (
      delivery === "started" ||
      delivery === "queued" ||
      delivery === "steered" ||
      delivery === "restarted"
    )
      output.delivery = delivery;
  }
  if (data !== undefined) {
    for (const key of [
      "threadId",
      "messageId",
      "replyToMessageId",
      "taskId",
      "scheduledTaskId",
    ] as const) {
      const id = boundedId(data[key]);
      if (id !== undefined) output[key] = id;
    }
    if (data.status === "rolled_back") output.status = "rolled_back";
    for (const key of ["linkedCount", "unlinkedCount"] as const) {
      const count = data[key];
      if (typeof count === "number" && Number.isSafeInteger(count)) output[key] = count;
    }
    if (
      typeof data.sentMessage === "string" &&
      data.sentMessage.trim() !== "" &&
      data.sentMessage.length <= SEND_TO_USER_MAX_LENGTH
    ) {
      output.sentMessage = data.sentMessage;
    }
    const questionIds =
      data.questionIds ??
      (resolveWeaveMcpToolId(toolName) === "question_ask" ? data.ids : undefined);
    if (
      Array.isArray(questionIds) &&
      questionIds.length > 0 &&
      questionIds.length <= MAX_THREADS &&
      questionIds.every((id) => typeof id === "string" && /^Q\d{1,9}$/.test(id))
    ) {
      output.questionIds = questionIds;
    }
    if (toolName != null && TRACKED_ANSWER_TOOL.test(toolName)) {
      const ref = Predicate.isObject(data.trackedAnswer)
        ? data.trackedAnswer
        : { id: data.id, n: data.answer };
      if (
        typeof ref.id === "string" &&
        /^A[1-9]\d{0,30}$/.test(ref.id) &&
        typeof ref.n === "number" &&
        Number.isSafeInteger(ref.n) &&
        ref.n > 0
      )
        output.trackedAnswer = { id: ref.id, n: ref.n };
    }
    // The list write files at most this many; an older or larger result keeps its first cards.
    const filedTasks = Array.isArray(data.filedTasks)
      ? data.filedTasks
          .filter((ref): ref is string => typeof ref === "string" && /^T\d{1,9}$/.test(ref))
          .slice(0, LIST_FILED_TASKS_LIMIT)
      : [];
    if (toolName != null && LIST_WRITE_TOOL.test(toolName) && filedTasks.length > 0)
      output.filedTasks = filedTasks;
    const decisionId =
      data.decisionId ??
      (toolName != null && DECISION_RECORD_TOOL.test(toolName) ? data.id : undefined);
    if (typeof decisionId === "string" && /^D-[1-9]\d{0,8}$/.test(decisionId))
      output.decisionId = decisionId;
    if (
      resolveWeaveMcpToolId(toolName) === FLAG_FOR_USER_TOOL_NAME &&
      typeof data.flagId === "string" &&
      /^F[1-9]\d{0,8}$/.test(data.flagId)
    )
      output.flagId = data.flagId;
    if (resolveWeaveMcpToolId(toolName) === "design_ask" && Array.isArray(data.mocks)) {
      const mocks = data.mocks.flatMap((id) => {
        const bounded = boundedId(id);
        return bounded === undefined ? [] : [bounded];
      });
      if (mocks.length > 0) output.designMocks = mocks.slice(0, MAX_DESIGN_MOCKS);
    }
    const htmlRender = readHtmlRenderReference(data.htmlRender);
    if (htmlRender !== undefined) output.htmlRender = htmlRender;
    const mcpApp = readMcpAppReference(data[MCP_APP_OUTPUT_KEY]);
    if (mcpApp !== undefined) output[MCP_APP_OUTPUT_KEY] = mcpApp;
    const nestedThreadId = Predicate.isObject(data.thread)
      ? boundedId(data.thread.threadId)
      : undefined;
    if (nestedThreadId !== undefined) output.thread = { threadId: nestedThreadId };

    if (Array.isArray(data.threads)) {
      let complete = data.threads.length <= MAX_THREADS;
      const threads: NonNullable<CompactToolOutput["threads"]> = [];
      if (complete) {
        for (const entry of data.threads) {
          if (!Predicate.isObject(entry)) {
            complete = false;
            break;
          }
          const threadId = boundedId(entry.threadId);
          const rolledBack = entry.status === "rolled_back";
          if (threadId === undefined && !rolledBack) {
            complete = false;
            break;
          }
          threads.push({
            ...(threadId === undefined ? {} : { threadId }),
            ...(rolledBack ? { status: "rolled_back" as const } : {}),
          });
        }
      }
      if (complete) output.threads = threads;
      else {
        // Partial batches or top-level ids make the summary parser report a false creation count.
        delete output.threadId;
        delete output.status;
      }
    }
  }
  const oversized = () => encoder.encode(JSON.stringify(output)).byteLength > MAX_METADATA_BYTES;
  if (oversized()) {
    delete output.threads;
    delete output.threadId;
    delete output.status;
  }
  const app = output[MCP_APP_OUTPUT_KEY];
  if (app?.csp !== undefined && oversized()) {
    const { csp: _csp, ...rest } = app;
    output[MCP_APP_OUTPUT_KEY] = rest;
  }
  if (oversized()) delete output[MCP_APP_OUTPUT_KEY];
  if (oversized()) {
    delete output.error;
    delete output.link;
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

// OpenCode 2 Code Mode reports a script's nested Weave tool calls as one item with the script's result.
const OPENCODE_CODE_MODE_TOOL_NAME = "execute";

export function htmlRenderFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): HtmlRenderReference | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveWeaveMcpToolId(item.toolName) !== HTML_RENDER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.htmlRender;
}

/** The mock pages a `design_ask` call published; empty when it failed or is another tool. */
export function designMocksFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReadonlyArray<string> {
  if (resolveWeaveMcpToolId(item.toolName) !== "design_ask") return [];
  const output = compactDynamicToolOutput(item.output, item.toolName);
  return output?.isError ? [] : (output?.designMocks ?? []);
}

/**
 * The text `send_to_user` or `flag_for_user` showed the user, which clients render as the agent's
 * own words.
 */
export function sentMessageFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  const tool = resolveWeaveMcpToolId(item.toolName);
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    tool !== SEND_TO_USER_TOOL_NAME &&
    tool !== FLAG_FOR_USER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.sentMessage;
}

/**
 * The question ids a `question_ask` or `design_ask` call created; empty when it failed or is
 * another tool.
 */
export function questionIdsFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReadonlyArray<string> {
  if (!QUESTION_ASKING_TOOL_NAMES.has(resolveWeaveMcpToolId(item.toolName) ?? "")) return [];
  const output = compactDynamicToolOutput(item.output, item.toolName);
  return output?.isError ? [] : (output?.questionIds ?? []);
}

export function trackedAnswerFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly status: string;
  readonly output?: unknown;
}): { readonly id: string; readonly n: number } | undefined {
  if (
    item.status !== "completed" ||
    item.toolName == null ||
    !TRACKED_ANSWER_TOOL.test(item.toolName)
  )
    return undefined;
  const output = compactDynamicToolOutput(item.output, item.toolName);
  return output?.isError ? undefined : output?.trackedAnswer;
}

/** The user tasks a list write filed; empty when it failed, filed none or is another tool. */
export function filedTasksFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReadonlyArray<string> {
  if (item.toolName == null || !LIST_WRITE_TOOL.test(item.toolName)) return [];
  const output = compactDynamicToolOutput(item.output, item.toolName);
  return output?.isError ? [] : (output?.filedTasks ?? []);
}

/** The decision a `decision_record` call wrote; undefined when it failed or is another tool. */
export function decisionIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (item.toolName == null || !DECISION_RECORD_TOOL.test(item.toolName)) return undefined;
  const output = compactDynamicToolOutput(item.output, item.toolName);
  return output?.isError ? undefined : output?.decisionId;
}

/** The flag a `flag_for_user` call made; undefined when it failed or is another tool. */
export function flagIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveWeaveMcpToolId(item.toolName) !== FLAG_FOR_USER_TOOL_NAME) return undefined;
  const output = compactDynamicToolOutput(item.output, item.toolName);
  return output?.isError ? undefined : output?.flagId;
}

function successfulToolData(output: unknown): Record<PropertyKey, unknown> | undefined {
  const budget: ResultReadBudget = {
    remainingBytes: MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(output, budget);
  return result.failed || budget.exceeded ? undefined : result.data;
}

/** The thread-owned file `preview_recording_stop` stored for the agent. */
export function previewRecordingIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveWeaveMcpToolId(item.toolName) !== "preview_recording_stop") return undefined;
  return boundedId(successfulToolData(item.output)?.id);
}

/** Accept app references only when server and tool match the item, so tools cannot impersonate another app source. */
export function mcpAppFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): McpAppReference | undefined {
  const app = compactDynamicToolOutput(item.output)?.[MCP_APP_OUTPUT_KEY];
  return app !== undefined &&
    (item.toolName === `${app.server}.${app.tool}` ||
      item.toolName === claudeMcpToolName(app.server, app.tool))
    ? app
    : undefined;
}

/** Something a tool call handed over in place of words: a page, a document, a picture or files. */
export interface ToolDelivery {
  readonly kind:
    | "page"
    | "document"
    | "design choices"
    | "recording"
    | "picture"
    | "files"
    | "message";
  readonly title?: string;
  /** Where a picture was saved on the agent's machine. */
  readonly path?: string;
  /** Set for a document, which its own tool opens. */
  readonly artifact?: { readonly id: string; readonly threadId: string };
}

const DELIVERY_TOOL_IDS: ReadonlySet<string> = new Set([
  HTML_RENDER_TOOL_NAME,
  "design_ask",
  "preview_recording_stop",
  "weave_thread_send_attachments",
  SEND_TO_USER_TOOL_NAME,
]);

/** Whether a tool of this name can deliver something; `deliveryFromToolItem` tells whether it did. */
export const isDeliveryToolName = (toolName: string): boolean =>
  toolName === IMAGE_GENERATION_TOOL_NAME ||
  toolName === OPENCODE_CODE_MODE_TOOL_NAME ||
  ARTIFACT_WRITE_TOOL.test(toolName) ||
  DELIVERY_TOOL_IDS.has(resolveWeaveMcpToolId(toolName) ?? "");

/** What a finished tool call delivered; undefined when it failed or delivers nothing. */
export function deliveryFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly input?: unknown;
  readonly output?: unknown;
}): ToolDelivery | undefined {
  const page = htmlRenderFromToolItem(item);
  if (page !== undefined) return { kind: "page", title: page.title };
  const app = mcpAppFromToolItem(item);
  if (app !== undefined) return { kind: "page", title: app.tool };
  if (designMocksFromToolItem(item).length > 0) return { kind: "design choices" };
  if (previewRecordingIdFromToolItem(item) !== undefined) return { kind: "recording" };
  const message = sentMessageFromToolItem(item);
  if (message !== undefined) return { kind: "message", title: message };
  if (item.toolName == null) return undefined;
  if (item.toolName === IMAGE_GENERATION_TOOL_NAME) {
    const path = successfulToolData(item.output)?.savedPath;
    return typeof path === "string" ? { kind: "picture", path } : undefined;
  }
  if (ARTIFACT_WRITE_TOOL.test(item.toolName)) {
    const data = successfulToolData(item.output);
    const id = boundedId(data?.id);
    const threadId = boundedId(data?.threadId);
    if (id === undefined || threadId === undefined) return undefined;
    return {
      kind: "document",
      ...(typeof data?.title === "string" ? { title: data.title } : {}),
      artifact: { id, threadId },
    };
  }
  if (resolveWeaveMcpToolId(item.toolName) === "weave_thread_send_attachments") {
    if (boundedId(successfulToolData(item.output)?.messageId) === undefined) return undefined;
    const files = Predicate.isObject(item.input) ? item.input.attachments : undefined;
    const names = (Array.isArray(files) ? files : []).flatMap((file: unknown) =>
      Predicate.isObject(file) && typeof file.name === "string" ? [file.name] : [],
    );
    return { kind: "files", ...(names.length === 0 ? {} : { title: names.join(", ") }) };
  }
  return undefined;
}

// A superset of every needle below, so most outputs are rejected by this single scan.
const FAILURE_HINT =
  /enoent|no such|no files found|not found|commandnotfound|not recognized|cannot (?:find path|be found)|exit/i;

/** Some providers report completion even when command output describes a failure. */
export function toolOutputIndicatesFailure(text: string): boolean {
  return (
    FAILURE_HINT.test(text) &&
    (/file not found|no files found|enoent|no such file|commandnotfoundexception|command not found|is not recognized as the name of a cmdlet|a parameter cannot be found that matches parameter name/i.test(
      text,
    ) ||
      (/cannot find path/i.test(text) && /because it does not exist/i.test(text)) ||
      (/is not recognized/i.test(text) && /the term '/i.test(text)) ||
      /exit(?:ed)? with exit code\s+[1-9]\d*/i.test(text) ||
      /exit code\s*[:\s]\s*[1-9]\d*\b/i.test(text))
  );
}

export interface ToolOutputImage {
  readonly mimeType: string;
  readonly data?: string;
}

/** Raster types only, so agent SVG/HTML cannot be served inline. */
export function readToolOutputImage(block: unknown): ToolOutputImage | null {
  if (!Predicate.isObject(block) || block.type !== "image") return null;
  const source = Predicate.isObject(block.source) ? block.source : undefined;
  if (source !== undefined && source.type !== "base64") return null;
  const mimeType = source === undefined ? block.mimeType : source.media_type;
  const data = source === undefined ? block.data : source.data;
  if (typeof mimeType !== "string" || !isProviderSendTurnSupportedImageMimeType(mimeType)) {
    return null;
  }
  const image = { mimeType: mimeType.toLowerCase() };
  return typeof data === "string" ? { ...image, data } : image;
}

function outputBlocks(value: unknown): ReadonlyArray<unknown> {
  if (Array.isArray(value)) return value;
  if (Predicate.isObject(value) && Array.isArray(value.content)) return value.content;
  return [value];
}

export const MAX_TOOL_OUTPUT_IMAGES = 8;

export const MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH =
  Math.ceil(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 3) * 4;

export function toolOutputImageBlocks(value: unknown): ReadonlyArray<unknown> {
  const blocks: unknown[] = [];
  for (const block of outputBlocks(value)) {
    if (readToolOutputImage(block) === null) continue;
    blocks.push(block);
    if (blocks.length === MAX_TOOL_OUTPUT_IMAGES) break;
  }
  return blocks;
}

/** Order defines the shared tool-output-image asset index. */
export function toolOutputImages(value: unknown): ReadonlyArray<ToolOutputImage> {
  return toolOutputImageBlocks(value).flatMap((block) => readToolOutputImage(block) ?? []);
}

export function mcpToolResultOutput(result: {
  readonly content?: unknown;
  readonly structuredContent?: unknown;
}): unknown {
  const structuredContent =
    (Array.isArray(result.structuredContent) || Predicate.isObject(result.structuredContent)) &&
    Object.keys(result.structuredContent).length === 0
      ? undefined
      : result.structuredContent;
  if (structuredContent != null && toolOutputImages(result.content).length > 0) {
    return { content: result.content, structuredContent };
  }
  return structuredContent ?? result.content;
}

export function omitToolOutputImageData(value: unknown): unknown {
  const omit = (block: unknown) => {
    const image = readToolOutputImage(block);
    return image?.data === undefined ? block : { type: "image", mimeType: image.mimeType };
  };
  if (Array.isArray(value)) return value.map(omit);
  if (Predicate.isObject(value) && Array.isArray(value.content)) {
    return { ...value, content: value.content.map(omit) };
  }
  return omit(value);
}
