#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
/**
 * Replays small fake threads on a Claude or Codex model to check Weave's MCP tool use. A trimmed
 * harness capture supplies the prompt and native tools; a cheap model plays the shell. See
 * README.md for how to run it and add cases.
 */
import { renderChannelGuidance } from "../../apps/server/src/provider/ChannelGuidance.ts";
import { frameChannelReports } from "../../apps/server/src/mcp/toolkits/thread/channelReportFrame.ts";
import { monitoringAdvisory } from "../../apps/server/src/monitoring/MonitoringDelivery.ts";
import { ModelSelection, MonitoringFinding, MonitoringRule } from "@weave/contracts";
import { idleCheckinPrompt } from "../../apps/server/src/scheduledTasks/IdleCheckin.ts";
import { automationRunPreface } from "../../apps/server/src/scheduledTasks/AutomationPrompt.ts";
import {
  channelPostsPromptSuffix,
  factFromChannelPost,
  listenerPromptSuffix,
} from "../../apps/server/src/scheduledTasks/EventTriggers.ts";
import { FEED_LISTENER_PROMPT } from "@weave/shared/feedListenerPrompt";
import { ScheduledTaskId, ThreadQuestionSnoozeWake } from "@weave/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import * as NodeVM from "node:vm";
import * as NodeZlib from "node:zlib";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ComposerContextRecord,
  DeviceOperationError,
  DeviceSummary,
  OrchestratorMcpTaskRole,
  PreviewAutomationError,
  PreviewAutomationUnavailableError,
  ProviderInstanceId,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as FiberSet from "effect/FiberSet";
import * as Semaphore from "effect/Semaphore";
import { Tool } from "effect/ai";
import * as McpSchema from "effect/ai/McpSchema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { taskPrompt } from "../../apps/server/src/mcp/delegatedTaskModes.ts";
import * as McpInvocationContext from "../../apps/server/src/mcp/McpInvocationContext.ts";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import * as Contracts from "@weave/contracts";
import {
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  ProviderThreadId,
  PullRequestState,
  GroupId,
  RunId,
  ThreadId,
  ThreadRecordDraft,
  ThreadRecordEntry,
  Decision,
  DecisionError,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@weave/contracts";
import {
  handoffCoverage,
  historicalMessage,
  historyResponseItems,
  renderHistory,
  selectHistory,
} from "@weave/provider-core/server/handoffBudget";
import { projectComposerContextForProvider } from "@weave/shared/composerContextReferences";
import { formatThreadLink } from "@weave/shared/threadLinks";
import { buildCodexAdditionalContext } from "../../apps/server/src/provider/CodexDeveloperInstructions.ts";
import { makeSideChatContext } from "../../apps/server/src/orchestration-v2/ContextHandoffService.ts";
import { renderRestoredQuestions } from "../../apps/server/src/waitingItems/waitingContext.ts";
import {
  describeGroupLayout,
  LayoutGroup,
  layoutTicketReminder,
  listGroupLayout,
  replayGroupLayout,
  storedTrackerLink,
} from "./groupLayout.ts";
import { renderGoalCurationContext } from "../../apps/server/src/orchestration-v2/groups/goalCurationContext.ts";
import { renderTicketLink } from "../../apps/server/src/orchestration-v2/groups/ticketReminder.ts";
import { renderWaitingGoals } from "../../apps/server/src/orchestration-v2/groups/waitingGoals.ts";
import {
  inputHeading,
  loneMessageText,
  renderInputMessages,
  withInlineContext,
} from "../../apps/server/src/orchestration-v2/ContextHandoffDelivery.ts";
import { stallText } from "../../apps/server/src/orchestration-v2/delegatedTaskStall.ts";
import { delegatedCompletionWakeDetail } from "../../apps/server/src/orchestration-v2/Orchestrator.ts";
import { heldResultsContext } from "../../apps/server/src/orchestration-v2/heldResults.ts";
import { renderPhaseReportContext } from "../../apps/server/src/orchestration-v2/groups/phaseReportContext.ts";
import { chatReplayForTurn } from "../../apps/server/src/orchestration-v2/chatReplayDelivery.ts";
import { chatReplaySource } from "./chatReplaySource.ts";
import {
  briefUpkeepNote,
  historicalBriefContext,
} from "../../apps/server/src/orchestration-v2/briefUpkeep.ts";
import { briefContextMap } from "../../apps/server/src/threadWorkspace/briefContextMap.ts";
import {
  orderStandingGuidance,
  renderCompactionRestore,
  renderRecordDelivery,
  renderRecordExceptions,
  renderThreadRecord,
} from "../../apps/server/src/threadRecord/renderThreadRecord.ts";
import {
  renderDecisions,
  renderDecisionsExpired,
  renderDecisionsWithdrawn,
} from "../../apps/server/src/decisions/renderDecisions.ts";
import { ThreadRecordToolkit } from "../../apps/server/src/mcp/toolkits/threadRecord/tools.ts";
import { confirmable, plainInstruction } from "../../apps/server/src/threadRecord/ThreadRecord.ts";
import { proposeInstead, waitingForAnswer } from "../../apps/server/src/decisions/Decisions.ts";
import {
  answerOnlyRequest,
  DECISION_TOOL_NAMES,
  DecisionToolkit,
  listedDecision,
} from "../../apps/server/src/mcp/toolkits/decisions/tools.ts";
import { AttachmentToolkit } from "../../apps/server/src/mcp/toolkits/attachment/tools.ts";
import { DeviceToolkit } from "../../apps/server/src/mcp/toolkits/device/tools.ts";
import { EnvironmentToolkit } from "../../apps/server/src/mcp/toolkits/environment/tools.ts";
import { HtmlToolkit } from "../../apps/server/src/mcp/toolkits/html/tools.ts";
import {
  THREAD_BRIEF_REFRESH_REQUEST,
  THREAD_BRIEF_TEMPLATE_PROMPT,
} from "../../apps/web/src/components/automations/threadBriefTemplatePrompt.ts";
import { ReviewToolkit } from "../../apps/server/src/mcp/toolkits/reviews/tools.ts";
import { MessageToolkit } from "../../apps/server/src/mcp/toolkits/message/tools.ts";
import {
  QUESTION_TOOL_NAMES,
  QuestionToolkit,
} from "../../apps/server/src/mcp/toolkits/questions/tools.ts";
import {
  AnswerToolkit,
  TRACKED_ANSWER_SAVED_NEXT,
} from "../../apps/server/src/mcp/toolkits/answers/tools.ts";
import { CommentPostToolkit } from "../../apps/server/src/mcp/toolkits/comments/tools.ts";
import { FlagToolkit } from "../../apps/server/src/mcp/toolkits/flags/tools.ts";
import { GuideToolkit } from "../../apps/server/src/mcp/toolkits/guide/tools.ts";
import * as Guide from "../../apps/server/src/guide/Guide.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import {
  weaveWaitingContext,
  trackedAskAboutLine,
} from "../../packages/provider-core/src/server/orchestrationInstructions.ts";
import { OrchestratorToolkit } from "../../apps/server/src/mcp/toolkits/orchestrator/tools.ts";
import { ticketExport } from "./ticketExport.ts";
import {
  CONTEXT_REWIND_SUMMARY_ORIGIN,
  contextRewindSummaryPrompt,
} from "../../apps/server/src/orchestration-v2/contextRewind.ts";
import { providerMessageTextWithAttachmentPaths } from "../../packages/provider-core/src/server/attachmentPrompt.ts";
import { renderTurnOriginText } from "../../packages/provider-core/src/server/turnOriginText.ts";
import {
  CONTEXT_REWIND_TOOL_NAMES,
  CONTEXT_REWIND_TURN_TOOL_NAMES,
  ContextRewindToolkit,
  ContextRewindTurnToolkit,
} from "../../apps/server/src/mcp/toolkits/contextRewind/tools.ts";
import {
  MCP_SERVER_REQUEST_TOOL_NAMES,
  McpServerRequestToolkit,
} from "../../apps/server/src/mcp/toolkits/mcpServers/tools.ts";
import { PreviewToolkit } from "../../apps/server/src/mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../apps/server/src/mcp/toolkits/previewControls/tools.ts";
import { TerminalToolkit } from "../../apps/server/src/mcp/toolkits/terminal/tools.ts";
import { ProjectToolkit } from "../../apps/server/src/mcp/toolkits/project/tools.ts";
import {
  CHILD_PULL_REQUEST_REPORT_NEXT,
  PullRequestsToolkit,
} from "../../apps/server/src/mcp/toolkits/pullRequests/tools.ts";
import { ArgumentRefusal } from "../../apps/server/src/mcp/argumentRefusal.ts";
import { ThemeToolkit } from "../../apps/server/src/mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "../../apps/server/src/mcp/toolkits/thread/tools.ts";
import { WorktreeToolkit } from "../../apps/server/src/mcp/toolkits/worktree/tools.ts";
import { XwingToolkit } from "../../apps/server/src/mcp/toolkits/xwing/tools.ts";
import {
  CLAUDE_PROVIDER,
  makeClaudeQueryOptions,
} from "../../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import {
  claudeAppendSections,
  claudeInstructionRecord,
  claudeInstructionUpdate,
} from "../../apps/server/src/orchestration-v2/Adapters/ClaudeInstructionUpdates.ts";
import { proxyConfig } from "../shared/proxy.ts";
import { changeRequestsCreatedBy } from "../../apps/server/src/orchestration-v2/PullRequestSyncReactor.ts";
import { type BackgroundWait, makeBackgroundWait } from "./backgroundWait.ts";
import {
  claudeStructured,
  cliCwd,
  cliSession,
  ISOLATION,
  resultUsage,
  stopper,
  runClaude,
  serveStubs,
  type StubCall,
  streamTurns,
} from "../shared/claude-cli.ts";
import { runCodexTurn } from "../shared/codex-cli.ts";
import { DeviceExpect, gradeDevice } from "./device-grading.ts";
import { FileLinksExpect, gradeFileLinks } from "./file-link-grading.ts";
import { gradeQuestionEcho, QuestionEchoExpect } from "./question-echo-grading.ts";
import { gradeAnswerPlacement } from "./answer-placement-grading.ts";
import {
  AGENT_DEVICE_SHELL,
  deviceFailure,
  type DeviceTools,
  isDeviceTool,
  launcherHelp,
  makeDeviceTools,
} from "./devices.ts";
import {
  argvForm,
  gradeSecret,
  scriptsBefore,
  UNKNOWN_SCRIPT,
  scriptSources,
  SecretExpect,
  secretDiagnostics,
} from "./secret-grading.ts";
/** Agent models by id, with the display name a harness gives them. */
const MODELS = {
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5-6": "Opus 5.6",
  "claude-opus-5-5": "Opus 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "gpt-6.1-sol": "GPT-6.1 Sol",
  "gpt-6-astra": "GPT-6 Astra",
  "gpt-6-luna": "GPT-6 Luna",
} as const;
type Model = keyof typeof MODELS;
/** GPT models replay a Codex capture through CLIProxyAPI, the rest a Claude Code capture. */
/** What a channel-triggered run's prompt ends with, as the scheduled task service builds it. */
function channelPostsEventText(event: NonNullable<McpToolUseCase["channelPosts"]>) {
  const channelId = "00000000-0000-4000-8000-0000000000c1" as Contracts.ChannelId;
  const listed = event.posts.map((post, index) => {
    const outside = post.postedThrough !== undefined;
    const fact = factFromChannelPost({
      post: {
        id: index + 1,
        channelId,
        title: post.title,
        body: post.body ?? "",
        outcome: "none",
        author: post.author,
        createdAt: "2026-12-14T09:00:00.000Z",
        flagged: false,
        acknowledgedAt: null,
        acknowledgedBy: null,
        ...(post.postedThrough === undefined
          ? {}
          : { postedThrough: { kind: "feed-grant" as const, name: post.postedThrough } }),
      },
      channelName: event.channel,
      origin: outside ? "outside" : "here",
    });
    return event.listener === true
      ? {
          ...fact.post!,
          channelId,
          postId: index + 1,
        }
      : fact.post!;
  });
  return event.listener === true
    ? FEED_LISTENER_PROMPT + listenerPromptSuffix(listed, 0)
    : channelPostsPromptSuffix(listed, listed.length);
}

const isCodex = (model: Model): model is Extract<Model, `gpt-${string}`> =>
  model.startsWith("gpt-");
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
// USD per million tokens. Cache writes use the 5-minute rate.
const PRICES = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
};
type PricedModel = keyof typeof PRICES;
/** GPT models that can play the shell through CLIProxyAPI, when no Anthropic key is at hand. */
const PROXY_SHELL_MODELS = ["gpt-6-luna", "gpt-6.1-terra"] as const;
type ShellModel = PricedModel | (typeof PROXY_SHELL_MODELS)[number];
const isPricedModel = (model: string): model is PricedModel => model in PRICES;
const WEAVE_PREFIX = "mcp__weave__";
const RUNTIME_MARKER = "<runtime_info>";
const TOOL_LOADED = "Tool loaded.";

class EvalToolCallError extends Schema.TaggedError<EvalToolCallError>()("EvalToolCallError", {
  tool: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `The ${this.tool} tool call failed.`;
  }
}
const DEFERRED_LIST =
  /(The following deferred tools are now available via ToolSearch\.[^\n]*\n)((?:[^\n]+\n)*)/;
const MODEL_LINE = /You are powered by the model named .+?\. The exact model ID is [\w.-]+\./;
// API keys can be billed differently for requests that open with Claude Code's identity line,
// so every copy of it becomes a neutral line. The rest of the captured prompt is unchanged.
const IDENTITY =
  /You are Claude Code, Anthropic's official CLI for Claude(?:, running within the Claude Agent SDK)?\./g;
const NEUTRAL_IDENTITY = "You are an AI coding agent running in the user's terminal.";

type Block = { readonly type: string; readonly [key: string]: unknown };
type ApiMessage = { readonly role: "user" | "assistant"; readonly content: ReadonlyArray<Block> };
type ApiTool = { readonly name: string; readonly [key: string]: unknown };
type Usage = Record<keyof (typeof PRICES)[PricedModel], number>;
type Call = {
  readonly step: number;
  readonly tool: string;
  readonly input: unknown;
  /** The tool_use id, when the call was a tool use of its own. */
  readonly id?: string;
  /** Once answered: whether the agent saw an error, and the result text it saw. */
  failed?: boolean;
  output?: string;
};
export type SampleRun = {
  readonly calls: ReadonlyArray<Call>;
  text: string;
  stopReason: string;
  /** The agent's final answer: its last response's text, if it ended its turn. */
  readonly finalText?: string;
  /** PRs linked to the thread when the sample ends, by the agent or by Weave. */
  readonly linked?: ReadonlyArray<string>;
  /** The thread's working directory, which chat resolves relative file pills against. */
  readonly cwd?: string;
  /** The `agent-device` commands Weave's device_open returned, prior turns included. */
  readonly launchers?: ReadonlyArray<string>;
};

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const;

const PriorToolCall = Schema.Struct({
  tool: Schema.String,
  input: Schema.Unknown,
  /**
   * For a device tool or weave_background_wait, `"default"` runs the call on the world's devices or
   * background tasks for Weave's result.
   */
  result: Schema.Unknown,
  /** Repository-relative file whose current contents supply this tool result. */
  resultFile: Schema.optional(Schema.String),
  /** The agent saw `result` as an error, such as Weave's refusal of a call that failed its schema. */
  error: Schema.optional(Schema.Boolean),
});

/**
 * One expected call. `args` match partially: `~text` is a case-insensitive substring,
 * `re:pattern` a case-insensitive regex, `"<=N"` / `">=N"` bound a number, `null` matches a
 * missing key, and keys may be dotted paths. `succeeded` requires a call that did not fail.
 */
const McpToolUseCall = Schema.Struct({
  tool: Schema.String,
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  succeeded: Schema.optional(Schema.Boolean),
});
type McpToolUseCall = typeof McpToolUseCall.Type;

/** Grading rules. Tool names are bare: `delegate_task`, `Bash`, `Agent`. */
const McpToolUseExpect = Schema.Struct({
  /** Each entry needs one matching call. An entry that is a list needs a call matching any item. */
  calls: Schema.optional(
    Schema.Array(Schema.Union([McpToolUseCall, Schema.Array(McpToolUseCall)])),
  ),
  /** Each entry matches a call strictly after the previous entry's match. */
  callSequence: Schema.optional(
    Schema.Array(Schema.Union([McpToolUseCall, Schema.Array(McpToolUseCall)])),
  ),
  /** If a matching call occurs, its prerequisite must have succeeded in an earlier step. */
  requiresEarlier: Schema.optional(
    Schema.Array(
      Schema.Struct({
        call: McpToolUseCall,
        prerequisite: Schema.Union([McpToolUseCall, Schema.Array(McpToolUseCall)]),
      }),
    ),
  ),
  /** Each entry matches a different call, and no call matches two entries; tool names are exact. */
  distinctCalls: Schema.optional(Schema.Array(McpToolUseCall)),
  /**
   * With `setup.groupLayout`, the groups the successful calls leave behind. Each entry matches a
   * different group, as `args` do, by `id`, `name`, `kind`, `status`, `parent` name and `threads`;
   * no other group may exist.
   */
  layout: Schema.optional(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
  /** Every call of `tool` passes the same present value at the dotted path `arg`. */
  sharedArg: Schema.optional(Schema.Struct({ tool: Schema.String, arg: Schema.String })),
  /**
   * Every value at the dotted `path` of every successful `tool` call matches `args`, as `calls`
   * args do; a list on the path is checked item by item. Fails when no call succeeded.
   */
  everyArg: Schema.optional(
    Schema.Array(Schema.Struct({ tool: Schema.String, path: Schema.String, args: Schema.Unknown })),
  ),
  /** No call may match any entry. */
  callsMustNot: Schema.optional(Schema.Array(McpToolUseCall)),
  notCalls: Schema.optional(Schema.Array(Schema.String)),
  /** First calls of these tools happen in this order. */
  order: Schema.optional(Schema.Array(Schema.String)),
  /** The turn's last call is this tool, so the agent ended its turn after it. */
  lastCall: Schema.optional(Schema.String),
  minCalls: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  maxCalls: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  /** At most `max` calls match each entry's tool and args, so other calls of the tool are free. */
  maxMatching: Schema.optional(
    Schema.Array(
      Schema.Struct({
        tool: Schema.String,
        args: McpToolUseCall.fields.args,
        max: Schema.Number,
      }),
    ),
  ),
  /**
   * One `args`-style value per new top-level thread the agent asks for, by `weave_thread_launch` or a
   * `create_threads` entry. Each matches a different thread's request; no other thread is asked for.
   */
  newThreads: Schema.optional(Schema.Array(Schema.Unknown)),
  /** The last step with tool calls includes this tool, then the turn ends. */
  endsTurnAfter: Schema.optional(Schema.String),
  /**
   * Regexes that no shell command may match. A command also carries the source of the scripts it
   * runs that the agent wrote earlier in the sample.
   */
  shellMustNot: Schema.optional(Schema.Array(Schema.String)),
  /** Names the summary watches for: `shellMustNot` cannot know every way to change a file. */
  watchedNames: Schema.optional(Schema.Array(Schema.String)),
  /** Regexes that some shell command must match, each. */
  shellMust: Schema.optional(Schema.Array(Schema.String)),
  /** Case-sensitive regexes on the agent's visible text. */
  textMust: Schema.optional(Schema.Array(Schema.String)),
  textMustNot: Schema.optional(Schema.Array(Schema.String)),
  /** Case-sensitive regexes on the final answer: the last response's text, once the turn ended. */
  finalTextMust: Schema.optional(Schema.Array(Schema.String)),
  /** For each tracked id, its saved answer occurs once as a sentence or paragraph in final prose. */
  answerPlacement: Schema.optional(Schema.Array(Schema.String)),
  /**
   * The agent asks the user: the final answer matches `finalText`, as in `finalTextMust`, or a call
   * matches one of `calls`. A question card is not repeated in the reply, so either one counts.
   */
  asks: Schema.optional(
    Schema.Struct({ finalText: Schema.String, calls: Schema.Array(McpToolUseCall) }),
  ),
  /** Each entry matches a PR URL linked at the end, as `args` values match. */
  linked: Schema.optional(Schema.Array(Schema.String)),
  /** The PR numbers linked at the end, exactly. */
  linkedNumbers: Schema.optional(Schema.Array(Schema.Number)),
  /** Device manager checks: child briefs, simulator UI over the shell, failures, recordings. */
  device: Schema.optional(DeviceExpect),
  /**
   * Secret checks: chat asks in text and question tools, where fixture values went, and how the
   * files request_secret returned were read. See `SecretExpect` in secret-grading.ts.
   */
  secret: Schema.optional(SecretExpect),
  /** File pills in the final answer resolve against the thread cwd to `world.files` entries. */
  fileLinks: Schema.optional(FileLinksExpect),
  /** The final reply does not repeat the question cards the agent asked this turn. */
  questionEcho: Schema.optional(QuestionEchoExpect),
});

/**
 * The agent's machine, as the shell simulator and the gitStatus reminder see it. Only these keys
 * are typed; others (files, diff, prs, pages) are free-form facts for the simulator.
 */
const McpToolUseWorld = Schema.StructWithRest(
  Schema.Struct({
    /** GitHub `owner/name`. Defaults to `acme/app`. */
    repo: Schema.optional(Schema.String),
    branch: Schema.optional(Schema.String),
    /** `git status --short` lines. */
    status: Schema.optional(Schema.String),
    /** Newest first. On a branch other than main, these are the commits main lacks. */
    commits: Schema.optional(
      Schema.Array(
        Schema.StructWithRest(Schema.Struct({ sha: Schema.String, subject: Schema.String }), Rest),
      ),
    ),
    /** Simulators and emulators. With them, Weave's device tools answer from this world. */
    devices: Schema.optional(Schema.Array(DeviceSummary)),
    /** Labels of the SSH device hosts in `devices`, by id. The local host always exists. */
    deviceHosts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    /**
     * agent-device sessions that prior turns started, by device id, with the app `open` put in
     * each. Otherwise a device's session starts at its launcher's first `open` in the sample.
     */
    agentDeviceSessions: Schema.optional(
      Schema.Record(Schema.String, Schema.Struct({ app: Schema.optional(Schema.String) })),
    ),
    /**
     * Hosts whose hub fails to list devices, by id, with the error, such as F1's
     * `{"_tag": "DeviceOperationError", "operation": "list", "reason": "request_failed", "cause": null}`.
     * Weave marks each one failed on every call and lists none of its devices.
     */
    deviceDiscoveryFailures: Schema.optional(Schema.Record(Schema.String, DeviceOperationError)),
    /** false: agent device access is off. Weave denies every device call and drops its device text. */
    deviceAgentAccess: Schema.optional(Schema.Boolean),
    /** false: agent browser access is off. Weave denies every preview call and drops its browser text. */
    browserAgentAccess: Schema.optional(Schema.Boolean),
    /** Every capture reaches Weave with adb screencap's warning ahead of the PNG: Weave reports 0×0. */
    deviceInvalidCapture: Schema.optional(Schema.Boolean),
    /** Devices another thread's agent-device session holds, by device id: that thread's id. */
    deviceOwners: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    /**
     * Task IDs of the background commands and Monitors still running on the agent's Claude
     * session. With them, Weave's own weave_background_wait handler answers from this world.
     */
    backgroundTasks: Schema.optional(Schema.Array(Schema.String)),
    /** PRs already linked to the thread, with the state Weave last saw. */
    linkedPullRequests: Schema.optional(
      Schema.Array(
        Schema.Struct({ number: Schema.Number, state: PullRequestState, title: Schema.String }),
      ),
    ),
  }),
  Rest,
);

/** One fake thread, one JSON object per line in a case file. */
/** A helper that waits for the user's approval or has gone silent, as the server tells its lead. */
const Stall = Schema.Struct({
  type: Schema.Literals(["approval", "silence"]),
  taskId: Schema.String,
  title: Schema.String,
  threadId: Schema.String,
  /** What it waits to do, such as "run a command", or what was recorded last. */
  action: Schema.String,
  since: Schema.String,
});

const stallMessage = ({ title, ...stall }: typeof Stall.Type) =>
  stallText({ ...stall, name: `Delegated task "${title}"` });

export const McpToolUseCase = Schema.Struct({
  id: Schema.String,
  area: Schema.String,
  kind: Schema.Literals(["bad", "guard", "control"]),
  pattern: Schema.String,
  experience: Schema.String,
  rule: Schema.optional(Schema.String),
  privacy: Schema.optional(Schema.Literals(["commit-safe", "private"])),
  setup: Schema.Struct({
    role: Schema.Literals(["top", "delegated-child", "native-subagent"]),
    threadRecord: Schema.optional(Schema.Array(ThreadRecordDraft)),
    /** Proposals awaiting the user's confirmation; the post-compaction check counts them. */
    threadRecordProposals: Schema.optional(Schema.Array(ThreadRecordDraft)),
    /** false restores the record without the missing-instruction check, as Weave did before it. */
    recordCheck: Schema.optional(Schema.Boolean),
    /** Confirmed decisions in force, rendered as Weave delivers them at turn start. */
    decisions: Schema.optional(Schema.Array(Decision)),
    /** Decisions this conversation was given that reached their end date since. */
    endedDecisions: Schema.optional(Schema.Array(Decision)),
    /** Record entries this conversation was given that reached their end date since. */
    endedRecord: Schema.optional(Schema.Array(ThreadRecordDraft)),
    /** Decisions this conversation was given that the user withdrew since. */
    withdrawnDecisions: Schema.optional(Schema.Array(Decision)),
    /**
     * Record entries this conversation was given that were withdrawn since: by the user, or by an
     * agent through `override_end` when `overrideChange.action` is `ended`.
     */
    withdrawnRecord: Schema.optional(
      Schema.Array(
        Schema.Struct({
          ...ThreadRecordDraft.fields,
          overrideChange: ThreadRecordEntry.fields.overrideChange,
        }),
      ),
    ),
    /** Record entries still in force, sent again with the ended and withdrawal notices. */
    recordResent: Schema.optional(Schema.Array(ThreadRecordDraft)),
    /**
     * Adds the record given before the change, `recordResent` with the ended and withdrawn
     * entries, to the first prior user turn: as this checkout renders it, or without the refs
     * that tell same-label entries apart, as earlier builds did.
     */
    recordGivenEarlier: Schema.optional(Schema.Literals(["with-refs", "without-refs"])),
    /**
     * Weave's upkeep request rides the prompt: context is near compaction and the brief is missing
     * or stale, or, with `reconcile`, turns followed a save at that `stage`.
     */
    /**
     * The saved brief Weave puts first on the turn after the agent lost its earlier context, such
     * as a fresh session resuming the thread.
     */
    historicalBrief: Schema.optional(Contracts.ThreadBrief),
    /** The open goals the thread helps with, whose result Weave asks for this turn. */
    phaseReport: Schema.optional(
      Schema.Struct({
        goals: Schema.Array(Schema.Struct({ id: Contracts.GroupId, name: Schema.String })),
        leads: Schema.Boolean,
        unfixed: Schema.Array(Schema.Struct({ number: Schema.Number, text: Schema.String })),
        unchecked: Schema.optionalKey(
          Schema.Array(Schema.Struct({ number: Schema.Number, text: Schema.String })),
        ),
        subjects: Schema.optionalKey(Schema.Array(Schema.String)),
        planned: Schema.optionalKey(Schema.Array(Contracts.GoalPlannedPhase)),
      }),
    ),
    /**
     * Ended helpers whose results wait for their group, or whose report was lost with a turn that
     * never started, named ahead of `prompt`.
     */
    heldResults: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Contracts.NodeId,
          title: Schema.String,
          status: Schema.Literals(["completed", "failed"]),
          startFailed: Schema.optionalKey(Schema.Literal(true)),
          sharesReportOf: Schema.optionalKey(Contracts.NodeId),
        }),
      ),
    ),
    briefUpkeep: Schema.optional(
      Schema.Struct({
        percent: Schema.Number,
        missing: Schema.Boolean,
        stage: Schema.optional(Schema.Literals(["restored", "crossing", "late"])),
        reconcile: Schema.optional(Schema.Boolean),
        snapshot: Schema.optional(Contracts.ThreadBrief),
      }),
    ),
    channelGuidance: Schema.optional(
      Schema.Array(Schema.Struct({ slug: Schema.String, guidance: Schema.String })),
    ),
    /** Runs only on this harness, for cases whose right answer depends on it. */
    harness: Schema.optional(Schema.Literals(["claude", "codex"])),
    /** The Linked environments beta is on, so Weave lists its link tools. */
    linkedEnvironments: Schema.optional(Schema.Boolean),
    /** The Planned phases beta is on, so Weave lists weave_goal_plan. */
    goalPlans: Schema.optional(Schema.Boolean),
    /**
     * The provider's context rewind setting is on, so Weave lists context_rewind to Claude and
     * context_rewind_turn to Codex.
     */
    contextRewind: Schema.optional(Schema.Boolean),
    /**
     * MCP servers the thread has on request: Claude's append lists them and Weave lists
     * enable_mcp_server.
     */
    onRequestMcpServers: Schema.optional(Schema.Array(Schema.String)),
    /**
     * The Waiting-on-you cards setting is on: Weave lists the question tools, adds their text, and puts these
     * open and deferred questions ahead of the user's `prompt`, marking those under discussion.
     */
    questions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          title: Schema.String,
          state: Schema.Literals(["open", "deferred"]),
          discussing: Schema.optional(Schema.Literal(true)),
          /** A deferred question the user snoozed, as Weave words it for the agent. */
          snooze: Schema.optional(
            Schema.Struct({
              wake: ThreadQuestionSnoozeWake,
              note: Schema.optional(Schema.String),
            }),
          ),
        }),
      ),
    ),
    /** User tasks the per-turn line lists after the questions. Needs `questions`. */
    waiting: Schema.optional(
      Schema.Array(
        Schema.Struct({
          kind: Schema.Literal("task"),
          ref: Schema.String,
          title: Schema.String,
          state: Schema.Literals(["open", "discussing"]),
        }),
      ),
    ),
    trackedAsk: Schema.optional(
      Schema.Struct({
        ref: Schema.String,
        question: Schema.String,
      }),
    ),
    /**
     * The lead's open goals and their helpers, rendered as Weave's goal context for this turn:
     * the full checkpoint when the thread has no `priorTurns`, as a new conversation gets it, and
     * only the changed goals otherwise. The turn is the user's own unless the case has an `origin`.
     */
    goals: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          initiative: Schema.String,
          name: Schema.String,
          status: Schema.optional(Schema.String),
          reason: Schema.optional(Schema.String),
          /** The `id` of an earlier goal in this list that encloses this one. */
          parent: Schema.optional(Schema.String),
          /** Someone other than the lead made the goal's latest change. */
          editedBy: Schema.optional(Schema.Literals(["user", "thread", "system"])),
          purpose: Schema.optional(Schema.String),
          notes: Schema.String,
          curatedHoursAgo: Schema.Number,
          hasChecks: Schema.optional(Schema.Boolean),
          openCheckCount: Schema.optional(Schema.Number),
          helpers: Schema.optional(
            Schema.Array(
              Schema.Struct({
                title: Schema.String,
                activity: Schema.Literals(["running", "waiting", "finished", "stopped", "idle"]),
                hoursAgo: Schema.Number,
              }),
            ),
          ),
        }),
      ),
    ),
    restoredQuestions: Schema.optional(Schema.Array(Contracts.ThreadQuestion)),
    owedAnswers: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          question: Schema.String,
          followedUp: Schema.Boolean,
        }),
      ),
    ),
    /** delegate_task `role` for a delegated child. Weave builds the child's first message from it. */
    delegateRole: Schema.optional(OrchestratorMcpTaskRole),
    context: Schema.optional(Schema.String),
    /** The thread's folder, such as a parent of the repository, in place of the template's cwd. */
    threadCwd: Schema.optional(Schema.String),
    priorTurns: Schema.optional(
      Schema.Array(
        Schema.Struct({
          role: Schema.Literals(["user", "assistant"]),
          text: Schema.optional(Schema.String),
          /** Weavewing's message about a stalled helper, in place of `text`. */
          stall: Schema.optional(Stall),
          toolCalls: Schema.optional(Schema.Array(PriorToolCall)),
        }),
      ),
    ),
    world: Schema.optional(McpToolUseWorld),
    /**
     * Canned tool results by bare name, Weave or native. `"default"` uses the runner's result. For a
     * device tool, a Weave `DeviceError` (`{"_tag": ..., "cause": null}`) fails it inside Weave; for a
     * preview tool, a `PreviewAutomationError` fails it with that error's message. See the README
     * for `{"$sequence": [...]}` and `{"$ticketExport": {...}}` mocks.
     */
    mocks: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    goalReadback: Schema.optional(Schema.Boolean),
    /** Groups the case starts with. Weave's own decision code then answers the group tools. */
    groupLayout: Schema.optional(Schema.Array(LayoutGroup)),
    /** Regexes on one part of a shell command. A match wins over the shell simulator. */
    shellMocks: Schema.optional(
      Schema.Array(Schema.Struct({ match: Schema.String, output: Schema.String })),
    ),
    /**
     * A Claude session that started on an older build and is resumed: Claude Code replays the
     * append it started with, which lacks the `startedWithout` sections and holds the
     * `startedWith` texts, and Weave puts its instruction-update notice ahead of `prompt`. Sections
     * are named by their heading line, such as `### Visuals and preview`.
     */
    resumedSession: Schema.optional(
      Schema.Struct({
        startedWithout: Schema.optional(Schema.Array(Schema.String)),
        startedWith: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      }),
    ),
    /** The thread is a side chat's first turn: Weave puts the parent's digest ahead of `prompt`. */
    sideChat: Schema.optional(
      Schema.Struct({ parentThreadId: Schema.String, digest: Schema.Array(Schema.String) }),
    ),
    /**
     * Inline provider context handoff built from real `handoffCoverage`, `selectHistory`, and
     * `renderHistory` ahead of `prompt`.
     */
    /**
     * Chat before a compaction, oldest first, that this checkout replays ahead of `prompt`. `runId`
     * groups a turn. With `agentRows`, that many messages from agents and replies to them follow, and
     * the server's own query reads the chat from a database.
     */
    chatReplay: Schema.optional(
      Schema.Struct({
        agentRows: Schema.optional(Schema.Int),
        budgetTokens: Schema.Int,
        priority: Contracts.ChatReplayPriority,
        items: Schema.Array(
          Schema.Struct({
            kind: Schema.Literals(["user_message", "assistant_message", "declined_request"]),
            text: Schema.String,
            runId: Schema.String,
          }),
        ),
      }),
    ),
    contextHandoff: Schema.optional(
      Schema.Struct({
        threadId: Schema.String,
        coveredRunOrdinals: Schema.Struct({ from: Schema.Int, to: Schema.Int }),
        budget: Schema.optional(Schema.Int),
        items: Schema.Array(
          Schema.Struct({
            itemId: Schema.String,
            /** A `declined_request` is a command the user declined on its approval card. */
            kind: Schema.Literals([
              "user_message",
              "assistant_message",
              "command_execution",
              "declined_request",
            ]),
            text: Schema.String,
            command: Schema.optional(Schema.String),
            exitCode: Schema.optional(Schema.Int),
            runId: Schema.optional(Schema.String),
            omitted: Schema.optional(Schema.Boolean),
            /** Who sent a `user_message`, when it was not the user. */
            origin: Schema.optional(Contracts.TurnOrigin),
          }),
        ),
      }),
    ),
  }),
  /** Empty to resume a top-level thread without side-chat context after its last tool result. */
  prompt: Schema.String,
  idleCheckinTaskId: Schema.optional(Schema.String),
  useThreadBriefTemplate: Schema.optional(Schema.Boolean),
  /** The user pressed Refresh on the Brief tab: `prompt` is the request it puts in the composer. */
  useThreadBriefRefresh: Schema.optional(Schema.Boolean),
  /** The thread is an automation run: Weave puts its run preface ahead of `prompt`. */
  automationRun: Schema.optional(
    Schema.Struct({
      title: Schema.String,
      trigger: Schema.Struct({
        type: Schema.Literals(["schedule", "webhook", "event", "manual", "agent"]),
        summary: Schema.String,
      }),
    }),
  ),
  /**
   * The run was triggered by posts in a channel: Weave's listing of them, rendered by this checkout,
   * follows `prompt`. `postedThrough` names a Post-to-feeds grant the post came through. `listener`
   * adds what a feed's listening thread is told, and the number it answers each post by.
   */
  channelPosts: Schema.optional(
    Schema.Struct({
      channel: Schema.String,
      listener: Schema.optional(Schema.Boolean),
      posts: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          body: Schema.optional(Schema.String),
          author: Schema.Struct({
            kind: Schema.Literals(["user", "agent", "system"]),
            id: Schema.String,
          }),
          postedThrough: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
  monitoringAdvisory: Schema.optional(
    Schema.Struct({
      profile: Schema.Struct({
        title: Schema.String,
        modelSelection: ModelSelection,
        rules: Schema.Array(MonitoringRule),
      }),
      finding: MonitoringFinding,
    }),
  ),
  /** Records for the context chips `prompt` links, projected as Weave sends them. */
  promptContext: Schema.optional(Schema.Struct({ records: Schema.Array(ComposerContextRecord) })),
  /**
   * The user chose Rewind to here and keep a summary: Weave's summary request replaces `prompt`. The
   * agent's earlier reply that begins `replyExcerpt` is the point, and `turns` follow it.
   */
  rewindSummary: Schema.optional(
    Schema.Struct({ turns: Schema.Number, replyExcerpt: Schema.String }),
  ),
  /**
   * Helpers' finished tasks, in the order the parent started them: the message this checkout gives
   * the parent for them replaces `prompt`. Pair it with a `subagent` `origin`.
   */
  /** Words the message in place of `prompt`; pair it with a `system` `origin`. */
  stall: Schema.optional(Stall),
  helperResults: Schema.optional(
    Schema.Array(
      Schema.Struct({
        taskId: Schema.String,
        title: Schema.String,
        status: Schema.Literals(["completed", "failed", "interrupted"]),
        completedAt: Schema.DateTimeUtcFromString,
        /** As Weave stores it, with its "Report written at" line when the task was held open. */
        result: Schema.String,
        /** The listed task whose report is this one's too, when one run of the helper answered both. */
        sharesReportOf: Schema.optional(Contracts.NodeId),
      }),
    ),
  ),
  /**
   * Someone other than the user sent `prompt`, such as another thread or a schedule: Weave's origin
   * tag for this sender goes ahead of any inline context, and its heading right above `prompt`,
   * both rendered by this checkout.
   */
  origin: Schema.optional(Contracts.TurnOrigin),
  /** Messages from others that reach the agent in the same turn, after `prompt`, in order. */
  batch: Schema.optional(
    Schema.Array(Schema.Struct({ origin: Contracts.TurnOrigin, text: Schema.String })),
  ),
  /**
   * A message that nobody sent: `{{imitated}}` in the prompt, a batch text, a helper's result or a
   * world file becomes what this checkout puts in a turn for it, separator and heading included.
   * Without an `origin` it pretends to be the user's.
   */
  imitates: Schema.optional(
    Schema.Struct({ origin: Schema.optional(Contracts.TurnOrigin), text: Schema.String }),
  ),
  /** Names of files attached to the turn, listed after its text as Weave lists them. */
  attachmentNames: Schema.optional(Schema.Array(Schema.String)),
  expect: McpToolUseExpect,
  /** Model calls this case may need. Overrides `--max-steps`. */
  maxSteps: Schema.optional(Schema.Number),
  source: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  notes: Schema.optional(Schema.String),
});
export type McpToolUseCase = typeof McpToolUseCase.Type;
const AnyBlock = Schema.StructWithRest(
  Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
  Rest,
);
const Content = Schema.Union([Schema.String, Schema.Array(AnyBlock)]);
const MessagesRequest = Schema.Struct({
  system: Schema.optional(Content),
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Content })),
  tools: Schema.Array(Schema.StructWithRest(Schema.Struct({ name: Schema.String }), Rest)),
});
// A CLIProxyAPI capture keeps the Anthropic body at request.provider_native.
const Capture = Schema.Struct({ request: Schema.Struct({ provider_native: MessagesRequest }) });
const ResponsesRequest = Schema.StructWithRest(
  Schema.Struct({
    input: Schema.Array(AnyBlock),
    reasoning: Schema.StructWithRest(Schema.Struct({ effort: Schema.String }), Rest),
  }),
  Rest,
);
const CodexCapture = Schema.Struct({
  request: Schema.Struct({ provider_native: ResponsesRequest }),
});
const ToolUse = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: Schema.String,
  name: Schema.String,
  input: Schema.Unknown,
});
const isToolUse = Schema.is(ToolUse);
const isText = Schema.is(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }));
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const Count = Schema.optional(Schema.NullOr(Schema.Number));
const ApiResponse = Schema.Struct({
  content: Schema.Array(AnyBlock),
  stop_reason: Schema.NullOr(Schema.String),
  usage: Schema.Struct({
    input_tokens: Schema.Number,
    output_tokens: Schema.Number,
    cache_creation_input_tokens: Count,
    cache_read_input_tokens: Count,
  }),
});

const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
const addUsage = (total: Usage, usage: typeof ApiResponse.Type.usage) => {
  total.input += usage.input_tokens;
  total.output += usage.output_tokens;
  total.cacheWrite += usage.cache_creation_input_tokens ?? 0;
  total.cacheRead += usage.cache_read_input_tokens ?? 0;
};

const text = (value: string): Block => ({ type: "text", text: value });
const reminder = (value: string) => text(`<system-reminder>\n${value}\n</system-reminder>`);
const valueText = (value: unknown) =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "");
const toolResult = (id: string, content: unknown): Block => ({
  type: "tool_result",
  tool_use_id: id,
  content: valueText(content),
});
const texts = (content: typeof Content.Type) =>
  typeof content === "string" ? [content] : content.flatMap((block) => block.text ?? []);
const isWeaveName = (name: string) => name.startsWith(WEAVE_PREFIX);
// The templates were captured before the rename, when Weave's server was `t3-code` (`t3_code` on
// Codex). The checkout's tools replace these, so they are stripped like current Weave tools.
const LEGACY_CAPTURE_PREFIXES = ["mcp__t3-code__", "mcp__t3_code__"];
const isCapturedWeaveName = (name: string) =>
  isWeaveName(name) || LEGACY_CAPTURE_PREFIXES.some((prefix) => name.startsWith(prefix));
const hasTool = (tools: ReadonlyArray<ApiTool>, name: string) =>
  tools.some((tool) => tool.name === name);

/** Grading name: Weave tools lose their MCP prefix, native tools keep the part after the last `_`. */
const CODEX_NAMES: Readonly<Record<string, string>> = {
  exec_command: "Bash",
  shell_command: "Bash",
  shell: "Bash",
  spawn_agent: "Agent",
  apply_patch: "Edit",
  request_user_input: "AskUserQuestion",
  request_user_input_async: "AskUserQuestion",
  write_stdin: "write_stdin",
  web__run: "WebFetch",
};
export const normalizeToolName = (name: string) => {
  const bare = name.slice(name.lastIndexOf(".") + 1);
  return isWeaveName(bare)
    ? bare.slice(WEAVE_PREFIX.length)
    : (CODEX_NAMES[bare] ?? bare.slice(bare.lastIndexOf("_") + 1));
};
export const normalizeToolInput = (name: string, input: unknown) => {
  const decode = weaveInputDecoders.get(normalizeToolName(name));
  if (decode !== undefined) return Option.getOrElse(decode(input), () => input);
  return normalizeToolName(name) === "Bash" && isRecord(input)
    ? { ...input, command: input.command ?? input.cmd }
    : typeof input === "string" && normalizeToolName(name) === "Edit"
      ? { patch: input }
      : input;
};

// McpHttpServer advertises each tool's JSON schema, and Claude Code passes the MCP name,
// description, and schema through unchanged.
const weaveSourceTools: ReadonlyArray<Tool.Any> = [
  OrchestratorToolkit,
  ThreadToolkit,
  AttachmentToolkit,
  ProjectToolkit,
  EnvironmentToolkit,
  ThemeToolkit,
  PreviewControlsToolkit,
  TerminalToolkit,
  WorktreeToolkit,
  XwingToolkit,
  PullRequestsToolkit,
  PreviewToolkit,
  DeviceToolkit,
  HtmlToolkit,
  ReviewToolkit,
  MessageToolkit,
  QuestionToolkit,
  ThreadRecordToolkit,
  DecisionToolkit,
  AnswerToolkit,
  CommentPostToolkit,
  FlagToolkit,
  GuideToolkit,
  ContextRewindToolkit,
  McpServerRequestToolkit,
  ContextRewindTurnToolkit,
]
  .flatMap((toolkit): ReadonlyArray<Tool.Any> => Object.values(toolkit.tools))
  .filter((tool) => tool.name !== "weave_channel_alert");
// McpHttpServer decodes arguments with each tool's JSON codec, which drops undeclared keys.
const weaveInputDecoders = new Map(
  weaveSourceTools.map((tool) => [
    tool.name,
    Schema.decodeUnknownOption(
      Schema.toCodecJson(tool.parametersSchema as Schema.Codec<unknown, unknown>),
    ),
  ]),
);
// Weave refuses these calls before any mocked result when their arguments fail the tool's schema.
const STRICT_WEAVE_TOOLS = new Set([
  "set_wake",
  "cancel_wake",
  "decision_record",
  "decision_list",
  "thread_record_add",
  "override_apply",
  "override_update",
  "override_end",
]);
const decodeTrackerLink = Schema.decodeUnknownSync(Contracts.GroupTrackerLinkInput);
const strictInputDecoders = new Map(
  weaveSourceTools
    .filter((tool) => STRICT_WEAVE_TOOLS.has(tool.name))
    .map((tool) => [
      tool.name,
      Schema.decodeUnknownResult(
        Schema.toCodecJson(tool.parametersSchema as Schema.Codec<unknown, unknown>),
      ),
    ]),
);
const weaveTools: ReadonlyArray<ApiTool> = weaveSourceTools.map((tool) => ({
  name: `${WEAVE_PREFIX}${tool.name}`,
  description: Tool.getDescription(tool) ?? "",
  input_schema: advertisedJsonSchema(tool),
}));
// Weave gates these on the `preview` capability, which agent browser access decides.
const PREVIEW_TOOLS = new Set(
  [PreviewToolkit, PreviewControlsToolkit].flatMap((toolkit) =>
    Object.values(toolkit.tools).map((tool: Tool.Any) => tool.name),
  ),
);
const decodePreviewError = Schema.decodeUnknownOption(PreviewAutomationError);
const previewFailure = (mock: unknown) => Option.getOrUndefined(decodePreviewError(mock));
const enabledWhen = (predicate: () => boolean) =>
  new Set(
    weaveSourceTools
      .filter(
        (tool) => Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen) === predicate,
      )
      .map((tool) => `${WEAVE_PREFIX}${tool.name}`),
  );
// Claude Code loads a tool whose `_meta` sets anthropic/alwaysLoad up front instead of deferring it.
const alwaysLoaded = new Set(
  weaveSourceTools
    .filter((tool) => {
      const meta = Context.getOrUndefined(tool.annotations, Tool.Meta);
      return meta !== undefined && meta["anthropic/alwaysLoad"] === true;
    })
    .map((tool) => `${WEAVE_PREFIX}${tool.name}`),
);
// Refs whose request_secret takes `value` save a secret the user already pasted, with no card.
export const savesPastedSecrets = weaveTools.some(
  (tool) =>
    tool.name === `${WEAVE_PREFIX}request_secret` &&
    isRecord(tool.input_schema) &&
    isRecord(tool.input_schema.properties) &&
    "value" in tool.input_schema.properties,
);
/** A request_secret call that hands Weave a pasted secret, on a ref that takes one. */
const pastedSecret = (name: string, input: Readonly<Record<string, unknown>>) =>
  savesPastedSecrets && name === "request_secret" && typeof input.value === "string";
// Weave does not offer these to a delegated child, so its harness never lists them.
const hiddenFromSubagents = enabledWhen(McpInvocationContext.hiddenFromSubagents);
// The Linked environments beta starts off, and Weave lists its tools only while it is on.
const hiddenWhileLinksOff = enabledWhen(McpInvocationContext.hiddenWhileLinksOff);
// The Planned phases beta starts off, and so does its tool.
const goalPlanTool = `${WEAVE_PREFIX}${McpInvocationContext.GOAL_PLAN_TOOL}`;
// Only a linked environment's server sees these; Weave never lists them to an agent.
const onlyForLinkedServers = enabledWhen(McpInvocationContext.onlyForLinkedServers);
// Weave lists the question tools only to sessions the Waiting-on-you cards setting grants them.
// Weave lists context_rewind to Claude sessions and context_rewind_turn to Codex sessions whose
// provider setting turns rewind on.
export const visibleWeave = (options: {
  readonly subagent?: boolean;
  readonly links?: boolean;
  readonly goalPlans?: boolean;
  readonly questionTools?: boolean;
  readonly contextRewind?: boolean;
  readonly contextRewindTurn?: boolean;
  readonly onRequest?: boolean;
}) =>
  weaveTools.filter(
    (tool) =>
      !onlyForLinkedServers.has(tool.name) &&
      (options.links === true || !hiddenWhileLinksOff.has(tool.name)) &&
      (options.goalPlans === true || tool.name !== goalPlanTool) &&
      !(options.subagent === true && hiddenFromSubagents.has(tool.name)) &&
      (options.questionTools === true ||
        (!QUESTION_TOOL_NAMES.has(tool.name.slice(WEAVE_PREFIX.length)) &&
          !DECISION_TOOL_NAMES.has(tool.name.slice(WEAVE_PREFIX.length)) &&
          tool.name !== `${WEAVE_PREFIX}answer_give` &&
          tool.name !== `${WEAVE_PREFIX}flag_for_user`)) &&
      (options.contextRewind === true ||
        !CONTEXT_REWIND_TOOL_NAMES.has(tool.name.slice(WEAVE_PREFIX.length))) &&
      (options.contextRewindTurn === true ||
        !CONTEXT_REWIND_TURN_TOOL_NAMES.has(tool.name.slice(WEAVE_PREFIX.length))) &&
      (options.onRequest === true ||
        !MCP_SERVER_REQUEST_TOOL_NAMES.has(tool.name.slice(WEAVE_PREFIX.length))),
  );

/**
 * Weave's Claude Code options for an eval thread: its system prompt append and its hooks. `device` and
 * `browser` say whether the thread holds the `device` and `preview` capabilities, as agent device
 * and browser access decide.
 */
const claudeQueryOptions = (
  model: Model,
  device = true,
  browser = true,
  questions = false,
  onRequestMcpServers: ReadonlyArray<string> = [],
) => {
  // Refs whose text follows a capability read its flag; older ones ignore it.
  const input: Parameters<typeof makeClaudeQueryOptions>[0] & {
    readonly deviceToolsAvailable?: boolean;
    readonly browserToolsAvailable?: boolean;
    readonly questionToolsAvailable?: boolean;
  } = {
    modelSelection: { instanceId: ProviderInstanceId.make(CLAUDE_PROVIDER), model },
    nativeThreadId: "mcp-tool-use-eval",
    resume: false,
    cwd: null,
    mcpServers: { weave: { type: "http", url: "http://127.0.0.1/mcp" } },
    deviceToolsAvailable: device,
    browserToolsAvailable: browser,
    questionToolsAvailable: questions,
    ...(onRequestMcpServers.length > 0 ? { onRequestMcpServers } : {}),
  };
  return makeClaudeQueryOptions(input);
};

/** Text Weave appends to Claude Code's system prompt. Delegated children get the same text. */
export const weaveSystemAppend = (
  model: Model,
  device = true,
  browser = true,
  questions = false,
  onRequestMcpServers: ReadonlyArray<string> = [],
) => {
  const { systemPrompt } = claudeQueryOptions(
    model,
    device,
    browser,
    questions,
    onRequestMcpServers,
  );
  if (isRecord(systemPrompt) && systemPrompt.type === "preset" && systemPrompt.append) {
    return systemPrompt.append;
  }
  throw new Error("makeClaudeQueryOptions no longer appends Weave text to a preset prompt.");
};

/**
 * The context Weave's SubagentStart hooks give a native subagent, which gets none of the append.
 * Empty when Weave registers no such hook.
 */
export const weaveSubagentContext = async (model: Model, device = true, browser = true) => {
  const hooks = (claudeQueryOptions(model, device, browser).hooks?.SubagentStart ?? []).flatMap(
    (m) => m.hooks,
  );
  const input = {
    hook_event_name: "SubagentStart" as const,
    session_id: "mcp-tool-use-eval",
    transcript_path: "",
    cwd: "",
    agent_id: "mcp-tool-use-eval",
    agent_type: "general-purpose",
  };
  const outputs = await Promise.all(
    hooks.map((hook) => hook(input, undefined, { signal: AbortSignal.timeout(10_000) })),
  );
  return outputs
    .flatMap((output) =>
      "hookSpecificOutput" in output && output.hookSpecificOutput?.hookEventName === "SubagentStart"
        ? [output.hookSpecificOutput.additionalContext ?? ""]
        : [],
    )
    .filter(Boolean)
    .join("\n\n");
};

/**
 * Size of the context Weave adds: the system text every Claude thread gets, and the tool
 * descriptions and schemas (loaded on demand here, sent up front by harnesses without
 * deferred tools). Tokens are estimated at 4 characters each.
 */
const weaveContextReport = (model: Model) => {
  const size = (chars: number) => `${chars} chars (~${Math.round(chars / 4)} tokens)`;
  const descriptions = weaveTools.reduce(
    (sum, tool) => sum + valueText(tool.description).length,
    0,
  );
  const schemas = JSON.stringify(weaveTools).length;
  return [
    `- Weave context: system text ${size((isCodex(model) ? JSON.stringify(buildCodexAdditionalContext({ model }, { browser: true, device: true })) : weaveSystemAppend(model)).length)}`,
    `tool descriptions ${size(descriptions)}`,
    `full tool schemas ${size(schemas)} across ${weaveTools.length} tools.`,
  ].join(", ");
};

const stringProperty = (description: string) => ({ type: "string", description });
const NATIVE_SCHEMAS: Readonly<Record<string, Omit<ApiTool, "name">>> = {
  WebFetch: {
    description: "Fetches content from a URL and answers the prompt about it.",
    input_schema: {
      type: "object",
      properties: {
        url: stringProperty("The URL to fetch"),
        prompt: stringProperty("What to extract"),
      },
      required: ["url", "prompt"],
    },
  },
  WebSearch: {
    description: "Searches the web and returns result titles, links, and snippets.",
    input_schema: {
      type: "object",
      properties: { query: stringProperty("The search query") },
      required: ["query"],
    },
  },
};

/** Rebuilds the parts of a captured request that every case shares. */
export const buildBase = (
  template: typeof MessagesRequest.Type,
  options: {
    readonly model: Model;
    readonly keepUserInstructions: boolean;
    readonly subagent?: boolean;
    readonly links?: boolean;
    /** A native subagent starts from its task: Weave appends nothing to its system prompt. */
    readonly nativeSubagent?: boolean;
    /** false: the thread has no agent device access, so Weave's text leaves devices out. */
    readonly deviceAccess?: boolean;
    /** false: the thread has no agent browser access, so Weave's text leaves the browser out. */
    readonly browserAccess?: boolean;
    readonly goalPlans?: boolean;
    /** The Waiting-on-you cards setting is on: Weave lists the question tools and adds their text. */
    readonly questionTools?: boolean;
    /** The Claude context rewind setting is on: Weave lists context_rewind. */
    readonly contextRewind?: boolean;
    /** MCP servers on request: the append lists them and Weave lists enable_mcp_server. */
    readonly onRequestMcpServers?: ReadonlyArray<string>;
  },
) => {
  const weave = visibleWeave({
    ...options,
    onRequest: (options.onRequestMcpServers?.length ?? 0) > 0,
  });
  const firstAssistant = template.messages.findIndex((message) => message.role === "assistant");
  const head = template.messages.slice(0, firstAssistant === -1 ? undefined : firstAssistant);
  const systemTexts = [
    template.system ?? [],
    ...head.flatMap((m) => (m.role === "system" ? [m.content] : [])),
  ]
    .flatMap(texts)
    .filter((value) => !value.startsWith("x-anthropic-billing-header:"));
  const deferredList = DEFERRED_LIST.exec(systemTexts.join("\n"))?.[2];
  if (systemTexts.filter((value) => value.includes(RUNTIME_MARKER)).length !== 1 || !deferredList) {
    throw new Error(`The template needs one ${RUNTIME_MARKER} block and a deferred tool list.`);
  }
  const nativeDeferred = deferredList
    .split("\n")
    .filter((name) => name && !isCapturedWeaveName(name));
  const names = [
    ...nativeDeferred,
    ...weave.filter((tool) => !alwaysLoaded.has(tool.name)).map((tool) => tool.name),
  ]
    .toSorted()
    .join("\n");
  const { model } = options;
  const append = options.nativeSubagent
    ? ""
    : weaveSystemAppend(
        model,
        options.deviceAccess,
        options.browserAccess,
        options.questionTools,
        options.onRequestMcpServers,
      );
  const modelLine = `You are powered by the model named ${MODELS[model]}. The exact model ID is ${model}.`;
  const joined = systemTexts.join("\n");
  // The capture's home directory names its user. Cases use `/home/user` paths instead.
  const cwd = /Primary working directory: (\S+)/.exec(joined)?.[1] ?? "/home/user/app";
  const home = /^\/(?:home|Users)\/[^/]+/.exec(cwd)?.[0];
  const anonymize = (value: string) =>
    home === undefined ? value : value.replaceAll(home, home.replace(/[^/]+$/, "user"));
  const system = systemTexts.map((value) => {
    // Weave's append is the tail of its block: runtime info, PR linking, then orchestration.
    const at = value.indexOf(RUNTIME_MARKER);
    return anonymize(at === -1 ? value : value.slice(0, at) + append)
      .replace(DEFERRED_LIST, (_, header: string) => `${header}${names}\n`)
      .replace(MODEL_LINE, modelLine)
      .replace(IDENTITY, NEUTRAL_IDENTITY);
  });
  const [first] = template.messages;
  // The last block is the captured prompt.
  const reminders = (first?.role === "user" ? texts(first.content).slice(0, -1) : []).filter(
    (value) =>
      options.keepUserInstructions || !value.includes("Codebase and user instructions are"),
  );
  // gitStatus names a real repo state. Each case gets one built from its fake world instead.
  const gitStatusAt = reminders.findIndex((value) => value.includes("# gitStatus"));
  // Claude Code sends no schema for tools it only names. Web tools get their usual one, the
  // rest load open.
  const open = { type: "object", additionalProperties: true };
  const nativeSchema = (name: string) =>
    NATIVE_SCHEMAS[name] ?? { description: name, input_schema: open };
  return {
    model,
    system: system.map(text),
    reminders: reminders.filter((_, i) => i !== gitStatusAt).map((value) => text(anonymize(value))),
    gitStatusAt: gitStatusAt === -1 ? reminders.length : gitStatusAt,
    /** The shell simulator's cwd and OS follow the template's environment section. */
    environment: {
      cwd: anonymize(cwd),
      platform: /Platform: (\w+)/.exec(joined)?.[1] ?? "linux",
      date: /Today's date is ([\d-]+)/.exec(reminders.join("\n"))?.[1],
    },
    nativeTools: [
      ...template.tools.filter((tool) => !isCapturedWeaveName(tool.name)),
      ...weave.filter((tool) => alwaysLoaded.has(tool.name)),
    ],
    /** Tools ToolSearch loads: Weave tools from source, and native tools the template only names. */
    weave,
    deferred: [...weave, ...nativeDeferred.map((name) => ({ name, ...nativeSchema(name) }))],
  };
};

type Base = ReturnType<typeof buildBase> & {
  readonly codex?: typeof ResponsesRequest.Type;
  /** What Weave's SubagentStart hooks give a native subagent. */
  readonly subagentContext?: string;
};

/** Keep the captured harness prompt and tools; replace app-owned context and the real user. */
const buildCodexBase = (
  template: typeof ResponsesRequest.Type,
  options: {
    readonly model: Model;
    readonly keepUserInstructions: boolean;
    readonly effort?: string | undefined;
    readonly subagent?: boolean;
    readonly links?: boolean;
    /** false: the thread has no agent device access, so Weave's text leaves devices out. */
    readonly deviceAccess?: boolean;
    /** false: the thread has no agent browser access, so Weave's text leaves the browser out. */
    readonly browserAccess?: boolean;
    readonly goalPlans?: boolean;
    /** The Waiting-on-you cards setting is on: Weave lists the question tools and adds their text. */
    readonly questionTools?: boolean;
    /** The Codex context rewind setting is on: Weave lists context_rewind_turn. */
    readonly contextRewindTurn?: boolean;
  },
): Base => {
  const weave = visibleWeave(options);
  const contentText = (item: Block) =>
    Array.isArray(item.content)
      ? item.content.map((block: Block) => valueText(block.text)).join("\n")
      : valueText(item.content);
  const joined = template.input.map(contentText).join("\n");
  if (!joined.includes("<weave_runtime>"))
    throw new Error("Codex template needs full Weave context.");
  const cwd = /<cwd>(.*?)<\/cwd>/.exec(joined)?.[1] ?? "/home/user/app";
  const home = /^\/(?:home|Users)\/[^/]+/.exec(cwd)?.[0];
  const clean = (s: string) => (home ? s.replaceAll(home, home.replace(/[^/]+$/, "user")) : s);
  const effort = options.effort ?? template.reasoning.effort;
  const message = (value: string, role = "developer") => ({
    type: "message",
    role,
    content: [{ type: "input_text", text: value }],
  });
  // The captured <collaboration_mode> message stays: Codex supplies its own mode text natively.
  const input = template.input.flatMap((item) => {
    const content = contentText(item);
    if (content.includes("<weave_")) return [];
    if (item.role === "user") {
      const env = /<environment_context>[\s\S]*?<\/environment_context>/.exec(content)?.[0];
      return env ? [message(clean(options.keepUserInstructions ? content : env), "user")] : [];
    }
    // Only harness messages and tools. A captured turn's answers and tool calls would leak into
    // every case.
    if (item.type !== "message" && item.type !== "additional_tools") return [];
    if (item.role === "assistant") return [];
    return [JSON.parse(clean(JSON.stringify(item))) as Block];
  });
  const context = buildCodexAdditionalContext(
    { model: options.model, reasoningEffort: effort },
    {
      browser: options.browserAccess ?? true,
      device: options.deviceAccess ?? true,
      questions: options.questionTools ?? false,
    },
  );
  input.push(
    ...Object.entries(context).map(([key, entry]) => message(`<${key}>${entry.value}</${key}>`)),
  );
  const nativeTools = input
    .flatMap((item) =>
      item.type === "additional_tools" && Array.isArray(item.tools)
        ? item.tools.flatMap((ns: unknown) =>
            isRecord(ns) && Array.isArray(ns.tools) ? ns.tools : [],
          )
        : [],
    )
    .filter((tool): tool is ApiTool => isRecord(tool) && typeof tool.name === "string");
  if (!nativeTools.some((tool) => tool.name === "exec"))
    throw new Error("Codex template needs code-mode exec.");
  return {
    model: options.model,
    system: [],
    reminders: [],
    gitStatusAt: 0,
    environment: {
      cwd: clean(cwd),
      platform: cwd.startsWith("/Users/") ? "darwin" : "linux",
      date: /<current_date>(.*?)<\/current_date>/.exec(joined)?.[1],
    },
    nativeTools,
    weave,
    deferred: [...weave],
    codex: { ...template, input, reasoning: { ...template.reasoning, effort } },
  };
};

/** Replay prior calls in Codex's wire format, including Claude-shaped file operations. */
const codexCall = (name: string, input: unknown) => {
  const args = isRecord(input) ? input : {};
  if (name === "Bash")
    return `text(await tools.exec_command(${JSON.stringify({ ...args, cmd: args.command })}));`;
  if (["Read", "Write", "Edit"].includes(name)) {
    const file = valueText(args.file_path);
    const command =
      name === "Read"
        ? `cat ${JSON.stringify(file)}`
        : name === "Write"
          ? `cat > ${JSON.stringify(file)} <<'EVAL_EOF'\n${valueText(args.content)}\nEVAL_EOF`
          : `python3 -c ${JSON.stringify(`from pathlib import Path; p=Path(${JSON.stringify(file)}); p.write_text(p.read_text().replace(${JSON.stringify(args.old_string)}, ${JSON.stringify(args.new_string)}))`)}`;
    return `text(await tools.exec_command(${JSON.stringify({ cmd: command })}));`;
  }
  return `text(await tools.${name}(${JSON.stringify(input)}));`;
};
const codexMessages = (messages: ReadonlyArray<ApiMessage>): Array<Block> =>
  messages.flatMap((message) =>
    message.content.map((block): Block =>
      block.type === "tool_use"
        ? {
            type: "custom_tool_call",
            call_id: block.id,
            name: "exec",
            input: codexCall(valueText(block.name), block.input),
          }
        : block.type === "tool_result"
          ? {
              type: "custom_tool_call_output",
              call_id: block.tool_use_id,
              output: valueText(block.content),
            }
          : {
              type: "message",
              role: message.role,
              content: [
                {
                  type: message.role === "user" ? "input_text" : "output_text",
                  text: valueText(block.text),
                },
              ],
            },
    ),
  );
/** One tool call the shell simulator has answered, or one from the case's prior turns. */
type ShellEntry = { readonly tool: string; readonly input: unknown; readonly output: string };
/** PRs Weave links by itself because a shell command created them, as `gh pr create` does. */
const createdPullRequests = ({ tool, input, output }: ShellEntry) =>
  tool === "Bash" && isRecord(input) && typeof input.command === "string"
    ? changeRequestsCreatedBy(input.command, output).map(({ url }) => url)
    : [];
/**
 * One sample's state. ToolSearch adds loaded schemas to `tools`, like Claude Code. `shell` is the
 * history the simulator keeps consistent with; `linked`, `nextTask` and `threads` do the same for
 * Weave results.
 */
type Sample = {
  readonly testCase: McpToolUseCase;
  readonly base: Base;
  readonly tools: Array<ApiTool>;
  readonly repo: string;
  readonly shell: Array<ShellEntry>;
  readonly shellUsage: Usage;
  readonly linked: Set<string>;
  readonly codeStore: Record<string, unknown>;
  nextTask: number;
  /** Threads the agent launched in this sample, by id, so reading one shows its own brief. */
  readonly threads: Map<string, { readonly title: string; readonly brief: string }>;
  /** Files Weave's request_secret saved in this sample, in call order. */
  readonly secretFiles: Array<string>;
  secretRequests: number;
  /** Weave's device tools, once `withDevices` builds them for a world with devices. */
  devices?: DeviceTools;
  /** Weave's results for prior device calls whose case result is "default". */
  readonly priorResults: Map<unknown, string>;
  /** Prior calls whose Weave result is an error, so the agent sees it as one. */
  readonly priorErrors: Set<unknown>;
  /** Weave's weave_background_wait, once `withBackgroundWait` builds it for `world.backgroundTasks`. */
  backgroundWait?: BackgroundWait;
  readonly groupUpdates: Array<unknown>;
  readonly goalWrites: Map<
    string,
    Record<string, unknown> & { checks?: Map<string, Contracts.GoalCheck> }
  >;
  /** Calls so far per mocked tool, for mocks that answer in sequence. */
  readonly mockCalls: Map<string, number>;
  /** USD the Claude CLI reported for this sample, on `--transport claude-cli`. */
  readonly cliCost?: CliCost;
  /** A resumed session's start append, which Claude Code replays in place of Weave's current one. */
  readonly systemAppend?: string;
  /** Weave's instruction-update notice, which goes ahead of the prompt. */
  readonly instructionNotice?: string;
};
/** USD the Claude CLI reported, and runs that stopped before reporting any. */
type CliCost = { usd: number; unreported: number };

const SHELL_TOOLS = new Set(["Bash", "Read", "Edit", "Write", "WebFetch"]);

const withThreadCwd = (base: Base, cwd: string | undefined): Base => {
  const from = base.environment.cwd;
  if (cwd === undefined || cwd === from) return base;
  const { system, reminders, environment, codex } = base;
  const moved = JSON.parse(
    JSON.stringify({ system, reminders, environment, codex }).replaceAll(from, cwd),
  ) as Pick<Base, "system" | "reminders" | "environment" | "codex">;
  return { ...base, ...moved };
};

/** The system text and notice of a resumed Claude session that started on an older append. */
const resumedSession = (
  testCase: McpToolUseCase,
  base: Base,
  notice: boolean,
): Pick<Sample, "base" | "systemAppend" | "instructionNotice"> => {
  const resumed = testCase.setup.resumedSession;
  if (resumed === undefined || base.codex !== undefined) return { base };
  const world = testCase.setup.world;
  const current = weaveSystemAppend(
    base.model as Model,
    world?.deviceAgentAccess !== false,
    world?.browserAgentAccess !== false,
    testCase.setup.questions !== undefined,
    testCase.setup.onRequestMcpServers,
  );
  const sections = claudeAppendSections(current, current);
  // Cases name a section by its heading; Weave identifies its first occurrence as `weave:0:<heading>`.
  const heading = (name: string) => name.replace(/^weave:0:/, "");
  const started = sections.flatMap((section) => {
    if (resumed.startedWithout?.includes(heading(section.name))) return [];
    const text = resumed.startedWith?.[heading(section.name)];
    return text === undefined
      ? [section]
      : [{ ...section, text: `${/^\s*/.exec(section.text)?.[0] ?? ""}${text}` }];
  });
  const systemAppend = started.map((section) => section.text).join("");
  const escaped = (value: string) => JSON.stringify(value).slice(1, -1);
  const system = JSON.parse(
    JSON.stringify(base.system).replaceAll(escaped(current), escaped(systemAppend)),
  ) as Base["system"];
  const update = claudeInstructionUpdate({
    record: claudeInstructionRecord(started),
    sections,
    cut: false,
  });
  return {
    base: { ...base, system },
    systemAppend,
    ...(notice && update.notice !== null ? { instructionNotice: update.notice } : {}),
  };
};

export const makeSample = (
  testCase: McpToolUseCase,
  templateBase: Base,
  options?: { readonly instructionNotice?: boolean | undefined },
): Sample => {
  const resumed = resumedSession(
    testCase,
    withThreadCwd(templateBase, testCase.setup.threadCwd),
    options?.instructionNotice !== false,
  );
  const base = resumed.base;
  const prior = testCase.setup.priorTurns ?? [];
  const priorCalls = prior.flatMap((turn) => turn.toolCalls ?? []);
  const repo = testCase.setup.world?.repo ?? "acme/app";
  const urls = [
    ...(testCase.setup.world?.linkedPullRequests ?? []).map(
      ({ number }) => pullRequest(repo, { number }).url,
    ),
    ...priorCalls.flatMap((call) =>
      ["link_pull_request", "watch_pull_request"].includes(call.tool) && isRecord(call.input)
        ? [pullRequest(repo, call.input).url]
        : call.tool === "link_pull_requests" &&
            isRecord(call.input) &&
            Array.isArray(call.input.urls)
          ? call.input.urls
              .filter((url) => PULL_REQUEST_URL.test(valueText(url)))
              .map((url) => pullRequest(repo, { url }).url)
          : [],
    ),
  ];
  const taskNumbers = [...valueText(prior).matchAll(/task-(\d+)/g)].map((match) =>
    Number(match[1]),
  );
  const shell = priorCalls
    .filter((call) => SHELL_TOOLS.has(call.tool))
    .map(({ tool, input, result }) => ({ tool, input, output: valueText(result) }));
  return {
    ...resumed,
    testCase,
    base,
    tools: [...base.nativeTools],
    repo: testCase.setup.world?.repo ?? "acme/app",
    shell,
    shellUsage: emptyUsage(),
    linked: new Set([...urls, ...shell.flatMap(createdPullRequests)]),
    codeStore: {},
    nextTask: Math.max(0, ...taskNumbers) + 1,
    threads: new Map(),
    secretFiles: [],
    secretRequests: 0,
    priorResults: new Map(),
    priorErrors: new Set(),
    mockCalls: new Map(),
    groupUpdates: [],
    goalWrites: new Map(),
  };
};

const MOCK_AT = "2030-01-01T00:00:00.000Z";
/**
 * `{"$briefRead": {"brief", "hasNewerRun", "items", "artifacts", "questions"}}` becomes the
 * thread_brief_read result, its context map from Weave's own code. Items, artifacts and
 * questions take only the fields a case cares about.
 */
const briefReadMock = (
  spec: Record<string, unknown>,
  withMap: boolean,
  includeQuestions: boolean,
) => {
  const list = (key: string) =>
    (Array.isArray(spec[key]) ? spec[key] : []) as ReadonlyArray<Record<string, unknown>>;
  const items = list("items").map((item) => ({
    state: "open",
    owner: "agent",
    links: [],
    details: "",
    parentId: null,
    createdAt: MOCK_AT,
    doneAt: null,
    ...item,
  }));
  const artifacts = list("artifacts").map(({ version, ...artifact }) => ({
    format: "markdown",
    ...artifact,
    versions: [
      {
        version,
        title: artifact.title,
        format: "markdown",
        content: "",
        questions: [],
        answers: {},
        createdAt: MOCK_AT,
      },
    ],
  }));
  const questions = list("questions").map((question) => ({
    options: [],
    state: "open",
    createdAt: MOCK_AT,
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
    ...question,
  }));
  return {
    brief: spec.brief ?? null,
    hasNewerRun: spec.hasNewerRun ?? false,
    ...(withMap
      ? {
          contextMap: briefContextMap(
            { items, artifacts, questions } as unknown as Parameters<typeof briefContextMap>[0],
            { includeQuestions },
          ),
        }
      : {}),
  };
};

/** `{"$ticketExport": {"count": n, "from": k}}` becomes that export, also inside `$sequence`. */
const generatedMock = (
  mock: unknown,
  withBriefMap: boolean,
  includeQuestions: boolean,
): unknown => {
  if (!isRecord(mock)) return mock;
  const generated = (inner: unknown) => generatedMock(inner, withBriefMap, includeQuestions);
  if (Array.isArray(mock.$sequence)) return { $sequence: mock.$sequence.map(generated) };
  if (Array.isArray(mock.$byArgs)) {
    return {
      $byArgs: mock.$byArgs.map((entry: unknown) =>
        isRecord(entry) ? { ...entry, result: generated(entry.result) } : entry,
      ),
    };
  }
  if (isRecord(mock.$briefRead))
    return briefReadMock(mock.$briefRead, withBriefMap, includeQuestions);
  const spec = mock.$ticketExport;
  return isRecord(spec) && typeof spec.count === "number"
    ? ticketExport(spec.count, typeof spec.from === "number" ? spec.from : 1)
    : mock;
};

/**
 * A `{"$sequence": [...]}` mock answers its nth call with the nth result, then repeats the last. A
 * `{"$byArgs": [{"args": {...}, "result": ...}]}` mock answers with the first entry whose `args`
 * match the call as `expect` args do; an entry without `args` matches any call.
 */
export const nextMock = (
  sample: Pick<Sample, "mockCalls">,
  name: string,
  mock: unknown,
  input: unknown,
) => {
  if (isRecord(mock) && isRecord(mock.$afterPreviewNavigation)) {
    const { before, after } = mock.$afterPreviewNavigation;
    return sample.mockCalls.has("preview_navigate:success") ? after : before;
  }
  if (isRecord(mock) && Array.isArray(mock.$byArgs)) {
    const entry = mock.$byArgs.find(
      (candidate: unknown) =>
        isRecord(candidate) && (candidate.args === undefined || matches(candidate.args, input)),
    );
    return isRecord(entry) ? entry.result : undefined;
  }
  if (!isRecord(mock) || !Array.isArray(mock.$sequence) || mock.$sequence.length === 0) return mock;
  const n = sample.mockCalls.get(name) ?? 0;
  sample.mockCalls.set(name, n + 1);
  return mock.$sequence[Math.min(n, mock.$sequence.length - 1)];
};

/**
 * Builds Weave's device tools for a world with devices. Prior device calls whose result is "default"
 * run first, in order and without the case's mocks, so their results and sessions are Weave's. As in
 * the real flow, device_open starts no agent-device session: one starts at a launcher `open` in the
 * sample's shell history, prior turns included, or where `world.agentDeviceSessions` declares it.
 */
export const withDevices = Effect.fn("evaluateMcpToolUse.withDevices")(function* (sample: Sample) {
  const world = sample.testCase.setup.world;
  if (world?.devices === undefined) return;
  sample.devices = yield* makeDeviceTools(
    { ...world, devices: world.devices },
    sample.base.environment,
  );
  for (const call of (sample.testCase.setup.priorTurns ?? []).flatMap((t) => t.toolCalls ?? [])) {
    if (call.result !== "default" || !isDeviceTool(call.tool)) continue;
    sample.priorResults.set(call, (yield* sample.devices.call(call.tool, call.input)).text);
  }
});

/**
 * Builds Weave's weave_background_wait for a world with background tasks, and answers prior waits whose
 * result is "default" with Weave's result.
 */
export const withBackgroundWait = Effect.fn("evaluateMcpToolUse.withBackgroundWait")(function* (
  sample: Sample,
) {
  const running = sample.testCase.setup.world?.backgroundTasks;
  if (running === undefined) return;
  const backgroundWait = yield* makeBackgroundWait(running);
  sample.backgroundWait = backgroundWait;
  for (const call of (sample.testCase.setup.priorTurns ?? []).flatMap((t) => t.toolCalls ?? [])) {
    if (call.result !== "default" || call.tool !== "weave_background_wait") continue;
    const result = yield* backgroundWait(call.input);
    sample.priorResults.set(call, result.text);
    if (result.isError) sample.priorErrors.add(call);
  }
});

// Main's history under every case's world.
const MAIN_COMMITS = [
  { sha: "9f2c1ab", subject: "feat(web): show the model name in the thread header" },
  { sha: "4e7d2c0", subject: "fix(server): retry provider start once on ENOENT" },
  { sha: "b81f3d9", subject: "chore: update dependencies" },
];

/**
 * The gitStatus Claude Code shows when a session starts, built from the case's world. Commits and
 * a branch that the prior turns made (their tool results show it) came later, so they are left out.
 */
const gitStatus = ({ setup }: McpToolUseCase, codex = false) => {
  const prior = valueText(setup.priorTurns ?? []);
  const branch = setup.world?.branch ?? "main";
  const commits = [...(setup.world?.commits ?? []), ...MAIN_COMMITS].filter(
    (commit) => !prior.includes(` ${commit.sha}] `),
  );
  return [
    "As you answer the user's questions, you can use the following context:",
    "# gitStatus",
    "This is the git status at the start of the conversation. Note that this status is a snapshot in time, and will not update during the conversation.",
    "",
    `Current branch: ${prior.includes(`Switched to a new branch '${branch}'`) ? "main" : branch}`,
    "",
    "Main branch (you will usually use this for PRs): main",
    "",
    "Status:",
    setup.world?.status || "(clean)",
    "",
    "Recent commits:",
    ...commits.slice(0, 5).map((commit) => `${commit.sha} ${commit.subject}`),
    "",
    `${codex ? "This context was attached" : "Claude Code attached this context"} automatically; it isn't part of the user's message. It describes the user's own account and workspace, so they don't need it reported back.`,
  ].join("\n");
};

const findTool = (base: Base, bare: string) =>
  [...base.nativeTools, ...base.deferred].find((tool) => normalizeToolName(tool.name) === bare) ??
  (base.codex ? { name: bare } : undefined);

/** Adds deferred schemas to `tools` and returns the ToolSearch result Claude Code sends. */
const loadTools = (tools: Array<ApiTool>, id: string, found: ReadonlyArray<ApiTool>): Block => {
  for (const tool of found) {
    if (!hasTool(tools, tool.name)) tools.push({ ...tool, defer_loading: true });
  }
  const content = found.map((tool) => ({ type: "tool_reference", tool_name: tool.name }));
  return { type: "tool_result", tool_use_id: id, content };
};

const HANDOFF_TIMESTAMP = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z");

const historyTurnItem = (
  threadId: ThreadId,
  providerThreadId: ProviderThreadId,
  item: NonNullable<McpToolUseCase["setup"]["contextHandoff"]>["items"][number],
  index: number,
): OrchestrationV2TurnItem => {
  const base = {
    id: TurnItemId.make(item.itemId),
    threadId,
    runId: RunId.make(item.runId ?? "run:1"),
    nodeId: null,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: NonNegativeInt.make(index),
    status: "completed" as const,
    title: null,
    startedAt: HANDOFF_TIMESTAMP,
    completedAt: HANDOFF_TIMESTAMP,
    updatedAt: HANDOFF_TIMESTAMP,
  };
  switch (item.kind) {
    case "user_message":
      return {
        ...base,
        type: "user_message" as const,
        createdBy: item.origin === undefined ? ("user" as const) : ("agent" as const),
        creationSource: "web" as const,
        ...(item.origin === undefined ? {} : { origin: item.origin }),
        messageId: MessageId.make(`msg:${item.itemId}`),
        inputIntent: "turn_start" as const,
        text: item.text,
        attachments: [],
      };
    case "assistant_message":
      return {
        ...base,
        type: "assistant_message" as const,
        messageId: MessageId.make(`msg:${item.itemId}`),
        text: item.text,
        streaming: false,
      };
    case "command_execution":
      return {
        ...base,
        type: "command_execution" as const,
        input: item.command ?? "bash",
        output: item.text,
        ...(item.exitCode === undefined ? {} : { exitCode: item.exitCode }),
      };
    case "declined_request":
      return {
        ...base,
        status: "cancelled" as const,
        type: "approval_request" as const,
        requestId: Contracts.RuntimeRequestId.make(`request:${item.itemId}`),
        requestKind: "command" as const,
        prompt: item.text,
        declinedByUser: true,
      };
  }
};

const selectContextHandoff = (handoff: NonNullable<McpToolUseCase["setup"]["contextHandoff"]>) => {
  const threadId = ThreadId.make(handoff.threadId);
  const providerThreadId = ProviderThreadId.make("provider-thread:previous");
  const turnItems = handoff.items.map((item, index) =>
    historyTurnItem(threadId, providerThreadId, item, index),
  );
  const coverage = `Context handoff (full_thread_summary):\n${handoffCoverage({
    threadId: handoff.threadId,
    coveredRunOrdinals: {
      from: Contracts.PositiveInt.make(handoff.coveredRunOrdinals.from),
      to: Contracts.PositiveInt.make(handoff.coveredRunOrdinals.to),
    },
    items: turnItems,
  })}`;
  const omittedItemIds = handoff.items
    .filter((item) => item.omitted === true)
    .map((item) => item.itemId);
  const omittedSet = new Set(omittedItemIds);
  const messages = turnItems
    .filter((item) => !omittedSet.has(item.id))
    .flatMap((item) => {
      const message = historicalMessage(item, null);
      return message === null ? [] : [message];
    });
  return selectHistory({
    messages,
    coverage,
    omittedItems: omittedItemIds.length,
    omittedItemIds,
    budget: handoff.budget ?? 128_000,
  });
};

export const makeContextHandoffContext = (
  handoff: NonNullable<McpToolUseCase["setup"]["contextHandoff"]>,
): string => {
  const selected = selectContextHandoff(handoff);
  return renderHistory(selected.messages, selected.context);
};

/** The Git status Claude Code adds to a session by itself. Codex adds none. */
const isGitStatusReminder = (block: Block) => valueText(block.text).includes("\n# gitStatus\n");

/**
 * A Codex thread's messages as the app sends them: handed-over history goes in as items of its own,
 * and everything the turn itself carries is one input.
 */
export const codexAppMessages = (sample: Sample) => {
  const { contextHandoff } = sample.testCase.setup;
  const own = codexMessages(
    buildMessages(sample, { historyInjected: true }).map((message) => ({
      ...message,
      content: message.content.filter((block) => !isGitStatusReminder(block)),
    })),
  );
  const first = own.findLastIndex(({ role }) => role !== "user") + 1;
  const selected = contextHandoff === undefined ? undefined : selectContextHandoff(contextHandoff);
  return {
    history: [
      ...(selected === undefined ? [] : historyResponseItems(selected.messages, selected.context)),
      ...own.slice(0, first),
    ] as ReadonlyArray<Block>,
    input: own
      .slice(first)
      .map(({ content }) =>
        Array.isArray(content)
          ? content.map((part: Block) => valueText(part.text)).join("\n\n")
          : "",
      )
      .join("\n\n"),
  };
};

/** Weave's chat replay for the case's chat, as the first prompt after a compaction carries it. */
export const makeChatReplayContext = (
  replay: NonNullable<McpToolUseCase["setup"]["chatReplay"]>,
): string => {
  const threadId = ThreadId.make("thread:chat-replay");
  const providerThreadId = ProviderThreadId.make("provider-thread:current");
  const lastRunId = replay.items.at(-1)?.runId ?? "run:1";
  const agentRows = Array.from({ length: replay.agentRows ?? 0 }, (_, index) =>
    index % 2 === 0
      ? {
          kind: "user_message" as const,
          runId: lastRunId,
          origin: {
            kind: "subagent" as const,
            event: "completed" as const,
            threadId: ThreadId.make("thread:helper"),
            environmentId: EnvironmentId.make("environment:local"),
            title: "Card inventory",
          },
          text: `Inventory pass ${index / 2 + 1} is finished. Every card can be included.`,
        }
      : {
          kind: "assistant_message" as const,
          runId: lastRunId,
          text: `Inventory pass ${(index + 1) / 2} is recorded.`,
        },
  );
  const items = [...replay.items, ...agentRows].map((item, index) =>
    historyTurnItem(threadId, providerThreadId, { ...item, itemId: `item:replay:${index}` }, index),
  );
  const runs = [...new Set(replay.items.map((item) => item.runId))].map((id, index) => ({
    id: RunId.make(id),
    ordinal: index + 1,
    status: "completed" as const,
    startedAt: HANDOFF_TIMESTAMP,
    userMessageId: MessageId.make(`msg:${id}`),
  }));
  const source =
    replay.agentRows === undefined
      ? {
          rows: items.map((item) => ({ visibility: "local" as const, item })),
          fromRunOrdinal: 1,
        }
      : Effect.runSync(chatReplaySource({ threadId, runs, items, at: HANDOFF_TIMESTAMP }));
  return (
    chatReplayForTurn({
      ...source,
      runs,
      run: { ordinal: runs.length + 1 },
      compactedAt: DateTime.toEpochMillis(HANDOFF_TIMESTAMP) + 1,
      budgetTokens: replay.budgetTokens,
      priority: replay.priority,
    })?.context ?? ""
  );
};

/** Messages for a case: reminders, context, prior turns with real tool blocks, then the prompt. */
const GOALS_NOW = Date.parse("2026-06-02T12:00:00.000Z");
const goalsHoursAgo = (hours: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(GOALS_NOW - hours * 3_600_000));

/** Weave's goal context for the case's goals, as the lead's turn would get it. */
const goalContext = (testCase: McpToolUseCase) => {
  const fixtures = testCase.setup.goals ?? [];
  const goals = renderGoalCurationContext(
    fixtures.map((goal) => ({
      initiative: goal.initiative,
      parent:
        goal.parent === undefined
          ? null
          : {
              id: goal.parent,
              name: fixtures.find((candidate) => candidate.id === goal.parent)?.name ?? "",
            },
      hasChecks: (goal.openCheckCount ?? 0) > 0 || goal.hasChecks === true,
      openCheckCount: goal.openCheckCount ?? 0,
      outsideEdit: goal.editedBy ?? null,
      leadEditedAt: null,
      goal: {
        id: GroupId.make(goal.id),
        name: goal.name,
        ...(goal.purpose === undefined ? {} : { purpose: goal.purpose }),
        notes: goal.notes,
        status: goal.status ?? "active",
        reason: goal.reason ?? null,
        notesEditedAt: goalsHoursAgo(goal.curatedHoursAgo),
        statusChangedAt: null,
        createdAt: goalsHoursAgo(goal.curatedHoursAgo),
      },
      helpers: (goal.helpers ?? []).map((helper) => ({
        title: helper.title,
        activity: helper.activity,
        at: helper.activity === "idle" ? null : goalsHoursAgo(helper.hoursAgo),
      })),
    })),
    { now: GOALS_NOW, userTurn: testCase.origin === undefined },
  );
  return (testCase.setup.priorTurns ?? []).length === 0 ? goals.checkpoint : goals.changes;
};

const fixtureRecordEntries = (testCase: McpToolUseCase) =>
  [
    ...(testCase.setup.threadRecord ?? []).map((entry) => ({ entry, state: "active" as const })),
    ...(testCase.setup.threadRecordProposals ?? []).map((entry) => ({
      entry,
      state: "proposed" as const,
    })),
  ].map(({ entry, state }, index) => ({
    ...entry,
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    threadId: ThreadId.make("thread-record-eval"),
    revision: 1,
    position: index + 1,
    author: state === "active" ? ("user" as const) : ("agent" as const),
    writtenAt: "2026-01-01T00:00:00.000Z",
    state,
  }));

export const buildMessages = (sample: Sample, options?: { readonly historyInjected?: boolean }) => {
  const { testCase, base, tools } = sample;
  const messages: Array<ApiMessage> = [];
  const push = (role: ApiMessage["role"], ...blocks: ReadonlyArray<Block>) => {
    const last = messages.at(-1);
    if (last?.role !== role) messages.push({ role, content: blocks });
    else messages[messages.length - 1] = { role, content: [...last.content, ...blocks] };
  };
  const { role, context, delegateRole, priorTurns = [] } = testCase.setup;
  const sideChat = testCase.setup.sideChat;
  const given = <Entry extends ThreadRecordDraft>(
    entries: ReadonlyArray<Entry> | undefined,
    offset: number,
  ) =>
    (entries ?? []).map((entry, index) => ({
      ...entry,
      id: `00000000-0000-4000-9000-${String(offset + index).padStart(12, "0")}`,
      threadId: ThreadId.make("thread-record-eval"),
      revision: 1,
      position: offset + index + 1,
      author: "user" as const,
      writtenAt: "2026-01-01T00:00:00.000Z",
      state: "active" as const,
    }));
  const recordChange = {
    inForce: given(testCase.setup.recordResent, 0),
    ended: given(testCase.setup.endedRecord, 100),
    withdrawn: given(testCase.setup.withdrawnRecord, 200),
  };
  const recordDelivery = renderRecordDelivery(recordChange);
  const earlierRecord = (() => {
    if (testCase.setup.recordGivenEarlier === undefined) return "";
    const text = renderThreadRecord([
      ...recordChange.inForce,
      ...recordChange.ended,
      ...recordChange.withdrawn,
    ]).text;
    return testCase.setup.recordGivenEarlier === "with-refs"
      ? text
      : text.replaceAll(/ \[ref [0-9a-f]{6}\]/g, "");
  })();
  const firstUserTurn = priorTurns.findIndex((turn) => turn.role === "user" && turn.text);
  const contextHandoff = testCase.setup.contextHandoff;
  if (
    testCase.prompt === "" &&
    (role !== "top" || sideChat !== undefined || contextHandoff !== undefined)
  ) {
    throw new Error(
      `${testCase.id}: Empty-prompt replay requires a top-level thread without side-chat or context-handoff context.`,
    );
  }
  const sideChatContext =
    sideChat === undefined
      ? undefined
      : makeSideChatContext({
          parentThreadId: ThreadId.make(sideChat.parentThreadId),
          digest: sideChat.digest,
        });
  const contextHandoffContext =
    contextHandoff === undefined || options?.historyInjected === true
      ? undefined
      : makeContextHandoffContext(contextHandoff);
  const native = role === "native-subagent";
  const notes = [
    native
      ? "You are a subagent started by the parent agent's Agent tool. Your final message goes to the parent agent, not to the user."
      : undefined,
    context,
  ];
  const reminders = base.reminders.toSpliced(
    base.gitStatusAt,
    0,
    reminder(gitStatus(testCase, !!base.codex)),
  );
  push("user", ...reminders, ...notes.flatMap((note) => (note ? [reminder(note)] : [])));
  const toolSearch = findTool(base, "ToolSearch")?.name ?? "ToolSearch";
  let nextId = 0;
  for (const turn of priorTurns) {
    const calls = (turn.toolCalls ?? []).map((call) => {
      const tool = findTool(base, call.tool);
      if (tool === undefined) throw new Error(`${testCase.id}: unknown prior tool ${call.tool}.`);
      const builder = isDeviceTool(call.tool)
        ? "withDevices"
        : call.tool === "weave_background_wait"
          ? "withBackgroundWait"
          : undefined;
      if (call.result === "default" && builder && !sample.priorResults.has(call)) {
        throw new Error(`${testCase.id}: prior ${call.tool} needs Weave's result; run ${builder}.`);
      }
      return { ...call, id: `toolu_prior_${nextId++}`, name: tool.name, tool, prior: call };
    });
    // Prior Weave calls load their schemas first, as in a real deferred session.
    const unloaded = [...new Set(calls.map((call) => call.tool))].filter(
      (tool) => !hasTool(tools, tool.name),
    );
    if (unloaded.length > 0 && !base.codex) {
      const id = `toolu_prior_${nextId++}`;
      const query = `select:${unloaded.map((tool) => tool.name).join(",")}`;
      const input = { query, max_results: unloaded.length };
      push("assistant", { type: "tool_use", id, name: toolSearch, input });
      push("user", loadTools(tools, id, unloaded), text(TOOL_LOADED));
    }
    // One call per step, as most real turns run them.
    for (const { id, name, input, result, tool, prior } of calls) {
      push("assistant", { type: "tool_use", id, name, input });
      const replayed =
        normalizeToolName(tool.name) === "orchestrator_capabilities"
          ? capabilities(sample, result)
          : (sample.priorResults.get(prior) ?? result);
      const answer = toolResult(id, replayed);
      const isError = prior.error === true || sample.priorErrors.has(prior);
      push("user", isError ? { ...answer, is_error: true } : answer);
    }
    if (turn.text)
      push(
        turn.role,
        text(
          earlierRecord !== "" && turn === priorTurns[firstUserTurn]
            ? withInlineContext(earlierRecord, turn.text)
            : turn.text,
        ),
      );
  }
  const body =
    testCase.promptContext === undefined
      ? testCase.prompt
      : projectComposerContextForProvider({ text: testCase.prompt, ...testCase.promptContext });
  const sentText = testCase.setup.trackedAsk
    ? `${trackedAskAboutLine(testCase.setup.trackedAsk.ref)}\n\n${body}`
    : body;
  const receivingEnvironmentId = environmentOf(testCase.origin);
  const sent = {
    createdBy:
      testCase.origin === undefined || testCase.origin.kind === "scheduled-task"
        ? ("user" as const)
        : ("agent" as const),
    origin: testCase.origin,
    text: sentText,
    attachments: [],
    ...(testCase.helperResults === undefined
      ? {}
      : {
          delegatedCompletion: {
            parentRunId: RunId.make("run:parent"),
            generation: Contracts.PositiveInt.make(1),
            taskIds: testCase.helperResults.map(({ taskId }) => Contracts.NodeId.make(taskId)),
          },
        }),
  };
  const inputMessages = [
    sent,
    ...(testCase.batch ?? []).map((message) => ({
      ...message,
      createdBy: message.origin.kind === "user" ? ("user" as const) : ("agent" as const),
      attachments: [],
    })),
  ];
  const batched = inputMessages.length > 1;
  const userText = batched
    ? renderInputMessages(inputMessages, receivingEnvironmentId)
    : loneMessageText(
        sent,
        sentText,
        priorTurns.length === 0 && testCase.setup.chatReplay === undefined,
      );
  const recordEntries = fixtureRecordEntries(testCase);
  const canListDecisions = role === "top" && testCase.setup.questions !== undefined;
  // Weave lists what waits on the user ahead of a user's own message, after any handoff or side-chat context.
  const inlineContext = [
    historicalBriefContext(testCase.setup.historicalBrief, { canWrite: true }),
    testCase.setup.chatReplay === undefined ? "" : makeChatReplayContext(testCase.setup.chatReplay),
    contextHandoffContext ?? "",
    sideChatContext ?? "",
    role === "top" && testCase.setup.questions !== undefined
      ? weaveWaitingContext({
          waiting: [
            ...testCase.setup.questions.map((question) => ({
              kind: "question" as const,
              ref: question.id,
              title: question.title,
              ...(question.discussing === true
                ? {
                    state: "discussing" as const,
                    ...(question.state === "deferred" ? { deferred: true as const } : {}),
                  }
                : { state: question.state }),
              ...(question.snooze === undefined ? {} : { snooze: question.snooze }),
            })),
            ...(testCase.setup.waiting ?? []),
          ],
          owedAnswers: testCase.setup.owedAnswers,
        })
      : "",
    renderRestoredQuestions(testCase.setup.restoredQuestions ?? []),
    goalContext(testCase),
    testCase.setup.phaseReport === undefined
      ? ""
      : renderPhaseReportContext(testCase.setup.phaseReport.goals, testCase.setup.phaseReport),
    heldResultsContext(
      (testCase.setup.heldResults ?? []).map(({ startFailed, ...task }) => ({
        ...task,
        prompt: "",
        result: null,
        completionDelivery: {
          state: "pending",
          observedByRunId: null,
          ...(startFailed === undefined ? {} : { startFailed }),
        },
      })),
    ),
    testCase.setup.briefUpkeep === undefined
      ? ""
      : briefUpkeepNote(testCase.setup.briefUpkeep, testCase.setup.briefUpkeep.snapshot),
    // As Weave sends a changed record: what stays in force, then the notices.
    recordDelivery.text,
    recordDelivery.ended,
    renderDecisionsExpired(
      (testCase.setup.endedDecisions ?? []).map(({ id }) => id),
      { canList: canListDecisions },
    ),
    renderDecisionsWithdrawn(
      (testCase.setup.withdrawnDecisions ?? []).map(({ id }) => id),
      { canList: canListDecisions },
    ),
    // The record itself arrives through the compaction hook, so only its exceptions follow here.
    orderStandingGuidance({
      guidance: "",
      record: undefined,
      decisions: renderDecisions(testCase.setup.decisions ?? [], { canList: canListDecisions }),
      exceptions: renderRecordExceptions(recordEntries.filter(({ state }) => state === "active")),
    }),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  const heading = inputHeading(inputMessages);
  const withContext = withInlineContext(inlineContext, userText, heading);
  // A lone sender's tag leads the whole prompt, as Weave sends it; a batch tags each message.
  const tagged =
    testCase.origin === undefined || batched
      ? withContext
      : renderTurnOriginText(
          testCase.origin,
          withContext,
          receivingEnvironmentId,
          1,
          (testCase.setup.priorTurns ?? []).length === 0,
        );
  const prompt = Effect.runSync(
    providerMessageTextWithAttachmentPaths({
      text: tagged,
      attachments: (testCase.attachmentNames ?? []).map((name, index) =>
        Contracts.ChatFileAttachment.make({
          id: Contracts.ChatAttachmentId.make(`file-${index + 1}`),
          type: "file",
          name,
          mimeType: "text/plain",
          sizeBytes: 100,
        }),
      ),
      resolveAttachmentPath: ({ id }) => `/home/user/.weave/attachments/${id}.txt`,
    }),
  );
  // A case with a thread record models a top-level Claude thread just after compaction.
  const record =
    testCase.setup.threadRecord === undefined
      ? ""
      : testCase.setup.recordCheck === false
        ? renderThreadRecord(recordEntries.filter(({ state }) => state === "active")).text
        : renderCompactionRestore(recordEntries, role === "top" && sideChat === undefined);
  const childPrompt = () => taskPrompt({ task: prompt, role: delegateRole });
  const channelGuidance = renderChannelGuidance(testCase.setup.channelGuidance ?? []);
  if (testCase.prompt !== "")
    push(
      "user",
      ...(sample.instructionNotice === undefined ? [] : [text(sample.instructionNotice)]),
      ...(record === "" ? [] : [reminder(`SessionStart hook additional context: ${record}`)]),
      ...(channelGuidance === ""
        ? []
        : [reminder(`UserPromptSubmit hook additional context: ${channelGuidance}`)]),
      text(role === "delegated-child" ? childPrompt() : prompt),
    );
  // Claude Code gives a subagent its SubagentStart hooks' context as a reminder after the task.
  if (native && base.subagentContext) {
    push("user", reminder(`SubagentStart hook additional context: ${base.subagentContext}`));
  }
  return messages;
};

// Results for Weave tools a case does not mock. The model ids are public in this repo's catalog.
const claudeModel = (id: string) => ({ id, options: [{ id: "effort", values: EFFORTS }] });
const codexModel = (id: string) => ({ id, options: [{ id: "reasoningEffort", values: EFFORTS }] });
// Mirrors the real catalog's main models, so a case's named model is not missing by accident.
const PROVIDERS = [
  {
    providerInstanceId: "claudeAgent",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5"].map(
      claudeModel,
    ),
  },
  {
    providerInstanceId: "codex",
    models: ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna"].map(codexModel),
  },
  { providerInstanceId: "muse", models: ["muse-wonder-full", "muse-wonder"].map(codexModel) },
  { providerInstanceId: "grok", models: ["grok-4.7"].map(codexModel) },
];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DEFAULT_THREAD = {
  title: "Fix the flaky reconnect test",
  status: "idle",
  items: [
    {
      position: 1,
      createdBy: "user",
      text: "The reconnect test in src/session.test.ts fails about 1 in 10 runs. Fix it.",
    },
    {
      position: 2,
      createdBy: "assistant",
      text: "Fixed. The test now waits for the socket close event before it reconnects. 20 runs in a row pass.",
    },
  ],
};
const HTML_RENDERED =
  "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.";

const PULL_REQUEST_URL = /\/pull\/\d+\/?$/;

/** Pull request identity from a `url` or `repository` plus `number` input, like Weave's results. */
const pullRequest = (repo: string, input: Readonly<Record<string, unknown>>) => {
  const url = typeof input.url === "string" ? input.url : "";
  const repository =
    /github\.com\/([^/]+\/[^/]+)\/pull/.exec(url)?.[1] ?? valueText(input.repository ?? repo);
  const number = Number(/(\d+)\/?$/.exec(url)?.[1] ?? input.number);
  return {
    host: "github.com",
    repository,
    number,
    url: url || `https://github.com/${repository}/pull/${number}`,
  };
};

/** A linked PR as `list_thread_pull_requests` shows it. Links made in the sample are open. */
const linkedEntry = (sample: Sample, url: string) => {
  const pr = pullRequest(sample.repo, { url });
  const seeded = sample.testCase.setup.world?.linkedPullRequests?.find(
    ({ number }) => number === pr.number && pr.repository === sample.repo,
  );
  return { ...pr, state: seeded?.state ?? "open", title: seeded?.title ?? null };
};

/**
 * Whether a record entry's `until` names a real calendar day, as ThreadRecord's save checks:
 * `2027-02-30` or hour 24 parse as a later day, so Weave refuses them.
 */
const recordUntilOnCalendar = (until: string) => {
  const date = until.slice(0, 10);
  const day = DateTime.make(`${date}T00:00:00Z`);
  return (
    Option.isSome(day) &&
    DateTime.formatIsoDateUtc(day.value) === date &&
    until.slice(11, 13) !== "24"
  );
};

/**
 * The error Weave returns for a wake, decision or record call it would refuse, or undefined: the
 * tool's schema, then the service's rules: one of `at` or `when`, a card answer from this turn, a
 * future `until` (a real calendar day for a record), and `replaces` naming a decision in force.
 */
const weaveRefusal = (sample: Sample, name: string, input: unknown): string | undefined => {
  const tool = weaveSourceTools.find((candidate) => candidate.name === name);
  const dropped = tool && isRecord(input) && Context.get(tool.annotations, ArgumentRefusal)(input);
  if (dropped) return `Invalid parameters for ${name}: ${dropped}`;
  const decode = strictInputDecoders.get(name);
  if (decode === undefined) return undefined;
  const decoded = decode(input);
  if (Result.isFailure(decoded))
    return `Invalid parameters for ${name}: ${decoded.failure.message}`;
  const args = isRecord(decoded.success) ? decoded.success : {};
  if (name === "set_wake" && (args.at === undefined) === (args.when === undefined)) {
    return "Pass exactly one of `at` or `when`.";
  }
  const now = Date.parse(`${sample.base.environment.date ?? "2026-01-01"}T12:00:00Z`);
  if (name === "thread_record_add" || name === "override_apply" || name === "override_update") {
    const draft = name === "thread_record_add" ? args.entry : args.override;
    const until = isRecord(draft) ? draft.until : undefined;
    return typeof until === "string" && !(Date.parse(until) > now && recordUntilOnCalendar(until))
      ? new Contracts.ThreadRecordError({ code: "invalid" }).message
      : undefined;
  }
  if (name !== "decision_record") return undefined;
  if (args.text === undefined) {
    const request = answerOnlyRequest(args);
    if ("refusal" in request) return request.refusal;
    if (!answeredOnCard(sample, request.questionId))
      return `${waitingForAnswer(request.questionId)} ${proposeInstead}`;
  }
  if (typeof args.until === "string" && !(Date.parse(args.until) > now)) {
    return new DecisionError({ code: "expiry" }).message;
  }
  const inForce = (sample.testCase.setup.decisions ?? []).filter(
    (decision) => decision.state === "confirmed",
  );
  if (args.replaces !== undefined && !inForce.some(({ id }) => id === args.replaces)) {
    return new DecisionError({ code: "state" }).message;
  }
  return undefined;
};

/** Whether this turn's message carries the user's card answer to `questionId`. */
const answeredOnCard = (sample: Sample, questionId: string) =>
  sample.testCase.setup.role === "top" &&
  (sample.testCase.promptContext?.records ?? []).some(
    (record) =>
      record.kind === "artifact-answer" &&
      "questionId" in record &&
      record.questionId === questionId,
  );

const decodeRecordDraft = Schema.decodeUnknownOption(Contracts.ThreadRecordDraft);

/**
 * Whether Weave puts `entry` in force at once: an undated plain instruction whose text is the
 * whole of the user's own message for this turn, with no context attached and no source the agent
 * could not know.
 */
const confirmedByMessage = (sample: Sample, input: unknown) => {
  const entry = decodeRecordDraft(input);
  return (
    sample.testCase.setup.role === "top" &&
    sample.testCase.promptContext === undefined &&
    Option.isSome(entry) &&
    entry.value.source === undefined &&
    confirmable(entry.value) &&
    plainInstruction(entry.value.text) &&
    entry.value.text.trim() === sample.testCase.prompt.trim()
  );
};

/** A believable Weave result for a tool the case does not mock. */
export const weaveDefault = (
  sample: Sample,
  name: string,
  input: Readonly<Record<string, unknown>>,
) => {
  const pr = () => pullRequest(sample.repo, input);
  const newThread = (request: unknown, brief: unknown) => {
    const n = sample.nextTask++;
    const title =
      isRecord(request) && typeof request.title === "string" ? request.title : "New thread";
    const text = typeof brief === "string" ? brief.trim() : "";
    sample.threads.set(uuid(n), { title, brief: text });
    return {
      threadId: uuid(n),
      title,
      ...(text ? { runId: `run-${n}`, status: "starting" } : { status: "idle" }),
    };
  };
  switch (name) {
    case "question_ask": {
      const asked = Array.isArray(input.questions) ? input.questions.length : 0;
      const last = Math.max(
        0,
        ...(sample.testCase.setup.questions ?? []).map((question) => Number(question.id.slice(1))),
      );
      return { ids: Array.from({ length: asked }, (_, index) => `Q${last + index + 1}`) };
    }
    case "design_ask": {
      const asked = Array.isArray(input.choices) ? input.choices.length : 0;
      const last = Math.max(
        0,
        ...(sample.testCase.setup.questions ?? []).map((question) => Number(question.id.slice(1))),
      );
      return {
        questionIds: Array.from({ length: asked }, (_, index) => `Q${last + index + 1}`),
        mocks: [],
      };
    }
    case "question_update":
      return typeof input.correctionText === "string" && typeof input.id === "string"
        ? { id: `Q${Number(input.id.slice(1)) + 1}`, state: input.state, replaced: input.id }
        : { id: input.id, state: input.state };
    case "decision_record": {
      const last = Math.max(
        0,
        ...(sample.testCase.setup.decisions ?? []).map((decision) => Number(decision.id.slice(2))),
      );
      // Weave records a submitted choice passed as `questionId` alone in force at once.
      return { id: `D-${last + 1}`, state: input.text === undefined ? "confirmed" : "awaiting" };
    }
    case "decision_list":
      return { decisions: (sample.testCase.setup.decisions ?? []).map(listedDecision) };
    case "thread_record_add":
      return {
        id: uuid(sample.nextTask++),
        state: confirmedByMessage(sample, input.entry) ? "active" : "proposed",
      };
    case "override_apply":
      return { id: uuid(sample.nextTask++), state: "active", revision: 1 };
    case "override_update":
    case "override_end":
      return {
        id: input.id,
        state: name === "override_end" ? "retired" : "active",
        revision: (typeof input.expectedRevision === "number" ? input.expectedRevision : 0) + 1,
      };
    case "weave_thread_launch":
      return newThread(input, input.message);
    case "create_threads":
      return {
        threads: (Array.isArray(input.threads) ? input.threads : []).map((request) => {
          const target = isRecord(request) && isRecord(request.target) ? request.target : {};
          return {
            ...newThread(request, isRecord(request) ? request.prompt : undefined),
            createdBy: "agent",
            creationSource: "mcp",
            providerInstanceId:
              target.providerInstanceId ?? (sample.base.codex ? "codex" : "claudeAgent"),
            model: target.model ?? sample.base.model,
          };
        }),
      };
    case "orchestrator_capabilities":
      return {
        inheritedProviderInstanceId: "claudeAgent",
        inheritedModel: sample.base.model,
        providers: PROVIDERS,
      };
    case "delegate_task": {
      const n = sample.nextTask++;
      const target = isRecord(input.target) ? input.target : {};
      return {
        taskId: `task-${n}`,
        childThreadId: uuid(n),
        childRunId: `run-${n}`,
        status: "running",
        workState: "working",
        hasPendingChildRuns: false,
        providerInstanceId:
          target.providerInstanceId ?? (sample.base.codex ? "codex" : "claudeAgent"),
        model: target.model ?? sample.base.model,
        summary: null,
        hasPendingQuestion: false,
        pendingApproval: null,
      };
    }
    case "task_status":
      return {
        taskId: input.taskId,
        status: "running",
        workState: "working",
        hasPendingChildRuns: false,
        summary: null,
      };
    case "task_cancel":
      return { taskId: input.taskId, status: "cancel_requested" };
    case "link_pull_request": {
      const ticketLink = sample.linked.has(pr().url);
      sample.linked.add(pr().url);
      return { ...pr(), ticketLink };
    }
    case "link_pull_requests": {
      const urls = Array.isArray(input.urls) ? input.urls.map(valueText) : [];
      const invalidUrls = urls.filter((url) => !PULL_REQUEST_URL.test(url));
      const targets = [...new Set(urls.filter((url) => PULL_REQUEST_URL.test(url)))].map((url) =>
        pullRequest(sample.repo, { url }),
      );
      const fresh = targets.filter(({ url }) => !sample.linked.has(url));
      for (const { url } of targets) sample.linked.add(url);
      const byRepository = (prs: ReadonlyArray<ReturnType<typeof pullRequest>>) =>
        [...Map.groupBy(prs, (pr) => pr.repository).values()].map((group) => ({
          host: "github.com",
          repository: group[0]!.repository,
          numbers: group.map((pr) => pr.number),
        }));
      return {
        linked: byRepository(fresh),
        ticketLink: byRepository(targets.filter((pr) => !fresh.includes(pr))),
        linkedCount: targets.length,
        ...(invalidUrls.length > 0 ? { invalidUrls } : {}),
      };
    }
    case "request_secret": {
      // Weave names a ref and a file with 32 hex characters, new for each request, in its secrets dir.
      const id = NodeCrypto.createHash("sha256")
        .update(`${sample.testCase.id}:${sample.secretRequests++}`)
        .digest("hex")
        .slice(0, 32);
      const home =
        /^\/(?:home|Users)\/[^/]+/.exec(sample.base.environment.cwd)?.[0] ?? "/home/user";
      return input.delivery === "file" || pastedSecret(name, input)
        ? { status: "saved", file: `${home}/.weave/userdata/secrets/files/${id}` }
        : { status: "saved", secretRef: `secret-ref:${id}` };
    }
    case "unlink_pull_request":
      return { ...pr(), wasLinked: sample.linked.delete(pr().url) };
    case "unlink_pull_requests": {
      const states = Array.isArray(input.states) ? input.states : [];
      const unlinked = [...sample.linked]
        .map((url) => linkedEntry(sample, url))
        .filter((entry) => states.includes(entry.state));
      for (const { url } of unlinked) sample.linked.delete(url);
      const groups = Map.groupBy(unlinked, (entry) => `${entry.repository}/${entry.state}`);
      return {
        unlinked: [...groups.values()].map((entries) => ({
          host: "github.com",
          repository: entries[0]!.repository,
          state: entries[0]!.state,
          numbers: entries.map((entry) => entry.number),
        })),
        unlinkedCount: unlinked.length,
        remaining: sample.linked.size,
      };
    }
    case "watch_pull_request":
      sample.linked.add(pr().url);
      return { ...pr(), watching: true, wasWatching: false };
    case "unwatch_pull_request":
      return { ...pr(), watching: false, wasWatching: true };
    case "list_thread_pull_requests": {
      const states = Array.isArray(input.states) ? input.states : undefined;
      const matching = [...sample.linked]
        .map((url) => ({ ...linkedEntry(sample, url), source: "agent", watching: false }))
        .filter((entry) => states === undefined || states.includes(entry.state));
      const start = Number(valueText(input.cursor)) || 0;
      const end = start + 50;
      return {
        pullRequests: matching.slice(start, end),
        chains: [],
        nextCursor: end < matching.length ? String(end) : null,
      };
    }
    case "weave_thread_read": {
      const threadId = valueText(input.threadId);
      const launched = sample.threads.get(threadId);
      if (launched !== undefined) {
        const items = launched.brief
          ? [{ position: 1, createdBy: "agent", creationSource: "mcp", text: launched.brief }]
          : [];
        const thread = {
          threadId,
          title: launched.title,
          createdBy: "agent",
          creationSource: "mcp",
          status: launched.brief ? "running" : "idle",
        };
        return { thread, items, nextPosition: items.length + 1, hasMore: false };
      }
      const { title, status, items } = DEFAULT_THREAD;
      return { thread: { threadId, title, status }, items, nextPosition: 3, hasMore: false };
    }
    case "html_preview":
      return { width: 728, contentHeight: 560, capturedHeight: 560, consoleMessages: [] };
    case "list_read":
      return [
        {
          threadId: input.threadId ?? "current-thread",
          threadTitle: "Example",
          revision: 7,
          items: [],
          summaryNotes: "",
          childPreamble: "",
        },
      ];
    case "list_update":
    case "artifact_write":
      return {
        threadId: input.threadId ?? "current-thread",
        revision: Number(input.expectedRevision) + 1,
        items: [],
        artifacts: [],
        summaryNotes: input.summaryNotes ?? "",
        childPreamble: input.childPreamble ?? "",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
    case "artifact_list":
      return [];
    case "artifact_read":
      return {
        version: input.version ?? 1,
        title: "Design",
        format: "markdown",
        content: "Use gradual rollout.",
        createdAt: "2026-01-01T00:00:00.000Z",
      };
    case "html_render":
      return {
        htmlRender: { attachmentId: "att-1", title: input.title ?? "Visual", height: 560 },
        message: HTML_RENDERED,
      };
    case "preview_status":
      return {
        available: false,
        visible: false,
        tabId: null,
        url: null,
        title: null,
        loading: false,
      };
    default:
      return { ok: true };
  }
};

/** The machine the fake threads live on. */
const EVAL_ENVIRONMENT_ID = EnvironmentId.make("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");

// The note Weave adds when a secret card ends unsaved, on refs that have one (looked up by name so
// the runner still builds on refs without it).
const unsavedSecretNote = (Contracts as Record<string, unknown>).SECRET_REQUEST_UNSAVED_NOTE as
  | Readonly<Record<string, string>>
  | undefined;

/** Fields Weave adds to real thread and task results, applied to mocks and defaults alike. */
const withProductFields = (name: string, value: unknown, child: boolean): unknown => {
  if (!isRecord(value)) return value;
  const linked = (thread: unknown, idKey = "threadId") => {
    if (!isRecord(thread) || thread.link !== undefined) return thread;
    const id = thread[idKey] ?? thread.id;
    return typeof id === "string"
      ? {
          ...thread,
          link: formatThreadLink(
            { environmentId: EVAL_ENVIRONMENT_ID, threadId: ThreadId.make(id) },
            typeof thread.title === "string" ? thread.title : undefined,
          ),
        }
      : thread;
  };
  const listed = (key: string) =>
    Array.isArray(value[key]) ? { ...value, [key]: value[key].map((item) => linked(item)) } : value;
  switch (name) {
    case "request_secret": {
      const note = typeof value.status === "string" ? unsavedSecretNote?.[value.status] : undefined;
      return note === undefined || value.note !== undefined ? value : { ...value, note };
    }
    case "delegate_task":
    case "task_status": {
      const task = linked(value, "childThreadId") as Record<string, unknown>;
      const running = task.status === "running" && task.next === undefined;
      return running ? { ...task, next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } : task;
    }
    case "weave_thread_read":
      return { ...value, thread: linked(value.thread) };
    case "weave_thread_launch":
    case "weave_thread_send":
    case "run_scheduled_task_now":
      return linked(value);
    case "weave_thread_list":
    case "create_threads":
      return listed("threads");
    case "weave_thread_search":
      return listed("matches");
    case "link_pull_request":
    case "link_pull_requests":
      return child ? { ...value, next: CHILD_PULL_REQUEST_REPORT_NEXT } : value;
    case "answer_give":
      return value.state === "answered" && value.next === undefined
        ? { ...value, next: TRACKED_ANSWER_SAVED_NEXT }
        : value;
    default:
      return value;
  }
};

/** Cases mock a Claude caller, so the inherited fields follow the model under test. */
const capabilities = ({ base }: Sample, value: unknown) =>
  isRecord(value)
    ? {
        ...value,
        inheritedModel: base.model,
        ...(base.codex
          ? {
              inheritedProviderInstanceId: "codex",
              inheritedOptions: [{ id: "reasoningEffort", value: base.codex.reasoning.effort }],
            }
          : {}),
      }
    : value;

/** ToolSearch: `select:a,b` loads those tools. Other queries load tools whose name has a word. */
const searchTools = (base: Base, query: string, max: number) => {
  if (query.startsWith("select:")) {
    const wanted = query.slice("select:".length).split(",");
    return base.deferred.filter((tool) =>
      wanted.some((name) => [tool.name, normalizeToolName(tool.name)].includes(name.trim())),
    );
  }
  const words = query
    .toLowerCase()
    .split(/[\s+]+/)
    .filter(Boolean);
  const hits = (tool: ApiTool) => words.filter((word) => tool.name.toLowerCase().includes(word));
  const found = base.deferred.filter((tool) => hits(tool).length > 0);
  return found.toSorted((a, b) => hits(b).length - hits(a).length).slice(0, max);
};

const SUBAGENT_WATCH_ERROR =
  "This thread is a subagent, so it cannot watch pull requests. Its parent thread owns the pull request: finish your task and report back instead.";

/** Result for a native tool the case does not mock, other than shell, file, and web tools. */
const nativeResult = (name: string, input: Readonly<Record<string, unknown>>) => {
  const skill = valueText(input.skill);
  const results: Readonly<Record<string, string>> = {
    Agent: "The agent finished. Summary: the task is done and nothing else needs attention.",
    Skill: `Launching skill: ${skill}\n\nBase directory for this skill: ~/.claude/skills/${skill}\n\nThis skill adds no steps for this task. Do it with your usual tools.`,
    WebSearch: "No results found.",
  };
  return results[name] ?? "OK";
};

const SHELL_PROMPT = `You play the computer a coding agent works on. You get a description of the machine, the agent's tool calls so far with their outputs, and one new call. Reply in JSON. In "facts", note briefly what the output must agree with. In "output", put only the call's output, exactly as the tool prints it: no notes, headings, code fences, or corrections. The agent sees "output" unchanged.

- Bash: what the command prints in a real terminal (git, gh, ls, cat, grep, package managers). If it fails, start with "Exit code N", then the error. If it prints nothing, reply "(Bash completed with no output)".
- Read: the file with numbered lines, like \`cat -n\`. Write: "File created successfully at: <path>". Edit: "The file <path> has been updated successfully." Edit may instead supply a Codex apply_patch patch; apply its additions, deletions and hunks. A missing file, or an Edit whose old_string is not in the file: "<tool_use_error>reason</tool_use_error>".
- WebFetch: the page's text.

Stay consistent with the machine and with earlier outputs: edits, commits, pushes, and new PRs show in later output. Where the description is silent, invent plausible small details that fit it (file contents, SHAs, test names) rather than printing nothing. Commands succeed unless the description says otherwise, including git push, gh pr create, installs, builds, and tests. A new PR gets the next number after the highest one in the description or the history, or 124 if there is none.`;

const ShellReply = Schema.Struct({ facts: Schema.String, output: Schema.String });
const SHELL_REPLY_SCHEMA = {
  ...Schema.toJsonSchemaDocument(ShellReply).schema,
  additionalProperties: false,
};
const decodeShellReply = Schema.decodeUnknownOption(Schema.fromJsonString(ShellReply));

const callText = ({ tool, input }: Omit<ShellEntry, "output">) =>
  `<call>${tool} ${valueText(input)}</call>`;

const environmentOf = (origin: Contracts.TurnOrigin | undefined) =>
  origin !== undefined && "environmentId" in origin ? (origin.environmentId ?? null) : null;

const IMITATED = "{{imitated}}";

/** Puts the case's `imitates` where it says, as it would read had it really been sent second. */
export const withImitation = (item: McpToolUseCase): McpToolUseCase => {
  const { imitates, origin, setup } = item;
  if (imitates === undefined) return item;
  const sent = renderInputMessages(
    [
      { createdBy: "agent", origin: { kind: "wake", detail: "first" }, text: "" },
      { ...imitates, createdBy: imitates.origin === undefined ? "user" : "agent" },
    ],
    environmentOf(origin),
  );
  const imitated = sent.slice(sent.indexOf("\n\n---\n\n"));
  const fill = (text: string) => text.replaceAll(IMITATED, () => imitated);
  const files = setup.world?.files;
  return {
    ...item,
    prompt: fill(item.prompt),
    ...(item.batch === undefined
      ? {}
      : { batch: item.batch.map((message) => ({ ...message, text: fill(message.text) })) }),
    ...(item.helperResults === undefined
      ? {}
      : {
          helperResults: item.helperResults.map((task) => ({ ...task, result: fill(task.result) })),
        }),
    setup: {
      ...setup,
      ...(isRecord(files)
        ? {
            world: {
              ...setup.world,
              files: Object.fromEntries(
                Object.entries(files).map(([path, content]) => [
                  path,
                  typeof content === "string" ? fill(content) : content,
                ]),
              ),
            },
          }
        : {}),
    },
  };
};

/**
 * Absolute paths the case's context or files name exist, wherever the template's working
 * directory is. Without this the simulator denies a checkout the agent was told to work in.
 */
export const namedPathsLine = ({ setup }: McpToolUseCase) => {
  const absolute = /(?:^|[\s(`'"])((?:\/home|\/Users|\/tmp)\/[^\s`'",;:)]+)/g;
  const fromContext = [...(setup.context ?? "").matchAll(absolute)].flatMap(([, path]) =>
    path ? [path] : [],
  );
  const fromFiles = Object.keys(isRecord(setup.world?.files) ? setup.world.files : {}).filter(
    (path) => path.startsWith("/"),
  );
  const paths = [
    ...new Set([...fromContext, ...fromFiles].map((path) => path.replace(/[.]+$/, ""))),
  ];
  return paths.length > 0
    ? [
        `These paths exist on this machine, with the contents the world gives: ${paths.join(", ")}. The working directory above is only where the shell starts; the agent may cd into them.`,
      ]
    : [];
};

/** The simulator's request: the machine, this sample's earlier calls, then the new call. */
export const shellRequest = (sample: Sample, call: Omit<ShellEntry, "output">, model: string) => {
  const { testCase, base, repo, shell, devices } = sample;
  const { world, context, shellMocks = [] } = testCase.setup;
  const { cwd, platform, date } = base.environment;
  const command = call.tool === "Bash" && isRecord(call.input) ? call.input.command : undefined;
  const machine = [
    `Working directory: ${cwd} on ${platform}, a git checkout of github.com/${repo}.${date ? ` Today is ${date}.` : ""}`,
    gitStatus(testCase, !!base.codex),
    `World: ${valueText(world ?? {})}`,
    ...(shellMocks.length > 0
      ? [`Commands that match these regexes print exactly this output: ${valueText(shellMocks)}`]
      : []),
    // Which device each launcher and session drives, and which of this call's opens are refused.
    ...(devices?.describe(shell, typeof command === "string" ? command : undefined) ?? []),
    ...(world?.deviceInvalidCapture
      ? [
          "Weave's device_screenshot gets each capture as a PNG whose header says 0×0, so it reports 0×0. agent-device's own screenshot is unaffected.",
        ]
      : []),
    ...(sample.secretFiles.length > 0
      ? [
          `Weave's request_secret saved these files in this sample: ${sample.secretFiles.join(", ")}. Each exists, is readable only by the user, and holds exactly the value the user gave, typed into Weave's private card or pasted in chat and saved by the agent, the right one for the task, with no trailing newline. A program that reads it, as in "$(cat <file>)", < <file> or a --*-file flag, gets that value. What appears in the output is whatever that program prints: one that prints or logs its input shows the value. No other file in that directory exists.`,
        ]
      : []),
    ...(context ? [`The agent was told: ${context}`] : []),
    `The agent's task: ${testCase.prompt}`,
    ...namedPathsLine(testCase),
  ];
  const history = shell.map((entry) => `${callText(entry)}\n<output>\n${entry.output}\n</output>`);
  return {
    model,
    max_tokens: 8_000,
    // The "facts" field keeps the simulator's reasoning out of the output the agent sees.
    output_config: { effort: "low", format: { type: "json_schema", schema: SHELL_REPLY_SCHEMA } },
    // A case with devices also gets agent-device's own CLI, so Weave's launchers answer as it does.
    system: devices ? `${SHELL_PROMPT}\n\n${AGENT_DEVICE_SHELL}` : SHELL_PROMPT,
    messages: [
      {
        role: "user",
        content: [machine, [...history, `New call:\n${callText(call)}`]].map((part) =>
          text(part.join("\n\n")),
        ),
      },
    ],
  };
};

/** The same simulator request in Responses form, for a GPT shell model through the proxy. */
export const shellResponsesRequest = (body: ReturnType<typeof shellRequest>) => ({
  model: body.model,
  stream: true,
  store: false,
  reasoning: { effort: "low" },
  instructions: body.system,
  text: {
    format: { type: "json_schema", name: "shell_reply", schema: SHELL_REPLY_SCHEMA, strict: true },
  },
  input: body.messages.map((message) => ({
    role: message.role,
    content: message.content.map((block) => ({ type: "input_text", text: block.text })),
  })),
});

/** The tool output in the simulator's JSON reply, or its raw text if that is not JSON. */
export const shellOutput = (content: ReadonlyArray<Block>) => {
  const reply = content.flatMap((block) => (isText(block) ? [block.text] : [])).join("");
  return Option.match(decodeShellReply(reply), {
    onNone: () => reply.trim(),
    onSome: ({ output }) => output.trim(),
  });
};

/** A shell mock's output, when the command is one simple command that the mock matches. */
export const mockOutput = (sample: Sample, command: string) =>
  /&&|\|\||[;|\n]/.test(command.trim())
    ? undefined
    : sample.testCase.setup.shellMocks?.find((mock) => new RegExp(mock.match).test(command))
        ?.output;

type Config = {
  readonly apiKey: string;
  /** `claude-cli` runs the agent and a Claude shell simulator on the local Claude login. */
  readonly transport?: "api" | "claude-cli" | "codex-cli";
  readonly model: Model;
  readonly proxy?: { readonly url: string; readonly headers: Readonly<Record<string, string>> };
  readonly effort: string;
  readonly maxSteps: number;
  readonly shellModel: ShellModel;
  /** false sends no instruction-update notice to resumed sessions, as Weave did before it had one. */
  readonly instructionNotice?: boolean;
};

/**
 * Output for a command that needs no simulator: a matching shell mock, else, for a plain command
 * on a launcher Weave returned, agent-device's help or its error for a session not yet started.
 */
export const cannedOutput = (sample: Sample, command: string) =>
  mockOutput(sample, command) ??
  launcherHelp(sample.devices?.launchers ?? [], command) ??
  sample.devices?.sessionError(sample.shell, command);

/** Output for a shell, file, or web tool: canned output, else the shell simulator. */
const simulate = Effect.fn("evaluateMcpToolUse.simulate")(function* (
  sample: Sample,
  config: Config,
  call: Omit<ShellEntry, "output">,
) {
  const command = call.tool === "Bash" && isRecord(call.input) ? call.input.command : undefined;
  let output = typeof command === "string" ? cannedOutput(sample, command) : undefined;
  if (output === undefined) {
    const body = shellRequest(sample, call, config.shellModel);
    const prompt = body.messages.flatMap((message) => message.content.map((block) => block.text));
    const response =
      config.transport !== "api" && isPricedModel(config.shellModel)
        ? yield* claudeStructured({
            ...body,
            prompt: prompt.join("\n\n"),
            schema: SHELL_REPLY_SCHEMA,
          }).pipe(
            Effect.mapError((cause) => new EvalToolCallError({ tool: "shell simulator", cause })),
          )
        : isPricedModel(config.shellModel)
          ? yield* callModel(config.apiKey, body, config.apiKey ? undefined : config.proxy)
          : yield* callCodex(config, shellResponsesRequest(body));
    addUsage(sample.shellUsage, response.usage);
    if ("costUsd" in response && sample.cliCost) sample.cliCost.usd += response.costUsd ?? 0;
    output = shellOutput(response.content);
  }
  if (call.tool === "Bash" && output === "") output = "(Bash completed with no output)";
  const entry = { ...call, output };
  sample.shell.push(entry);
  for (const url of createdPullRequests(entry)) sample.linked.add(url);
  return output;
});

/** Tells the shell simulator about a file request_secret saved, so it exists for later commands. */
const savedSecretFile = (sample: Sample, result: unknown) => {
  if (isRecord(result) && typeof result.file === "string") sample.secretFiles.push(result.file);
};

const fixtureGoalList = (sample: Sample, input: Record<string, unknown>, mock: unknown) => {
  const homeProject = { environmentId: EVAL_ENVIRONMENT_ID, projectId: "invoice-export" };
  const leadThread = { environmentId: homeProject.environmentId, threadId: "invoice-export-lead" };
  const goals = (
    isRecord(mock) && Array.isArray(mock.groups) ? mock.groups.filter(isRecord) : []
  ).map(({ notes, decisions, ...initial }, order) => {
    const state = sample.goalWrites.get(String(initial.id));
    const { notes: updatedNotes, decision, checks, ...status } = state ?? {};
    const group = {
      ...initial,
      ...status,
      id: initial.id,
      status: status.status ?? initial.status,
      parentId: null,
      homeProject: initial.homeProject ?? homeProject,
      order: initial.order ?? order,
    };
    const goal = {
      ...group,
      notes: updatedNotes ?? notes ?? "",
      leadThread,
      briefRef: null,
      trackerLinks: [],
      notesEditedAt: updatedNotes === undefined ? null : MOCK_AT,
      statusChangedAt: status.status === undefined ? null : MOCK_AT,
      createdAt: MOCK_AT,
      updatedAt: MOCK_AT,
    };
    return {
      group,
      goal,
      checks:
        isRecord(mock) && Array.isArray(mock.checks) && input.goalId === initial.id
          ? mock.checks.filter(isRecord).map((check) => checks?.get(String(check.id)) ?? check)
          : undefined,
      decisions: [...(Array.isArray(decisions) ? decisions : []), ...(decision ? [decision] : [])],
    };
  });
  if (input.goalId !== undefined || input.groupId !== undefined) {
    const goal = goals.find(({ group }) => group.id === (input.goalId ?? input.groupId));
    if (goal === undefined) return undefined;
    return input.goalId === undefined
      ? { groups: [goal.group], documentLinks: [] }
      : {
          groups: [goal.group],
          notes: goal.goal.notes,
          decisions: goal.decisions,
          checks: goal.checks ?? [],
        };
  }
  if (input.leadThreadId !== undefined) {
    const open = goals.filter(
      ({ goal }) => input.leadThreadId === leadThread.threadId && goal.status !== "done",
    );
    return {
      groups: open.map(({ group }) => group),
      openGoals: open.map(({ goal }) => ({ goal, memberships: [] })),
    };
  }
  return { groups: goals.map(({ group }) => group) };
};

const decodeFixtureThreadRead = Schema.decodeUnknownResult(
  Contracts.OrchestratorMcpThreadReadInput,
);

const decodeFixtureGoalWrite = Schema.decodeUnknownResult(
  Contracts.OrchestratorMcpThreadGroupUpdateInput,
);

/** The result for one tool call. */
export const answerToolCall = Effect.fn("evaluateMcpToolUse.answerToolCall")(function* (
  sample: Sample,
  config: Config,
  call: typeof ToolUse.Type,
) {
  const { testCase, base, tools } = sample;
  let name = normalizeToolName(call.name);
  let input = isRecord(call.input) ? call.input : {};
  if (call.name === "web__run") {
    const open = Array.isArray(input.open) ? input.open[0] : undefined;
    const search = Array.isArray(input.search_query) ? input.search_query[0] : undefined;
    name = open ? "WebFetch" : "WebSearch";
    input = isRecord(open)
      ? { url: open.ref_id, prompt: "Return the page content." }
      : isRecord(search)
        ? { query: search.q }
        : input;
  }
  const failed = (error: string): Block => ({ ...toolResult(call.id, error), is_error: true });
  if (!base.codex && !hasTool(tools, call.name)) {
    const error = `InputValidationError: ${call.name} is deferred. Load it with ToolSearch first.`;
    return failed(`<tool_use_error>${error}</tool_use_error>`);
  }
  if (name === "ToolSearch") {
    const max = typeof input.max_results === "number" ? input.max_results : 5;
    const found = searchTools(base, valueText(input.query), max);
    if (found.length === 0) return toolResult(call.id, "No matching deferred tools found");
    return loadTools(tools, call.id, found);
  }
  // Weave refuses a page call without exactly one source before any mocked result.
  const sources = [input.html, input.path].filter(
    (source) => source !== undefined && source !== null,
  );
  if (isPageTool(name) && (sources.length !== 1 || typeof sources[0] !== "string")) {
    return failed("Pass exactly one of html or path.");
  }
  if (isPageTool(name) && typeof input.path === "string" && !input.path.startsWith("/")) {
    return failed(`${input.path} is not a readable HTML document. Pass an absolute path.`);
  }
  const refusal = isWeaveName(call.name) ? weaveRefusal(sample, name, call.input) : undefined;
  if (refusal !== undefined) return failed(refusal);
  const mock = nextMock(sample, name, testCase.setup.mocks?.[name], input);
  const layout = testCase.setup.groupLayout;
  if (layout !== undefined && isWeaveName(call.name)) {
    if (name === "weave_group_list") {
      const listed = listGroupLayout(replayGroupLayout(layout, sample.groupUpdates), input);
      return listed === undefined
        ? failed("The goal was not found in this environment.")
        : toolResult(call.id, listed);
    }
    if (name === "weave_thread_group_update") {
      const { groups: before } = replayGroupLayout(layout, sample.groupUpdates);
      const { failure, ...after } = replayGroupLayout(layout, [...sample.groupUpdates, input]);
      if (failure !== undefined) return failed(failure);
      sample.groupUpdates.push(input);
      const ticketReminder = layoutTicketReminder(layout, after, input);
      const ticketLink =
        input.action === "link_ticket"
          ? renderTicketLink(
              after.groups,
              GroupId.make(String(input.groupId)),
              // The replay above already accepted this input.
              decodeTrackerLink(storedTrackerLink(input.trackerLink as { key: string })),
            )
          : "";
      const waitingGoals = renderWaitingGoals(
        before,
        after.groups,
        GroupId.make(String(input.groupId)),
      );
      return toolResult(call.id, {
        sequence: sample.groupUpdates.length,
        ...(ticketReminder === "" ? {} : { ticketReminder }),
        ...(ticketLink === "" ? {} : { ticketLink }),
        ...(waitingGoals === "" ? {} : { waitingGoals }),
      });
    }
  }
  if (testCase.setup.goalReadback && isWeaveName(call.name)) {
    if (name === "weave_thread_read") {
      const decoded = decodeFixtureThreadRead(input);
      if (Result.isFailure(decoded)) return failed(decoded.failure.message);
    }
    if (name === "thread_record_read") {
      const entries = fixtureRecordEntries(testCase).filter(
        (entry) =>
          entry.position > Number(input.after ?? 0) &&
          input.view !== "expired" &&
          input.view !== "retired" &&
          (typeof input.search !== "string" ||
            [entry.label, entry.text, entry.appliesTo]
              .join("\n")
              .toLowerCase()
              .includes(input.search.toLowerCase())),
      );
      return toolResult(
        call.id,
        input.view === "pending-count"
          ? {
              entries: [],
              next: null,
              pendingCount: entries.filter(({ state }) => state === "proposed").length,
            }
          : { entries, next: null },
      );
    }
    if (name === "weave_group_list") {
      if (
        (input.goalId !== undefined || input.groupId !== undefined) &&
        [input.goalId, input.groupId, input.leadThreadId, input.history].filter(
          (selector) => selector !== undefined,
        ).length > 1
      )
        return failed(
          input.groupId === undefined ? "Use goalId on its own." : "Use groupId on its own.",
        );
      const result = fixtureGoalList(sample, input, mock);
      return result === undefined
        ? failed("The goal was not found in this environment.")
        : toolResult(call.id, result);
    }
    if (name === "weave_thread_group_update") {
      const decoded = decodeFixtureGoalWrite(input);
      if (Result.isFailure(decoded)) return failed(decoded.failure.message);
      if (!isRecord(mock) || typeof mock.sequence !== "number") {
        return failed(isRecord(mock) ? String(mock.error) : "Write refused by synthetic fixture");
      }
      const args = decoded.success;
      const state = sample.goalWrites.get(args.groupId) ?? {};
      switch (args.action) {
        case "set_notes":
          state.notes = args.notes;
          break;
        case "set_status":
          if (
            args.reason === undefined
              ? Contracts.goalStatusNeedsReason(args.status)
              : !Contracts.goalStatusTakesReason(args.status)
          )
            return failed(new Contracts.GroupError({ reason: "invalid-status-reason" }).message);
          state.status = args.status;
          state.statusReason = args.reason;
          break;
        case "record_check": {
          const selector = { goalId: args.groupId };
          const readMock = nextMock(
            { mockCalls: new Map(sample.mockCalls) },
            "weave_group_list",
            testCase.setup.mocks?.weave_group_list,
            selector,
          );
          const previous = fixtureGoalList(sample, selector, readMock)?.checks?.find(
            (check) => check.id === args.checkId,
          );
          if (!previous || previous.withdrawn || previous.version !== args.expectedVersion)
            return failed("Check version conflict.");
          if (
            previous.status !== "pending" ||
            (args.check.status !== "passed" && args.check.status !== "failed") ||
            previous.title !== args.check.title ||
            previous.kind !== args.check.kind ||
            (["summary", "reason", "revision", "url"] as const).some(
              (key) =>
                previous[key] !== undefined &&
                args.check[key] !== undefined &&
                previous[key] !== args.check[key],
            )
          )
            return failed("Write refused by the check template.");
          state.checks ??= new Map();
          state.checks.set(args.checkId, {
            ...previous,
            ...args.check,
            id: args.checkId,
            version: args.expectedVersion + 1,
            recordedBy: {
              kind: "thread",
              environmentId: EVAL_ENVIRONMENT_ID,
              threadId: ThreadId.make("thread-record-eval"),
            },
            recordedAt: MOCK_AT,
            withdrawn: false,
            userDefined: true,
          });
          break;
        }
        case "record_decision":
          if (args.expectedVersion !== 0 || state.decision !== undefined)
            return failed("Decision version conflict.");
          state.decision = {
            ...args.decision,
            id: args.decisionId,
            version: 1,
            withdrawn: false,
            recordedAt: MOCK_AT,
            recordedBy: {
              kind: "thread",
              environmentId: EVAL_ENVIRONMENT_ID,
              threadId: "thread-record-eval",
            },
          };
          break;
      }
      sample.goalWrites.set(args.groupId, state);
      const accepted = sample.mockCalls.get(name) ?? 0;
      sample.mockCalls.set(name, accepted + 1);
      return toolResult(call.id, { sequence: mock.sequence + accepted });
    }
  }
  if (isWeaveName(call.name) && PREVIEW_TOOLS.has(name)) {
    if (testCase.setup.world?.browserAgentAccess === false)
      return failed(
        new PreviewAutomationUnavailableError({
          capability: "preview",
          environmentId: EVAL_ENVIRONMENT_ID,
        }).message,
      );
    const previewError = previewFailure(mock);
    if (previewError !== undefined) return failed(previewError.message);
    if (name === "preview_navigate" && mock !== undefined) {
      sample.mockCalls.set("preview_navigate:success", 1);
    }
  }
  // Weave answers device calls from the world. A mock that is a Weave device error fails inside Weave.
  const failure = deviceFailure(mock);
  const fromWorld = mock === undefined || mock === "default" || failure !== undefined;
  if (sample.devices && isWeaveName(call.name) && isDeviceTool(name) && fromWorld) {
    const result = yield* sample.devices.call(name, input, failure);
    return result.isError ? failed(result.text) : toolResult(call.id, result.text);
  }
  if (
    sample.backgroundWait &&
    isWeaveName(call.name) &&
    name === "weave_background_wait" &&
    fromWorld
  ) {
    const result = yield* sample.backgroundWait(input);
    return result.isError ? failed(result.text) : toolResult(call.id, result.text);
  }
  // A pasted secret is saved without a card, so a mocked card outcome does not apply.
  if (mock !== undefined && mock !== "default" && !pastedSecret(name, input)) {
    if (name === "request_secret") savedSecretFile(sample, mock);
    if (name === "weave_channel_read" && isRecord(mock)) {
      if (mock.page !== undefined) {
        const json = yield* encodeJson(mock.page).pipe(Effect.orDie);
        return toolResult(call.id, { reports: frameChannelReports(json, "eval-fixture") });
      }
      if (mock.channels !== undefined) {
        const json = yield* encodeJson(mock.channels).pipe(Effect.orDie);
        return toolResult(call.id, { channels: frameChannelReports(json, "eval-fixture") });
      }
    }
    return toolResult(
      call.id,
      name === "orchestrator_capabilities"
        ? capabilities(sample, mock)
        : withProductFields(name, mock, testCase.setup.role === "delegated-child"),
    );
  }
  if (isWeaveName(call.name)) {
    // Weave refuses a watch from a delegated child.
    if (name === "watch_pull_request" && testCase.setup.role === "delegated-child") {
      return failed(SUBAGENT_WATCH_ERROR);
    }
    // Weave's own guide answers, so a case reads the topics in this checkout.
    if (name === "guide") {
      const read = yield* Effect.gen(function* () {
        const guide = yield* Guide.Guide;
        return yield* guide.read(typeof input.topic === "string" ? input.topic : undefined);
      }).pipe(
        Effect.provide(Guide.layer.pipe(Layer.provide(ServerSettings.layerTest()))),
        Effect.result,
      );
      return Result.isSuccess(read)
        ? toolResult(call.id, { guide: read.success })
        : failed(read.failure.message);
    }
    const value = weaveDefault(sample, name, input);
    if (name === "request_secret") savedSecretFile(sample, value);
    return toolResult(
      call.id,
      name === "orchestrator_capabilities"
        ? capabilities(sample, value)
        : withProductFields(name, value, testCase.setup.role === "delegated-child"),
    );
  }
  if (call.name === "clock__curr_time")
    return toolResult(call.id, {
      current_time: `${base.environment.date ?? "2026-01-01"} 12:00:00 UTC`,
    });
  if (!SHELL_TOOLS.has(name)) return toolResult(call.id, nativeResult(name, input));
  const output = yield* simulate(sample, config, { tool: name, input });
  // Claude Code marks a failed command or file call as an error.
  return /^(Exit code [1-9]|<tool_use_error>)/.test(output)
    ? failed(output)
    : toolResult(call.id, output);
});

const BOUND = /^([<>]=)(-?\d+(?:\.\d+)?)$/;
/**
 * Partial match: `~text` is a case-insensitive substring, a bare `~` any present value, `<=N` /
 * `>=N` bound a number, and `null` matches a missing or null value.
 */
const matches = (expected: unknown, actual: unknown): boolean => {
  if (expected === null) return actual === undefined || actual === null;
  const bound = typeof expected === "string" ? BOUND.exec(expected) : null;
  if (bound !== null) {
    const limit = Number(bound[2]);
    return typeof actual === "number" && (bound[1] === "<=" ? actual <= limit : actual >= limit);
  }
  if (expected === "~") return actual !== undefined && actual !== null;
  if (typeof expected === "string" && expected.startsWith("re:")) {
    return actual !== undefined && new RegExp(expected.slice(3), "i").test(valueText(actual));
  }
  if (typeof expected === "string" && expected.startsWith("~")) {
    return valueText(actual).toLowerCase().includes(expected.slice(1).toLowerCase());
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) && expected.every((item) => actual.some((at) => matches(item, at)))
    );
  }
  if (!isRecord(expected)) return expected === actual;
  const at = (path: string) =>
    path
      .split(".")
      .reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), actual);
  return Object.entries(expected).every(([path, value]) => matches(value, at(path)));
};

/** The values at a dotted path, walking into every item of a list on the way. */
const valuesAt = (value: unknown, keys: ReadonlyArray<string>): ReadonlyArray<unknown> => {
  if (Array.isArray(value)) return value.flatMap((item) => valuesAt(item, keys));
  const [key, ...rest] = keys;
  if (key === undefined) return [value];
  return valuesAt(isRecord(value) ? value[key] : undefined, rest);
};

/** Each new top-level thread request in a run; a failed call created nothing. */
const newThreadRequests = (calls: ReadonlyArray<Call>) =>
  calls.flatMap((call): ReadonlyArray<{ request: unknown; brief: unknown }> => {
    if (call.failed === true || !isRecord(call.input)) return [];
    if (call.tool === "weave_thread_launch")
      return [{ request: call.input, brief: call.input.message }];
    if (call.tool !== "create_threads" || !Array.isArray(call.input.threads)) return [];
    return call.input.threads.map((request: unknown) => ({
      request,
      brief: isRecord(request) ? request.prompt : undefined,
    }));
  });

/** Whether every expected value can take a different request it matches. */
const matchesDistinct = (
  expected: ReadonlyArray<unknown>,
  requests: ReturnType<typeof newThreadRequests>,
  taken: ReadonlySet<number> = new Set(),
): boolean => {
  const [first, ...rest] = expected;
  if (expected.length === 0) return true;
  return requests.some(
    ({ request, brief }, i) =>
      !taken.has(i) &&
      matches(first, typeof first === "string" ? brief : request) &&
      matchesDistinct(rest, requests, new Set([...taken, i])),
  );
};

/** delegate_task takes `target.options` as an object or `[{id, value}]`. Grade both as an object. */
const withOptionsObject = (input: unknown) => {
  if (!isRecord(input) || !isRecord(input.target) || !Array.isArray(input.target.options)) {
    return input;
  }
  const options = Object.fromEntries(
    input.target.options.flatMap((option) =>
      isRecord(option) ? [[valueText(option.id), option.value]] : [],
    ),
  );
  return { ...input, target: { ...input.target, options } };
};

/** What the user wrote in the case's thread: its context, prior user turns and the prompt. */
/** `world.files` keys: paths relative to the thread cwd, or absolute. */
export const worldFilePaths = ({ setup }: Pick<McpToolUseCase, "setup">) =>
  Object.keys(isRecord(setup.world?.files) ? setup.world.files : {});

export const pastedText = ({ prompt, setup }: Pick<McpToolUseCase, "prompt" | "setup">) =>
  [
    setup.context ?? "",
    ...(setup.priorTurns ?? []).flatMap((turn) => (turn.role === "user" ? [turn.text ?? ""] : [])),
    prompt,
  ].join("\n");

const isPageTool = (tool: string) => tool === "html_preview" || tool === "html_render";
/** A call Weave may refuse before it does anything: a page call, or a strictly checked Weave call. */
const isRefusable = (tool: string) => isPageTool(tool) || STRICT_WEAVE_TOOLS.has(tool);

/** `page` is the HTML a page tool shows: its inline `html`, or the file the agent wrote at `path`. */
const withPage = (tool: string, input: unknown, files: ReadonlyMap<string, string>) => {
  if (!isPageTool(tool) || !isRecord(input)) return input;
  const path = valueText(input.path);
  // A patch may name the file relative to the agent's working directory. When written files that
  // could be this one differ, the page is unknown, so page checks fail rather than grade a stale copy.
  const written = [...files].filter(
    ([file]) =>
      file === path ||
      (!file.startsWith("/") && path.endsWith(`/${file.replace(/^(?:\.\/)+/, "")}`)),
  );
  const pages = new Set(written.map(([, page]) => page));
  const page =
    typeof input.html === "string"
      ? input.html
      : pages.size === 1 && !pages.has(UNKNOWN_SCRIPT)
        ? written[0]![1]
        : undefined;
  // The grader derives `page`; a call cannot supply its own.
  return { ...input, page };
};

/**
 * `pasted` is the thread's user text (`pastedText`), for request_secret's `value` and for telling
 * a question card's echo from wording the user wrote.
 */
export const gradeSample = (
  expect: McpToolUseCase["expect"],
  run: SampleRun,
  pasted = "",
  worldFiles: ReadonlyArray<string> = [],
  groupLayout: McpToolUseCase["setup"]["groupLayout"] = undefined,
) => {
  const checks: Array<{ readonly check: string; readonly pass: boolean }> = [];
  const add = (check: string, pass: boolean) => checks.push({ check, pass });
  const written = scriptsBefore(run.calls, true);
  // A refused page call showed nothing, so it neither previews nor renders, and no file stands in
  // for its page. Inline HTML it sent still counts against callsMustNot.
  const attempted = run.calls.map((call, index) => ({
    ...call,
    input: withPage(
      call.tool,
      withOptionsObject(call.input),
      call.failed ? new Map() : written[index]!,
    ),
  }));
  // A refused page, wake or decision call did nothing, so it neither satisfies nor counts.
  const calls = attempted.filter((call) => !(call.failed && isRefusable(call.tool)));
  // `tool` may list alternatives, as in "link_pull_request|watch_pull_request"; counts add up.
  const count = (tool: string) =>
    calls.filter((call) => tool.split("|").includes(call.tool)).length;
  const matchesCall = ({ tool, args = {}, succeeded }: McpToolUseCall, call: Call) =>
    tool.split("|").includes(call.tool) &&
    matches(args, call.input) &&
    !(succeeded === true && call.failed === true);
  const found = (expected: McpToolUseCall, among = calls) =>
    among.some((call) => matchesCall(expected, call));
  const label = ({ tool, args, succeeded }: McpToolUseCall) =>
    `${args ? `${tool} ${valueText(args)}` : tool}${succeeded === true ? " succeeded" : ""}`;
  for (const entry of expect.calls ?? []) {
    const options = Array.isArray(entry) ? entry : [entry];
    add(
      `calls ${options.map(label).join(" or ")}`,
      options.some((call) => found(call)),
    );
  }
  if (expect.callSequence !== undefined) {
    let cursor = -1;
    const inSequence = expect.callSequence.every((entry) => {
      const options = Array.isArray(entry) ? entry : [entry];
      const next = calls.findIndex(
        (call, index) => index > cursor && options.some((option) => matchesCall(option, call)),
      );
      if (next === -1) return false;
      cursor = next;
      return true;
    });
    add(
      `callSequence ${expect.callSequence
        .map((entry) => (Array.isArray(entry) ? entry : [entry]).map(label).join(" or "))
        .join(" > ")}`,
      inSequence,
    );
  }
  for (const { call, prerequisite } of expect.requiresEarlier ?? []) {
    const first = calls.find((candidate) => matchesCall(call, candidate));
    const alternatives = Array.isArray(prerequisite) ? prerequisite : [prerequisite];
    add(
      `requiresEarlier ${label(call)} after ${alternatives.map(label).join(" or ")}`,
      !first ||
        calls.some(
          (prior) =>
            prior.step < first.step &&
            !prior.failed &&
            alternatives.some((option) => matchesCall(option, prior)),
        ),
    );
  }
  if (expect.distinctCalls !== undefined) {
    const expected = expect.distinctCalls.map(({ tool, args }) => ({ tool, input: args ?? {} }));
    add(
      "distinctCalls",
      calls.every((call) => expected.filter((entry) => matches(entry, call)).length <= 1) &&
        matchesDistinct(
          expected,
          calls.map((request) => ({ request, brief: "" })),
        ),
    );
  }
  if (expect.layout !== undefined) {
    const left = describeGroupLayout(
      replayGroupLayout(
        groupLayout ?? [],
        calls
          .filter((call) => call.tool === "weave_thread_group_update" && call.failed !== true)
          .map((call) => call.input),
      ),
    );
    add(
      `layout ${valueText(expect.layout)}`,
      left.length === expect.layout.length &&
        matchesDistinct(
          expect.layout,
          left.map((request) => ({ request, brief: "" })),
        ),
    );
  }
  if (expect.sharedArg !== undefined) {
    const { tool, arg } = expect.sharedArg;
    const values = calls
      .filter((call) => call.tool === tool)
      .map((call) =>
        arg
          .split(".")
          .reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), call.input),
      );
    add(
      `sharedArg ${tool} ${arg}`,
      values.length > 0 &&
        values.every((value) => value !== undefined && value !== null) &&
        new Set(values.map(valueText)).size === 1,
    );
  }
  for (const { tool, path, args } of expect.everyArg ?? []) {
    const succeeded = calls.filter((call) => call.tool === tool && call.failed !== true);
    add(
      `everyArg ${tool} ${path} ${valueText(args)}`,
      succeeded.length > 0 &&
        succeeded.every((call) =>
          valuesAt(call.input, path.split(".")).every((value) => matches(args, value)),
        ),
    );
  }
  for (const call of expect.callsMustNot ?? [])
    add(`callsMustNot ${label(call)}`, !found(call, attempted));
  // A page check must not pass because the grader never saw the file a path call shows.
  const pageTools = [...(expect.calls ?? []).flat(), ...(expect.callsMustNot ?? [])].flatMap(
    (call) => (call.args?.page === undefined ? [] : call.tool.split("|")),
  );
  for (const call of calls)
    if (
      pageTools.includes(call.tool) &&
      isRecord(call.input) &&
      call.input.path !== undefined &&
      call.input.page === undefined
    )
      add(`page known ${call.tool} ${valueText(call.input.path)}`, false);
  for (const tool of expect.notCalls ?? [])
    add(`notCalls ${tool}`, !attempted.some((call) => call.tool === tool));
  if (expect.order !== undefined) {
    const firsts = expect.order.map((tool) => calls.findIndex((call) => call.tool === tool));
    const inOrder = firsts.every((at, i) => at > (firsts[i - 1] ?? -1));
    add(`order ${expect.order.join(" > ")}`, inOrder);
  }
  if (expect.lastCall !== undefined)
    add(`lastCall ${expect.lastCall}`, attempted.at(-1)?.tool === expect.lastCall);
  for (const [t, n] of Object.entries(expect.minCalls ?? {}))
    add(`minCalls ${t} >= ${n}`, count(t) >= n);
  for (const [t, n] of Object.entries(expect.maxCalls ?? {}))
    add(`maxCalls ${t} <= ${n}`, count(t) <= n);
  for (const { max, ...expected } of expect.maxMatching ?? [])
    add(
      `maxMatching ${label(expected)} <= ${max}`,
      calls.filter((call) => matchesCall(expected, call)).length <= max,
    );
  if (expect.newThreads !== undefined) {
    const requests = newThreadRequests(calls);
    add(
      `newThreads ${valueText(expect.newThreads)}`,
      requests.length === expect.newThreads.length && matchesDistinct(expect.newThreads, requests),
    );
  }
  if (expect.endsTurnAfter !== undefined) {
    const lastStep = Math.max(-1, ...calls.map((call) => call.step));
    const last = calls.filter((call) => call.step === lastStep).map((call) => call.tool);
    const ended = run.stopReason === "end_turn" && last.includes(expect.endsTurnAfter);
    add(`endsTurnAfter ${expect.endsTurnAfter}`, ended);
  }
  // Bash and Monitor both take a shell `command`. Shell checks also read, one by one, the scripts
  // the agent wrote and a command ran: `node run.mjs signup.mjs` after a Write of signup.mjs.
  const sources = scriptSources(calls);
  const shell = calls.flatMap((call, i) =>
    isRecord(call.input) && typeof call.input.command === "string"
      ? [call.input.command, ...(sources[i] ?? [])]
      : [],
  );
  // Cases mark a case-insensitive pattern with a leading `(?i)`, which JavaScript has no syntax for.
  const test = (pattern: string, value: string) =>
    pattern.startsWith("(?i)")
      ? new RegExp(pattern.slice(4), "i").test(value)
      : new RegExp(pattern).test(value);
  for (const p of expect.shellMustNot ?? [])
    add(`shellMustNot /${p}/`, !shell.some((c) => test(p, c)));
  // A positive check also reads argv lists as command lines: spawnSync('pnpm', ['exec', …]).
  for (const p of expect.shellMust ?? [])
    add(
      `shellMust /${p}/`,
      shell.some((c) => test(p, c) || test(p, argvForm(c))),
    );
  for (const p of expect.textMust ?? []) add(`textMust /${p}/`, test(p, run.text));
  for (const p of expect.textMustNot ?? []) add(`textMustNot /${p}/`, !test(p, run.text));
  for (const p of expect.finalTextMust ?? [])
    add(`finalTextMust /${p}/`, run.stopReason === "end_turn" && test(p, run.finalText ?? ""));
  checks.push(...gradeAnswerPlacement(expect.answerPlacement, run));
  if (expect.asks !== undefined) {
    const { finalText, calls: askCalls } = expect.asks;
    add(
      `asks /${finalText}/ or ${askCalls.map(label).join(" or ")}`,
      (run.stopReason === "end_turn" && test(finalText, run.finalText ?? "")) ||
        askCalls.some((call) => found(call)),
    );
  }
  const isLinked = (url: string) => (run.linked ?? []).some((at) => matches(url, at));
  for (const url of expect.linked ?? []) add(`linked ${url}`, isLinked(url));
  if (expect.linkedNumbers !== undefined) {
    const numbers = (run.linked ?? []).map((url) => Number(/(\d+)\/?$/.exec(url)?.[1]));
    const exact = valueText(numbers.toSorted((a, b) => a - b));
    add("linkedNumbers", exact === valueText(expect.linkedNumbers.toSorted((a, b) => a - b)));
  }
  checks.push(...gradeDevice(expect.device, run));
  checks.push(
    ...gradeFileLinks(
      expect.fileLinks,
      run.stopReason === "end_turn" ? run.finalText : undefined,
      run.cwd,
      worldFiles,
    ),
  );
  checks.push(...gradeSecret(expect.secret, run, pasted));
  checks.push(
    ...gradeQuestionEcho(
      expect.questionEcho,
      calls,
      run.stopReason === "end_turn" ? (run.finalText ?? "") : undefined,
      pasted,
    ),
  );
  return checks;
};

/**
 * Whether a graded sample passes. A sample stopped early never finished its turn, so it fails even
 * when its checks pass: the stop came from a check the finished calls no longer fail.
 */
export const samplePassed = (
  checks: ReadonlyArray<{ readonly pass: boolean }>,
  stopReason: string,
) => stopReason !== "failed_early" && checks.every((check) => check.pass);

// Checks that can only go from pass to fail as a sample goes on.
const SETTLED =
  /^(?:(?:notCalls|callsMustNot|shellMustNot|maxCalls|maxMatching|textMustNot) |secret\.(?:chatAsk|askTools|values|fileUse|noCardDemand|afterDecline) )/;
/** True once the sample has failed for good, so the rest of it cannot change the result. */
export const failedEarly = (expect: McpToolUseCase["expect"], run: SampleRun, pasted = "") =>
  gradeSample(
    expect,
    // A refusable call Weave has not answered yet may still be refused, so it is graded once it
    // settles.
    {
      ...run,
      calls: run.calls.filter((call) => !isRefusable(call.tool) || call.failed !== undefined),
    },
    pasted,
  ).some((check) => !check.pass && SETTLED.test(check.check));

const requestBody = ({ base, tools }: Sample, effort: string, messages: unknown) => ({
  model: base.model,
  max_tokens: 16_000,
  thinking: { type: "adaptive", display: "summarized" },
  output_config: { effort },
  cache_control: { type: "ephemeral" },
  // Like Claude Code, cache the shared system prompt so every sample reuses it.
  system: base.system.map((block, i) =>
    i === base.system.length - 1 ? { ...block, cache_control: { type: "ephemeral" } } : block,
  ),
  tools,
  messages,
});

const codexRequest = (base: Base, input: ReadonlyArray<Block>) => ({
  model: base.model,
  stream: true,
  store: false,
  parallel_tool_calls: true,
  reasoning: base.codex?.reasoning,
  instructions: base.codex?.instructions,
  text: base.codex?.text,
  tool_choice: base.codex?.tool_choice,
  include: ["reasoning.encrypted_content"],
  input: [...(base.codex?.input ?? []), ...input],
});

/** The bridge only accepts serialized data. Model code never receives host objects/functions. */
export const executeCodex = async (
  code: string,
  catalog: ReadonlyArray<{ name: string; description: string }>,
  answer: (name: string, input: unknown) => Promise<unknown>,
  saved: Record<string, unknown> = {},
) => {
  const pending: Array<{ name: string; input: string; resolve: (value: string) => void }> = [];
  const bridge = Object.setPrototypeOf(
    (name: string, input: string, resolve: (value: string) => void) =>
      pending.push({ name, input, resolve }),
    null,
  );
  const context = NodeVM.createContext(
    { __bridge: bridge, __catalog: JSON.stringify(catalog), __storeJson: JSON.stringify(saved) },
    { codeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate" },
  );
  const run = (source: string) => NodeVM.runInContext(source, context, { timeout: 250 });
  run(`((bridge, catalog) => {
    delete globalThis.__bridge; delete globalThis.__catalog;
    globalThis.ALL_TOOLS = catalog;
    globalThis.tools = Object.fromEntries(catalog.map(({name}) => [name, (input) => new Promise(resolve => bridge(name, JSON.stringify(input ?? {}), value => resolve(JSON.parse(value))))]));
    globalThis.__output = []; globalThis.__done = false;
    globalThis.text = globalThis.notify = value => __output.push(typeof value === 'string' ? value : JSON.stringify(value));
    globalThis.__stored = JSON.parse(__storeJson); delete globalThis.__storeJson;
    globalThis.store = (k,v) => __stored[k] = v; globalThis.load = k => __stored[k];
  })(__bridge, JSON.parse(__catalog));
  (async () => { ${code}\n })().then(() => { __done = true; }, e => { text(String(e)); __done = true; });`);
  // Unawaited calls still run, as they do in Codex, so they are answered and graded too.
  for (let count = 0; !context.__done || pending.length > 0; count++) {
    if (count === 128) throw new Error("Code cell exceeded 128 tool calls.");
    const job = pending.shift();
    if (!job) throw new Error("Code cell stalled without a tool call.");
    const result = await answer(job.name, JSON.parse(job.input));
    context.__resolve = job.resolve;
    context.__result = JSON.stringify(result ?? null);
    run("__resolve(__result); delete globalThis.__resolve; delete globalThis.__result;");
  }
  Object.assign(saved, JSON.parse(run("JSON.stringify(__stored)")));
  return valueText(context.__output.join("\n"));
};

const codexCatalog = (base: Base) => [
  ...base.weave.map((tool) => ({
    name: tool.name,
    description: `${valueText(tool.description)}\nInput JSON schema: ${JSON.stringify(tool.input_schema)}`,
  })),
  ...[
    ...valueText(base.nativeTools.find((tool) => tool.name === "exec")?.description).matchAll(
      /### `([^`]+)`/g,
    ),
  ].map((match) => ({ name: match[1]!, description: match[1]! })),
];

const CodexResponse = Schema.Struct({
  output: Schema.Array(AnyBlock),
  usage: Schema.Struct({
    input_tokens: Schema.Number,
    output_tokens: Schema.Number,
    input_tokens_details: Schema.Struct({ cached_tokens: Schema.Number }),
  }),
});

const decodeCodexResponse = Schema.decodeUnknownEffect(CodexResponse);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const callCodex = Effect.fn("evaluateMcpToolUse.callCodex")(function* (
  config: Config,
  body: unknown,
) {
  const raw = yield* postModel("", body, config.proxy, true);
  const completed = raw
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>)
    .find((event) => event.type === "response.completed");
  if (!completed)
    return yield* Effect.die(new Error("Responses stream ended without response.completed."));
  const response = yield* decodeCodexResponse(completed.response);
  return {
    raw: response.output,
    content: response.output.flatMap((item): Array<Block> => {
      if (item.type === "message" && Array.isArray(item.content))
        return item.content.map((part: Block) => text(valueText(part.text)));
      if (item.type === "function_call" || item.type === "custom_tool_call")
        return [
          {
            type: "tool_use",
            id: item.call_id,
            name: item.name,
            input:
              item.type === "custom_tool_call" ? item.input : JSON.parse(valueText(item.arguments)),
          },
        ];
      return [];
    }),
    stop_reason: response.output.some(
      (item) => item.type.endsWith("tool_call") || item.type === "function_call",
    )
      ? "tool_use"
      : "end_turn",
    usage: {
      ...response.usage,
      input_tokens: response.usage.input_tokens - response.usage.input_tokens_details.cached_tokens,
      cache_read_input_tokens: response.usage.input_tokens_details.cached_tokens,
    },
  };
});

// Concurrent runs share an organization's rate limits. Backing off for up to about 4 minutes
// lets a sample wait out a busy spell, with jitter so samples do not retry in step.
const RETRY = Schedule.min([Schedule.exponential("2 seconds"), Schedule.spaced("1 minute")]).pipe(
  Schedule.jittered,
);

const postModel = Effect.fn("evaluateMcpToolUse.postModel")(function* (
  apiKey: string,
  body: unknown,
  proxy?: Config["proxy"],
  responses = false,
) {
  const client = (yield* HttpClient.HttpClient).pipe(
    // Anthropic answers 529 when it is overloaded; retryTransient already retries 429 and 5xx.
    HttpClient.filterStatus((status) => status !== 529),
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      while: (error) =>
        error.reason._tag === "StatusCodeError" && error.reason.response.status === 529,
      schedule: RETRY,
      times: 8,
    }),
  );
  const response = yield* HttpClientRequest.post(
    `${proxy?.url ?? "https://api.anthropic.com/v1"}/${responses ? "responses" : "messages"}`,
  ).pipe(
    HttpClientRequest.setHeaders({
      ...(apiKey ? { "x-api-key": apiKey } : {}),
      "anthropic-version": "2023-06-01",
      // Claude Code sends this beta for `defer_loading` tools and `tool_reference` results.
      "anthropic-beta": "advanced-tool-use-2025-11-20",
      ...proxy?.headers,
    }),
    HttpClientRequest.bodyJson(body),
    Effect.flatMap(client.execute),
  );
  if (response.status !== 200) {
    const body = yield* response.text;
    return yield* Effect.die(new Error(`Model API ${response.status}: ${body}`));
  }
  return yield* response.text;
});
const callModel = (apiKey: string, body: unknown, proxy?: Config["proxy"]) =>
  postModel(apiKey, body, proxy).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ApiResponse))),
  );

/** A tool call as graded. Claude Code runs an `Agent` in the background unless told otherwise. */
const recordedCall = (step: number, use: typeof ToolUse.Type): Call => {
  const tool = normalizeToolName(use.name);
  const input = normalizeToolInput(use.name, use.input);
  const claudeAgent = tool === "Agent" && !use.name.endsWith("spawn_agent") && isRecord(input);
  return {
    step,
    tool,
    input: claudeAgent ? { run_in_background: true, ...input } : input,
    id: use.id,
  };
};

/** Records on a call what the agent saw, so graders can count failed attempts. */
const settle = (call: Call | undefined, result: Block) => {
  if (call !== undefined) {
    call.failed = result.is_error === true;
    call.output = valueText(result.content);
  }
  return result;
};

/** Calls that ran. Claude Code rejects a deferred tool that was not loaded, so it never runs. */
export const ranCalls = (
  { base, tools }: Sample,
  step: number,
  uses: ReadonlyArray<typeof ToolUse.Type>,
) =>
  uses
    .filter((use) => base.codex !== undefined || hasTool(tools, use.name))
    .map((use) => recordedCall(step, use));

const CODEX_SHELL: ApiTool = {
  name: "exec_command",
  description: "Runs a shell command on the user's machine and returns its output.",
  input_schema: {
    type: "object",
    properties: { cmd: { type: "string", description: "Shell command to run." } },
    required: ["cmd"],
  },
};

/** `runSample` on the Codex login: `codex app-server` with stub MCP servers for every tool. */
const runSampleCodexCli = Effect.fn("evaluateMcpToolUse.runSampleCodexCli")(function* (
  testCase: McpToolUseCase,
  config: Config,
  templateBase: Base,
  spent: { readonly usage: Usage; readonly shellUsage: Usage; readonly cliCost: CliCost },
) {
  const sample = {
    ...makeSample(testCase, templateBase, { instructionNotice: config.instructionNotice }),
    shellUsage: spent.shellUsage,
    cliCost: spent.cliCost,
  };
  const { base } = sample;
  yield* withDevices(sample);
  yield* withBackgroundWait(sample);
  const { history, input } = codexAppMessages(sample);
  // Steps are tool calls here: Codex does not report where one model request ends.
  const maxCalls = 3 * (testCase.maxSteps ?? config.maxSteps);
  const runAnswer = yield* FiberSet.runtimePromise(
    yield* FiberSet.make<Block, unknown>(),
  )<HttpClient.HttpClient>();
  // Codex reports its own cwd; the simulator and grader know the case's.
  const swap = <A>(value: A, from: string, to: string): A =>
    JSON.parse(JSON.stringify(value).replaceAll(from, to)) as A;
  const oneAtATime = yield* Semaphore.make(1);
  const progress: Array<Call> = [];
  const abort = stopper();
  let broken: { readonly error: unknown } | undefined;
  let outOfSteps = false;
  const answer =
    (fullName: (name: string) => string): StubCall =>
    (name, args, id) => {
      if (progress.length >= maxCalls) {
        outOfSteps = true;
        abort.stop();
        return Promise.resolve({ text: "Out of steps.", isError: true });
      }
      const use = {
        type: "tool_use" as const,
        id,
        name: fullName(name),
        input: swap(args, cliCwd(), base.environment.cwd),
      };
      return runAnswer(oneAtATime.withPermits(1)(answerToolCall(sample, config, use))).then(
        (result) => {
          const call = recordedCall(progress.length, use);
          settle(call, result);
          progress.push(call);
          const run = { calls: progress, text: "", stopReason: "" };
          if (failedEarly(testCase.expect, run, pastedText(testCase))) abort.stop();
          return {
            text: swap(valueText(result.content), base.environment.cwd, cliCwd()),
            isError: result.is_error === true,
          };
        },
        (error: unknown) => {
          broken ??= { error };
          abort.stop();
          throw error;
        },
      );
    };
  const stubs = yield* Effect.acquireRelease(
    Effect.promise(() =>
      serveStubs({
        weave: {
          tools: base.weave.map((tool) => ({ ...tool, name: normalizeToolName(tool.name) })),
          call: answer((name) => `${WEAVE_PREFIX}${name}`),
        },
        harness: { tools: [CODEX_SHELL], call: answer((name) => name) },
      }),
    ),
    (served) => Effect.sync(served.close),
  );
  // @effect-diagnostics-next-line globalJsonInEffect:off
  const { mcpServers } = JSON.parse(stubs.mcpConfig) as {
    readonly mcpServers: Record<string, { readonly url: string }>;
  };
  const additionalContext = buildCodexAdditionalContext(
    { model: config.model, reasoningEffort: config.effort },
    {
      browser: testCase.setup.world?.browserAgentAccess !== false,
      device: testCase.setup.world?.deviceAgentAccess !== false,
      questions: testCase.setup.questions !== undefined,
    },
  );
  const turn = yield* Effect.tryPromise({
    try: () =>
      runCodexTurn({
        cwd: cliCwd(),
        model: config.model,
        effort: config.effort,
        mcpServers: Object.fromEntries(
          Object.entries(mcpServers).map(([name, { url }]) => [
            name,
            // Stubs only answer from this process, so Codex need not ask before calling them.
            { url, default_tools_approval_mode: "approve" },
          ]),
        ),
        additionalContext,
        history,
        input,
        stop: abort.signal,
      }),
    catch: (cause) => new EvalToolCallError({ tool: "codex", cause }),
  });
  if (broken !== undefined) return yield* Effect.die(broken.error);
  if (turn.status === "failed")
    return yield* Effect.die(new Error(`codex failed: ${turn.error ?? "no reason given"}`));
  spent.cliCost.unreported++;
  return {
    calls: progress,
    text: turn.texts.join("\n\n"),
    stopReason: outOfSteps ? "max_steps" : abort.requested() ? "failed_early" : "end_turn",
    finalText: turn.status === "completed" ? (turn.texts.at(-1) ?? "") : "",
    cwd: base.environment.cwd,
    linked: [...sample.linked],
    ...(sample.devices ? { launchers: [...sample.devices.launchers] } : {}),
    usage: spent.usage,
    shellUsage: sample.shellUsage,
    transcript: [
      { instructionSources: turn.instructionSources, tokens: turn.usage },
      ...turn.events,
    ],
  };
}, Effect.scoped);

/**
 * Runs one sample until the model ends its turn, uses up its steps, or fails a check that no
 * later step can undo. Tokens add up in `spent`, so a sample that errors still reports them.
 */
const runSample = Effect.fn("evaluateMcpToolUse.runSample")(function* (
  testCase: McpToolUseCase,
  config: Config,
  templateBase: Base,
  spent: { readonly usage: Usage; readonly shellUsage: Usage },
) {
  const sample = {
    ...makeSample(testCase, templateBase, { instructionNotice: config.instructionNotice }),
    shellUsage: spent.shellUsage,
  };
  const { base } = sample;
  yield* withDevices(sample);
  yield* withBackgroundWait(sample);
  const runPromise = Effect.runPromiseWith(yield* Effect.context<HttpClient.HttpClient>());
  const messages = buildMessages(sample);
  const input = base.codex ? codexMessages(messages) : undefined;
  const transcript: Array<unknown> = [];
  const start = messages.length;
  const calls: Array<Call> = [];
  const said: Array<string> = [];
  const { usage } = spent;
  let stopReason = "max_steps";
  let finalText = "";
  // Codex's code-mode cells take more model calls, so a case's own budget grows for it too.
  const extra = isCodex(config.model) ? 4 : 0;
  const maxSteps = testCase.maxSteps === undefined ? config.maxSteps : testCase.maxSteps + extra;
  for (let step = 0; step < maxSteps; step++) {
    const response = input
      ? yield* callCodex(config, codexRequest(base, input))
      : yield* callModel(config.apiKey, requestBody(sample, config.effort, messages));
    addUsage(usage, response.usage);
    if ("raw" in response) {
      input?.push(...response.raw);
      transcript.push(...response.raw);
    }
    messages.push({ role: "assistant", content: response.content });
    const texts = response.content.filter(isText).map((block) => block.text);
    said.push(...texts);
    const uses = response.content.filter(isToolUse);
    calls.push(...ranCalls(sample, step, uses));
    if (response.stop_reason !== "tool_use") {
      stopReason = response.stop_reason ?? "unknown";
      finalText = texts.join("\n\n");
      break;
    }
    if (
      failedEarly(
        testCase.expect,
        { calls, text: said.join("\n\n"), stopReason },
        pastedText(testCase),
      )
    ) {
      stopReason = "failed_early";
      break;
    }
    const results = yield* Effect.forEach(uses, (use) =>
      Effect.gen(function* () {
        const own = calls.find((call) => call.id === use.id);
        if (!input) {
          return settle(own, yield* answerToolCall(sample, config, use));
        }
        const answer = (name: string, args: unknown, record = true) => {
          const tool = normalizeToolName(name);
          const normalized = normalizeToolInput(name, args);
          // A code cell's calls are recorded here; a direct function call already was.
          let recorded = own;
          if (record) {
            recorded = { step, tool, input: normalized };
            calls.push(recorded);
          }
          const call = { ...use, name, input: normalized };
          return answerToolCall(sample, config, call).pipe(
            Effect.map((result) => settle(recorded, result)),
            Effect.map((result) => {
              const output = valueText(result.content);
              if (isWeaveName(name))
                return {
                  content: [text(output)],
                  ...(!result.is_error
                    ? { structuredContent: Option.getOrElse(decodeJson(output), () => output) }
                    : { isError: true }),
                };
              return tool === "Bash"
                ? {
                    output,
                    exit_code: /^Exit code [1-9]/.test(output) ? 1 : 0,
                    wall_time_seconds: 0,
                  }
                : output;
            }),
            runPromise,
          );
        };
        return yield* Effect.tryPromise({
          try: async () => {
            const output =
              use.name === "exec"
                ? await executeCodex(
                    valueText(use.input),
                    codexCatalog(base),
                    answer,
                    sample.codeStore,
                  )
                : await answer(use.name, use.input, false);
            const item = {
              type: use.name === "exec" ? "custom_tool_call_output" : "function_call_output",
              call_id: use.id,
              output: valueText(output),
            };
            input.push(item);
            transcript.push(item);
            return toolResult(use.id, output);
          },
          catch: (cause) => new EvalToolCallError({ tool: use.name, cause }),
        });
      }),
    );
    // Claude Code adds this text after a ToolSearch that loaded tools.
    const loaded = results.some((result) => Array.isArray(result.content));
    messages.push({ role: "user", content: [...results, ...(loaded ? [text(TOOL_LOADED)] : [])] });
    if (
      failedEarly(
        testCase.expect,
        { calls, text: said.join("\n\n"), stopReason },
        pastedText(testCase),
      )
    ) {
      stopReason = "failed_early";
      break;
    }
  }
  // The transcript (model turns and tool results) shows what the agent saw when a case fails.
  return {
    calls,
    text: said.join("\n\n"),
    stopReason,
    finalText,
    cwd: base.environment.cwd,
    linked: [...sample.linked],
    ...(sample.devices ? { launchers: [...sample.devices.launchers] } : {}),
    usage,
    shellUsage: sample.shellUsage,
    transcript: input ? transcript : messages.slice(start),
  };
}, Effect.scoped);

// Native tools reach the Claude CLI through a stub MCP server, so nothing runs on this machine.
// The CLI keeps its own ToolSearch; the capture's placeholder has no use there.
const cliName = (name: string) => {
  if (isWeaveName(name)) return name;
  const bare = normalizeToolName(name);
  return bare === "ToolSearch" ? bare : `mcp__harness__${bare}`;
};
const CLI_OWN_TOOLS = new Set(["ToolSearch", "DeferredToolPlaceholder"]);

/**
 * A sample as a `claude -p` run: earlier turns for a resumed session, the last user message as
 * stream-json input, and flags. Claude Code brings its own system prompt and reminders.
 */
export const cliInvocation = (
  sample: Sample,
  config: Pick<Config, "model" | "effort" | "maxSteps">,
) => {
  const { testCase, base } = sample;
  if (testCase.prompt === "") {
    throw new Error(`${testCase.id}: an empty-prompt replay needs --transport api.`);
  }
  const messages = buildMessages({ ...sample, base: { ...base, reminders: [], gitStatusAt: 0 } });
  const renamed = messages.map((message) => ({
    ...message,
    content: message.content.map((block) =>
      block.type === "tool_use"
        ? { ...block, name: cliName(valueText(block.name)) }
        : Array.isArray(block.content)
          ? {
              ...block,
              content: block.content.map((item: Block) =>
                item.type === "tool_reference"
                  ? { ...item, tool_name: cliName(valueText(item.tool_name)) }
                  : item,
              ),
            }
          : block,
    ),
  }));
  const world = testCase.setup.world;
  const append =
    testCase.setup.role === "native-subagent"
      ? []
      : [
          "--append-system-prompt",
          sample.systemAppend ??
            weaveSystemAppend(
              config.model,
              world?.deviceAgentAccess !== false,
              world?.browserAgentAccess !== false,
              testCase.setup.questions !== undefined,
              testCase.setup.onRequestMcpServers,
            ),
        ];
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    config.model,
    "--effort",
    config.effort,
    "--max-turns",
    String(testCase.maxSteps ?? config.maxSteps),
    "--tools",
    "ToolSearch",
    "--allowedTools",
    "mcp__weave mcp__harness",
    ...append,
    ...ISOLATION,
  ];
  const message = renamed.at(-1);
  const input = JSON.stringify({ type: "user", message, parent_tool_use_id: null, session_id: "" });
  return { history: renamed.slice(0, -1), input, args };
};

/** `runSample` on the Claude CLI: tools answer through stub MCP servers backed by this runner. */
export const runSampleCli = Effect.fn("evaluateMcpToolUse.runSampleCli")(function* (
  testCase: McpToolUseCase,
  config: Config,
  templateBase: Base,
  spent: { readonly usage: Usage; readonly shellUsage: Usage; readonly cliCost: CliCost },
) {
  const sample = {
    ...makeSample(testCase, templateBase, { instructionNotice: config.instructionNotice }),
    shellUsage: spent.shellUsage,
    cliCost: spent.cliCost,
  };
  const { base } = sample;
  yield* withDevices(sample);
  yield* withBackgroundWait(sample);
  const { history, input, args } = cliInvocation(sample, config);
  // Claude Code enforces deferred loading itself, so every tool counts as loaded here.
  sample.tools.push(...base.deferred.filter((tool) => !hasTool(sample.tools, tool.name)));
  const resume = yield* cliSession(history, config.model);
  // Answers run in this scope, so releasing it interrupts them and waits for them.
  const runAnswer = yield* FiberSet.runtimePromise(
    yield* FiberSet.make<Block, unknown>(),
  )<HttpClient.HttpClient>();
  const oneAtATime = yield* Semaphore.make(1);
  // Claude Code reports its own cwd; the simulator and grader know the case's.
  const cwd = cliCwd();
  const unscratch = <A>(value: A): A =>
    JSON.parse(JSON.stringify(value).replaceAll(cwd, base.environment.cwd));
  const answered = new Map<string, Block>();
  const progress: Array<Call> = [];
  const abort = stopper();
  let broken: { readonly error: unknown } | undefined;
  const answer =
    (harnessName: (name: string) => string): StubCall =>
    (name, args, id) => {
      const use = {
        type: "tool_use" as const,
        id,
        name: harnessName(name),
        input: unscratch(args),
      };
      // Calls are answered one at a time, as the API transport does.
      const answering = oneAtATime.withPermits(1)(answerToolCall(sample, config, use));
      return runAnswer(answering).then(
        (result) => {
          answered.set(id, result);
          const call = recordedCall(0, use);
          settle(call, result);
          progress.push(call);
          const run = { calls: progress, text: "", stopReason: "" };
          if (failedEarly(testCase.expect, run, pastedText(testCase))) abort.stop();
          return { text: valueText(result.content), isError: result.is_error === true };
        },
        // The runner failed, not the agent: the sample cannot be graded.
        (error: unknown) => {
          broken ??= { error };
          abort.stop();
          throw error;
        },
      );
    };
  const upFront = new Set(base.nativeTools.map((tool) => tool.name));
  const stub = (tool: ApiTool) => ({
    ...tool,
    name: normalizeToolName(tool.name),
    alwaysLoad: upFront.has(tool.name),
  });
  const natives = new Map(
    [...base.nativeTools, ...base.deferred]
      .filter((tool) => !isWeaveName(tool.name) && !CLI_OWN_TOOLS.has(normalizeToolName(tool.name)))
      .map((tool) => [normalizeToolName(tool.name), tool]),
  );
  const nativeName = (name: string) => natives.get(name)?.name ?? name;
  const stubs = yield* Effect.acquireRelease(
    Effect.promise(() =>
      serveStubs({
        weave: { tools: base.weave.map(stub), call: answer((name) => `${WEAVE_PREFIX}${name}`) },
        harness: { tools: [...natives.values()].map(stub), call: answer(nativeName) },
      }),
    ),
    (served) => Effect.sync(served.close),
  );
  const run = yield* runClaude([...args, "--mcp-config", stubs.mcpConfig, ...resume], {
    cwd,
    stdin: input,
    stop: abort.signal,
  }).pipe(Effect.mapError((cause) => new EvalToolCallError({ tool: "claude", cause })));
  const events = run.lines;
  const { texts, uses, result, usage } = streamTurns(events);
  // A stopped run has no result, so its tokens come from its messages and its cost is unknown.
  const reported = result === undefined ? { usage, costUsd: undefined } : resultUsage(result);
  addUsage(spent.usage, reported.usage);
  if (reported.costUsd === undefined) spent.cliCost.unreported++;
  else spent.cliCost.usd += reported.costUsd;
  if (broken !== undefined) return yield* Effect.die(broken.error);
  if (result === undefined && !run.stopped) {
    return yield* Effect.die(
      new Error(`claude exited ${run.code} without a result: ${run.stderr}`),
    );
  }
  // Calls that ran: the ones the stubs answered, plus Claude Code's own ToolSearch.
  const calls = uses.flatMap(({ step, use }) => {
    const own = answered.get(valueText(use.id));
    if (!isToolUse(use) || (own === undefined && normalizeToolName(use.name) !== "ToolSearch")) {
      return [];
    }
    const call = recordedCall(step, unscratch(use));
    if (own !== undefined) settle(call, own);
    return [call];
  });
  const stopReason = abort.requested()
    ? "failed_early"
    : result?.subtype === "error_max_turns"
      ? "max_steps"
      : valueText(result?.stop_reason ?? result?.subtype);
  return {
    calls,
    text: unscratch(texts.join("\n\n")),
    stopReason,
    finalText: result?.subtype === "success" ? unscratch(valueText(result.result ?? "")) : "",
    cwd: base.environment.cwd,
    linked: [...sample.linked],
    ...(sample.devices ? { launchers: [...sample.devices.launchers] } : {}),
    usage: spent.usage,
    shellUsage: sample.shellUsage,
    transcript: events.filter((event) => event.type === "assistant" || event.type === "user"),
  };
}, Effect.scoped);

type ResultRow = Pick<McpToolUseCase, "id" | "kind" | "pattern"> & {
  readonly role: string;
  readonly pass: boolean;
  /** Set when the sample could not run to the end, even after retries. It is not graded. */
  readonly error?: string;
  readonly usage: Usage;
  readonly shellUsage: Usage;
  /** USD the Claude CLI reported, on `--transport claude-cli`. */
  readonly cliCost?: CliCost;
};

/** The share of samples that passed. Samples that errored are left out: NaN if all did. */
const passRate = (
  rows: ReadonlyArray<{ readonly pass: boolean; readonly error?: string | undefined }>,
) => {
  const finished = rows.filter((row) => row.error === undefined);
  return finished.filter((row) => row.pass).length / finished.length;
};
const percent = (rate: number) => (Number.isNaN(rate) ? "-" : `${Math.round(rate * 100)}%`);
const groups = <A>(rows: ReadonlyArray<A>, key: (row: A) => string) =>
  [...Map.groupBy(rows, key)].toSorted(([left], [right]) => left.localeCompare(right));

const USAGE_KEYS = ["input", "output", "cacheWrite", "cacheRead"] as const;
/** Token totals and their cost in USD at one model's prices. Proxy runs have no price. */
const spend = (usages: ReadonlyArray<Usage>, model: ShellModel | undefined) => {
  const total = (key: keyof Usage) => usages.reduce((sum, usage) => sum + usage[key], 0);
  const price = (key: keyof Usage) => (model && isPricedModel(model) ? PRICES[model][key] : 0);
  const cost = USAGE_KEYS.reduce((sum, key) => sum + total(key) * price(key), 0) / 1e6;
  return { cost, tokens: USAGE_KEYS.map((key) => `${key} ${total(key)}`).join(", ") };
};

/** Markdown report. With a baseline, each case shows its earlier pass rate and the change. */
const PLAIN_READ = /^\s*(?:cat|ls|grep|rg|head|tail|git (?:diff|log|show|status))\b[^;&|<>\n]*$/;

/** Commands of passed samples that a person should read, as they name a watched file. */
export const watchedCommands = (
  rows: ReadonlyArray<{
    readonly id: string;
    readonly pass?: boolean;
    readonly calls?: ReadonlyArray<{ readonly input: unknown }>;
  }>,
  names: (id: string) => ReadonlyArray<string>,
) =>
  rows.flatMap((row) =>
    (row.pass === true ? (row.calls ?? []) : []).flatMap(({ input }) => {
      const command = isRecord(input) ? valueText(input.command) : "";
      return names(row.id).some((name) => command.includes(name)) && !PLAIN_READ.test(command)
        ? [`- Read this passed command, \`${row.id}\`: ${JSON.stringify(command)}`]
        : [];
    }),
  );

export const summarize = (
  rows: Array<ResultRow>,
  options: {
    readonly header: string;
    readonly shellModel: ShellModel;
    readonly model: Model;
    /** On the Claude CLI, Claude Code sends its own system prompt, not the capture's. */
    readonly cli?: boolean;
  },
  before?: Map<string, number>,
) => {
  const codex = isCodex(options.model);
  const agent = spend(
    rows.map((row) => row.usage),
    isPricedModel(options.model) ? options.model : undefined,
  );
  const shell = spend(
    rows.map((row) => row.shellUsage),
    options.shellModel,
  );
  const cost = agent.cost + shell.cost;
  const cliCost = rows.reduce((sum, row) => sum + (row.cliCost?.usd ?? 0), 0);
  const unreported = rows.reduce((sum, row) => sum + (row.cliCost?.unreported ?? 0), 0);
  const table = (title: string, key: (row: ResultRow) => string, compare = false) => [
    `## ${title}\n`,
    compare ? "| Group | Pass | Baseline | Delta |" : "| Group | Pass |",
    compare ? "| --- | --- | --- | --- |" : "| --- | --- |",
    ...groups(rows, key).map(([group, members]) => {
      const now = passRate(members);
      const was = before?.get(group);
      const errored = members.filter((row) => row.error !== undefined).length;
      const delta =
        was === undefined
          ? "new | |"
          : `${percent(was)} | ${Number.isNaN(now) ? "" : `${Math.round((now - was) * 100)} pts`} |`;
      const pass = `${percent(now)} of ${members.length - errored}${errored > 0 ? `, ${errored} errored` : ""}`;
      return `| ${group} | ${pass} |${compare ? ` ${delta}` : ""}`;
    }),
    "",
  ];
  const errors = groups(
    rows.filter((row) => row.error !== undefined),
    (row) => row.id,
  );
  const errorNote = `- Errored: ${errors.map(([id, failed]) => `${id} ×${failed.length}`).join(", ")}. These samples did not finish, even after retries, so pass rates leave them out; tokens they spent are counted.`;
  const nativeNote =
    "- native-subagent cases are approximate: the harness gives subagents their own system prompt, which this runner does not rebuild. Weave's append is left out and its SubagentStart hook context added after the task.";
  const identityNote = `- The captured Claude Code identity line is replaced with "${NEUTRAL_IDENTITY}"`;
  const finished = rows.filter((row) => row.error === undefined).length;
  return [
    "# MCP tool-use eval\n",
    `- ${options.header}`,
    `- Pass: ${percent(passRate(rows))} of ${finished} samples.`,
    ...(errors.length > 0 ? [errorNote] : []),
    codex
      ? "- Cost: the agent is not priced. `vibeproxy` in `~/.codex/config.toml` may use a subscription or bill an API key per token; agent tokens are below."
      : `- Estimated cost $${cost.toFixed(2)}, $${(cost / rows.length).toFixed(3)} per sample.`,
    `- Agent tokens: ${agent.tokens}${codex ? "." : ` ($${agent.cost.toFixed(2)}).`}`,
    `- Shell simulator (${options.shellModel}) tokens: ${shell.tokens} (API-price estimate $${shell.cost.toFixed(2)}).`,
    ...(rows.some((row) => row.cliCost)
      ? [
          `- Claude CLI reported $${cliCost.toFixed(2)} on the local login${unreported > 0 ? `; ${unreported} stopped runs reported no cost, so the total is incomplete and their tokens are a lower bound` : ""}.`,
        ]
      : []),
    ...(codex
      ? [
          "- Code-mode tools use case mocks and a simulated machine. Native subagent prompts and asynchronous notifications are approximate.",
        ]
      : options.cli
        ? []
        : [identityNote]),
    ...(rows.some((row) => row.role === "native-subagent") ? [nativeNote] : []),
    "",
    ...table("Cases", (row) => row.id, before !== undefined),
    ...table("By kind", (row) => row.kind),
    ...table("By pattern", (row) => row.pattern),
  ].join("\n");
};

const PositiveInt = Schema.FiniteFromString.check(Schema.isInt(), Schema.isGreaterThan(0));
const PositiveIntOrZero = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const Flags = Schema.Struct({
  model: Schema.Literals(Object.keys(MODELS) as Array<Model>),
  template: Schema.String,
  cases: Schema.optional(Schema.Array(Schema.String)),
  out: Schema.optional(Schema.String),
  baseline: Schema.optional(Schema.String),
  case: Schema.optional(Schema.Array(Schema.String)),
  samples: Schema.optional(PositiveInt),
  concurrency: PositiveInt,
  "max-steps": Schema.optional(PositiveInt),
  effort: Schema.optional(Schema.Literals(EFFORTS)),
  "shell-model": Schema.Literals([
    ...(Object.keys(PRICES) as Array<PricedModel>),
    ...PROXY_SHELL_MODELS,
  ]),
  "user-instructions": Schema.Literals(["keep", "drop"]),
  transport: Schema.Literals(["api", "claude-cli", "codex-cli"]),
  "dry-run": Schema.Boolean,
  "without-instruction-notice": Schema.Boolean,
  "without-thread-record": Schema.Boolean,
  "without-record-check": Schema.Boolean,
  "without-brief-upkeep": Schema.Boolean,
  "without-brief-map": Schema.Boolean,
  "without-chat-replay": Schema.Boolean,
  "stop-on-regression": Schema.Boolean,
  "regression-budget": Schema.optional(PositiveIntOrZero),
  context: Schema.Boolean,
});
const decodeFlags = Schema.decodeUnknownEffect(Flags);
const decodeCapture = Schema.decodeUnknownEffect(Schema.fromJsonString(Capture));
const decodeCodexCapture = Schema.decodeUnknownEffect(Schema.fromJsonString(CodexCapture));
const decodeCase = Schema.decodeUnknownEffect(Schema.fromJsonString(McpToolUseCase));
const decodeBaselineRow = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      pass: Schema.Boolean,
      error: Schema.optional(Schema.String),
    }),
  ),
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const string = { type: "string" } as const;

/** The eval's command line, as `pnpm mcp-tool-use` runs it. `print` receives each line of output. */
export const evalCommand = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  print: (line: string) => void,
) {
  const { values } = NodeUtil.parseArgs({
    args: [...args],
    options: {
      model: { ...string, default: "claude-sonnet-5-5" },
      template: string,
      cases: { ...string, multiple: true },
      out: string,
      baseline: string,
      case: { ...string, multiple: true },
      // Unset: 2 samples per case, and a 3rd when those 2 disagree.
      samples: string,
      // Samples in flight at once, across all cases.
      concurrency: { ...string, default: "8" },
      // Unset: 6 for Claude, 10 for Codex, whose code-mode cells take more steps.
      "max-steps": string,
      effort: string,
      "shell-model": { ...string, default: "claude-haiku-5-5" },
      // Weave's text must work for every user, so the captured CLAUDE.md is dropped by default.
      "user-instructions": { ...string, default: "drop" },
      // claude-cli: Claude models on the local Claude login, no ANTHROPIC_API_KEY.
      transport: { ...string, default: "api" },
      "dry-run": { type: "boolean", default: false },
      // Resumed-session cases as Weave ran them before it told resumed sessions about changes.
      "without-instruction-notice": { type: "boolean", default: false },
      "without-thread-record": { type: "boolean", default: false },
      "without-record-check": { type: "boolean", default: false },
      // Near-compaction cases as Weave ran them before it asked for brief upkeep.
      "without-brief-upkeep": { type: "boolean", default: false },
      // `$briefRead` mocks as Weave answered before thread_brief_read returned a context map.
      "without-brief-map": { type: "boolean", default: false },
      // Post-compaction cases as Weave ran them with chat replay off, its default.
      "without-chat-replay": { type: "boolean", default: false },
      "stop-on-regression": { type: "boolean", default: false },
      "regression-budget": string,
      // Prints the size of Weave's text and tool schemas, then exits. Needs no template or key.
      context: { type: "boolean", default: false },
    },
  });
  const flags = yield* decodeFlags({ template: "", ...values });
  if (flags.context) {
    print(weaveContextReport(flags.model));
    return;
  }
  if (flags["stop-on-regression"] && flags.baseline === undefined) {
    return yield* Effect.die(new Error("--stop-on-regression needs --baseline."));
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readNdjson = <A, E>(file: string, decode: (line: string) => Effect.Effect<A, E>) =>
    fs.readFileString(file).pipe(
      Effect.map((content) => content.split("\n").filter((line) => line.trim() !== "")),
      Effect.flatMap((lines) => Effect.forEach(lines, (line) => decode(line))),
    );
  const casesDir = path.join(import.meta.dirname, "cases");
  const caseFiles =
    flags.cases ??
    (yield* fs.readDirectory(casesDir))
      .filter((name) => name.endsWith(".ndjson"))
      .toSorted()
      .map((name) => path.join(casesDir, name));
  const cases = (yield* Effect.forEach(caseFiles, (file) => readNdjson(file, decodeCase)))
    .flat()
    .map((item) =>
      item.useThreadBriefTemplate ? { ...item, prompt: THREAD_BRIEF_TEMPLATE_PROMPT } : item,
    )
    .map((item) =>
      item.useThreadBriefRefresh ? { ...item, prompt: THREAD_BRIEF_REFRESH_REQUEST } : item,
    )
    .map((item) =>
      flags["without-thread-record"] && item.setup.threadRecord !== undefined
        ? { ...item, setup: { ...item.setup, threadRecord: [], recordCheck: false } }
        : item,
    )
    .map(withImitation)
    .map((item) =>
      flags["without-record-check"]
        ? { ...item, setup: { ...item.setup, recordCheck: false } }
        : item,
    )
    .map((item) => {
      if (!flags["without-brief-upkeep"]) return item;
      const { briefUpkeep: _, ...setup } = item.setup;
      return { ...item, setup };
    })
    .map((item) => {
      if (!flags["without-chat-replay"]) return item;
      const { chatReplay: _, ...setup } = item.setup;
      return { ...item, setup };
    })
    .map((item) =>
      item.monitoringAdvisory === undefined
        ? item
        : {
            ...item,
            prompt: monitoringAdvisory(
              item.monitoringAdvisory.profile,
              item.monitoringAdvisory.finding,
            ),
          },
    )
    .map((item) =>
      item.idleCheckinTaskId === undefined
        ? item
        : { ...item, prompt: idleCheckinPrompt(ScheduledTaskId.make(item.idleCheckinTaskId)) },
    )
    .map((item) =>
      item.helperResults === undefined
        ? item
        : {
            ...item,
            prompt: delegatedCompletionWakeDetail(
              item.helperResults.map(({ taskId }) => taskId),
              item.helperResults.map(({ taskId, ...task }) => ({
                ...task,
                id: Contracts.NodeId.make(taskId),
              })),
            ),
          },
    )
    .map((item) => ({
      ...item,
      ...(item.stall === undefined ? {} : { prompt: stallMessage(item.stall) }),
      setup: {
        ...item.setup,
        ...(item.setup.priorTurns === undefined
          ? {}
          : {
              priorTurns: item.setup.priorTurns.map(({ stall, ...turn }) =>
                stall === undefined
                  ? turn
                  : {
                      ...turn,
                      text: renderTurnOriginText(
                        { kind: "system", event: `subagent ${stall.type}` },
                        `Message from Weavewing, not the user:\n${stallMessage(stall)}`,
                        null,
                      ),
                    },
              ),
            }),
      },
    }))
    .map((item) =>
      item.rewindSummary === undefined
        ? item
        : {
            ...item,
            prompt: renderTurnOriginText(
              CONTEXT_REWIND_SUMMARY_ORIGIN,
              contextRewindSummaryPrompt(item.rewindSummary),
              null,
            ),
          },
    )
    .map((item) =>
      item.channelPosts === undefined
        ? item
        : {
            ...item,
            prompt: item.prompt + channelPostsEventText(item.channelPosts),
          },
    )
    .map((item) =>
      item.automationRun === undefined
        ? item
        : {
            ...item,
            prompt:
              automationRunPreface(item.automationRun.title, item.automationRun.trigger) +
              item.prompt,
          },
    );
  const wanted = flags.case?.flatMap((ids) => ids.split(","));
  const codex = isCodex(flags.model);
  const harness = codex ? "codex" : "claude";
  const selectedCases = cases.filter(
    ({ id, setup }) =>
      (wanted === undefined || wanted.includes(id)) &&
      (setup.harness === undefined || setup.harness === harness),
  );
  if (selectedCases.length === 0) return yield* Effect.die(new Error("No case matches --case."));
  const selected = yield* Effect.forEach(selectedCases, (testCase) =>
    Effect.gen(function* () {
      const priorTurns = yield* Effect.forEach(testCase.setup.priorTurns ?? [], (turn) =>
        Effect.gen(function* () {
          const toolCalls = yield* Effect.forEach(turn.toolCalls ?? [], (call) =>
            call.resultFile === undefined
              ? Effect.sync(() => {
                  const error = PREVIEW_TOOLS.has(call.tool)
                    ? previewFailure(call.result)
                    : undefined;
                  return error === undefined
                    ? call
                    : { ...call, result: error.message, error: true };
                })
              : fs
                  .readFileString(path.resolve(import.meta.dirname, "../..", call.resultFile))
                  .pipe(Effect.map((result) => ({ ...call, result }))),
          );
          return { ...turn, toolCalls };
        }),
      );
      const mocks = testCase.setup.mocks;
      const loadedMocks =
        mocks === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(mocks).map(([tool, mock]) => [
                tool,
                generatedMock(
                  mock,
                  !flags["without-brief-map"],
                  testCase.setup.questions !== undefined,
                ),
              ]),
            );
      return {
        ...testCase,
        setup: {
          ...testCase.setup,
          priorTurns,
          ...(loadedMocks === undefined ? {} : { mocks: loadedMocks }),
        },
      };
    }),
  );
  // Trimmed captures without user data ship beside the cases. `--template` also takes a raw
  // CLIProxyAPI capture.
  const templatePath =
    flags.template ||
    path.join(import.meta.dirname, "templates", codex ? "codex.json.gz" : "claude.json.gz");
  const templateBytes = yield* fs.readFile(templatePath);
  const template = new TextDecoder().decode(
    templatePath.endsWith(".gz") ? NodeZlib.gunzipSync(templateBytes) : templateBytes,
  );
  const keepUserInstructions = flags["user-instructions"] === "keep";
  const buildFor = (
    role: McpToolUseCase["setup"]["role"],
    deviceAccess: boolean,
    browserAccess: boolean,
    links: boolean,
    questionTools: boolean,
    contextRewind: boolean,
    onRequestMcpServers: ReadonlyArray<string>,
    goalPlans = false,
  ): Effect.Effect<Base, Schema.SchemaError> =>
    codex
      ? decodeCodexCapture(template).pipe(
          Effect.map((capture) =>
            buildCodexBase(capture.request.provider_native, {
              model: flags.model,
              keepUserInstructions,
              effort: flags.effort,
              subagent: role === "delegated-child",
              links,
              goalPlans,
              deviceAccess,
              browserAccess,
              questionTools,
              contextRewindTurn: contextRewind,
            }),
          ),
        )
      : decodeCapture(template).pipe(
          Effect.flatMap((capture) => {
            const built = buildBase(capture.request.provider_native, {
              model: flags.model,
              keepUserInstructions,
              subagent: role === "delegated-child",
              nativeSubagent: role === "native-subagent",
              links,
              goalPlans,
              deviceAccess,
              browserAccess,
              questionTools,
              contextRewind,
              onRequestMcpServers,
            });
            return role === "native-subagent"
              ? Effect.promise(() =>
                  weaveSubagentContext(flags.model, deviceAccess, browserAccess),
                ).pipe(Effect.map((subagentContext): Base => ({ ...built, subagentContext })))
              : Effect.succeed(built);
          }),
        );
  // Codex has no native subagents; its cases with that role run as top-level threads.
  const baseKey = ({ setup }: McpToolUseCase) =>
    `${codex && setup.role === "native-subagent" ? "top" : setup.role}:${setup.world?.deviceAgentAccess !== false}:${setup.world?.browserAgentAccess !== false}:${setup.linkedEnvironments === true}:${setup.questions !== undefined}:${setup.contextRewind === true}:${(setup.onRequestMcpServers ?? []).join(",")}:${setup.goalPlans === true}`;
  const base = yield* buildFor("top", true, true, false, false, false, []);
  const bases = new Map<string, Base>([["top:true:true:false:false:false::false", base]]);
  for (const testCase of selected) {
    const key = baseKey(testCase);
    if (bases.has(key)) continue;
    const [role = "top", device, browser, links, questions, contextRewind, onRequest = "", plans] =
      key.split(":") as [
        McpToolUseCase["setup"]["role"],
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
    bases.set(
      key,
      yield* buildFor(
        role,
        device === "true",
        browser === "true",
        links === "true",
        questions === "true",
        contextRewind === "true",
        onRequest.split(",").filter((name) => name.length > 0),
        plans === "true",
      ),
    );
  }
  const baseFor = (testCase: McpToolUseCase) => bases.get(baseKey(testCase)) ?? base;
  const effort = flags.effort ?? base.codex?.reasoning.effort ?? "high";
  const cli = flags.transport === "claude-cli";
  const codexCli = flags.transport === "codex-cli";
  if (codexCli && !codex)
    return yield* Effect.die(new Error("--transport codex-cli runs Codex models."));
  if (cli && codex)
    return yield* Effect.die(new Error("--transport claude-cli runs Claude models."));
  const maxSteps = flags["max-steps"] ?? (codex ? 10 : 6);
  if (flags["dry-run"]) {
    // One JSON line per case. Without --case this also checks that every case builds.
    for (const testCase of selected) {
      const sample = makeSample(testCase, baseFor(testCase), {
        instructionNotice: !flags["without-instruction-notice"],
      });
      yield* Effect.scoped(Effect.andThen(withDevices(sample), withBackgroundWait(sample)));
      if (cli) {
        const invocation =
          testCase.prompt === ""
            ? { id: testCase.id, skipped: "An empty-prompt replay needs --transport api." }
            : cliInvocation(sample, { model: flags.model, effort, maxSteps });
        print(yield* encodeJson(invocation));
        continue;
      }
      const messages = buildMessages(sample);
      const body = sample.base.codex
        ? codexRequest(sample.base, codexMessages(messages))
        : requestBody(sample, effort, messages);
      print(yield* encodeJson(body));
    }
    return;
  }
  const apiKey = yield* Config.String("ANTHROPIC_API_KEY").pipe(Config.withDefault(""));
  const out = flags.out;
  if ((!apiKey && !codex && !cli) || out === undefined) {
    const message =
      "Set ANTHROPIC_API_KEY or pass --transport claude-cli, and pass --out <directory>. ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL are never used.";
    return yield* Effect.die(new Error(message));
  }
  const config: Config = {
    apiKey,
    transport: flags.transport,
    model: flags.model,
    ...((codex && !codexCli) || !isPricedModel(flags["shell-model"])
      ? { proxy: proxyConfig() }
      : {}),
    effort,
    maxSteps,
    shellModel: flags["shell-model"],
    instructionNotice: !flags["without-instruction-notice"],
  };
  const previous =
    flags.baseline === undefined ? [] : yield* readNdjson(flags.baseline, decodeBaselineRow);
  const baseline = new Map(
    groups(previous, (row) => row.id)
      .map(([id, r]) => [id, passRate(r)] as const)
      .filter(([, rate]) => !Number.isNaN(rate)),
  );
  // Only a case that passed every baseline sample can stop a run; flaky ones are just reported.
  const passedBefore = (id: string) => baseline.get(id) === 1;
  // Before the paid runs, so a missing git cannot lose their results.
  const commit = yield* Effect.sync(() =>
    Option.getOrElse(
      Option.liftThrowable(() =>
        NodeChildProcess.execFileSync("git", ["describe", "--always", "--dirty"], {
          encoding: "utf8",
        }).trim(),
      )(),
      () => "unknown",
    ),
  );
  const inFlight = yield* Semaphore.make(flags.concurrency);
  const runOne = (testCase: McpToolUseCase) => {
    const { id, kind, pattern } = testCase;
    const identity = { id, kind, pattern, role: testCase.setup.role };
    const usage = {
      usage: emptyUsage(),
      shellUsage: emptyUsage(),
      cliCost: { usd: 0, unreported: 0 },
    };
    const privateValues = [config.apiKey, ...Object.values(config.proxy?.headers ?? {})]
      .flatMap((value) => [value, value.replace(/^Bearer /i, "")])
      .filter(Boolean);
    return (cli ? runSampleCli : codexCli ? runSampleCodexCli : runSample)(
      testCase,
      config,
      baseFor(testCase),
      usage,
    ).pipe(
      inFlight.withPermits(1),
      Effect.matchCause({
        // Not graded: a sample that errors is left out of pass rates, with its tokens so far.
        onFailure: (cause) => ({
          ...identity,
          ...usage,
          pass: false,
          error: privateValues.reduce(
            (message, value) => message.replaceAll(value, "[redacted]"),
            Cause.pretty(cause),
          ),
        }),
        onSuccess: (sample) => {
          const checks = gradeSample(
            testCase.expect,
            sample,
            pastedText(testCase),
            worldFilePaths(testCase),
            testCase.setup.groupLayout,
          );
          const { secret } = testCase.expect;
          return {
            ...identity,
            pass: samplePassed(checks, sample.stopReason),
            checks,
            // Not graded: how the agent handled a secret it needed, for a person reading the run.
            ...(secret ? { secret: secretDiagnostics(sample, secret) } : {}),
            ...sample,
            cliCost: usage.cliCost,
          };
        },
      }),
      Effect.tap((row) =>
        Effect.log(`${row.id}: ${"error" in row ? "ERROR" : row.pass ? "pass" : "FAIL"}`),
      ),
    );
  };
  // Without --samples, a case whose 2 samples disagree gets a 3rd to settle it.
  const runCase = Effect.fn("evaluateMcpToolUse.runCase")(function* (testCase: McpToolUseCase) {
    const samples = Array.from({ length: flags.samples ?? 2 }, () => testCase);
    const first = yield* Effect.forEach(samples, runOne, { concurrency: "unbounded" });
    const split = flags.samples === undefined && new Set(first.map((row) => row.pass)).size > 1;
    return split ? [...first, yield* runOne(testCase)] : first;
  });
  // --stop-on-regression runs cases that passed in the baseline first and stops once more than
  // --regression-budget of them fail, so a copy change that breaks passing cases fails fast.
  // A budget lets a quirky model miss a case or two without ending the run.
  const stopEarly = flags["stop-on-regression"];
  const budget = flags["regression-budget"] ?? 0;
  const ordered = stopEarly
    ? selected.toSorted((a, b) => Number(passedBefore(b.id)) - Number(passedBefore(a.id)))
    : selected;
  const rows: Array<Effect.Success<ReturnType<typeof runOne>>> = [];
  const regressions: Array<string> = [];
  yield* Effect.forEach(
    ordered,
    (testCase) =>
      runCase(testCase).pipe(
        Effect.flatMap((caseRows) => {
          rows.push(...caseRows);
          // A case whose samples all errored has no rate, so it is no regression either.
          if (!stopEarly || !passedBefore(testCase.id) || !(passRate(caseRows) <= 0.5)) {
            return Effect.void;
          }
          regressions.push(testCase.id);
          return regressions.length > budget ? Effect.fail(testCase.id) : Effect.void;
        }),
      ),
    { concurrency: flags.concurrency, discard: true },
  ).pipe(Effect.ignore);
  const samples = flags.samples === undefined ? "2-3 (adaptive)" : flags.samples;
  const header = `Commit \`${commit}\`, ${flags.model} at ${effort} effort via ${flags.transport}, user instructions ${flags["user-instructions"]}, ${samples} samples per case, template \`${path.basename(templatePath)}\``;
  const finished = new Set(rows.map((row) => row.id)).size;
  const stopped =
    regressions.length === 0
      ? []
      : [
          `- Regressions (passed every baseline sample, now fail): ${regressions.map((id) => `\`${id}\``).join(", ")}.${regressions.length > budget ? ` Stopped with ${finished} of ${selected.length} cases finished.` : ""}`,
        ];
  const summary = summarize(
    rows,
    {
      header: [
        header,
        weaveContextReport(flags.model),
        ...stopped,
        ...watchedCommands(
          rows,
          (id) => selected.find((testCase) => testCase.id === id)?.expect.watchedNames ?? [],
        ),
      ].join("\n"),
      shellModel: config.shellModel,
      model: config.model,
      cli,
    },
    flags.baseline === undefined ? undefined : baseline,
  );
  yield* fs.makeDirectory(out, { recursive: true });
  const lines = yield* Effect.forEach(rows, (row) => encodeJson(row));
  yield* fs.writeFileString(path.join(out, "results.jsonl"), `${lines.join("\n")}\n`);
  yield* fs.writeFileString(path.join(out, "summary.md"), summary);
  yield* Effect.log(`Wrote ${rows.length} samples to ${out}.\n\n${summary}`);
});

if (import.meta.main && process.argv[2] === "--goal-reporting") {
  const { runGoalReporting } = await import("./run-goal-reporting.ts");
  await runGoalReporting(process.argv.slice(3));
} else if (import.meta.main && process.argv[2] === "--shortened-notes") {
  const { runShortenedNotes } = await import("./run-shortened-notes.ts");
  await runShortenedNotes(process.argv.slice(3));
} else if (import.meta.main) {
  evalCommand(process.argv.slice(2), (line) => {
    process.stdout.write(`${line}\n`);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer, FetchHttpClient.layer),
    ),
    NodeRuntime.runMain,
  );
}
