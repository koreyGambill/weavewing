import { actingFor, theServer } from "../../../profiles/callerHome.ts";
import { ONLY_USER_ANSWERS } from "../../../orchestration-v2/approvalAnswer.ts";
import * as ContextRecords from "../../../threadInsights/ContextRecords.ts";
import * as MonitoringDialogue from "../../../monitoring/MonitoringDialogue.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as NotificationService from "../../../notifications/NotificationService.ts";
import {
  INDEFINITE_THREAD_SNOOZE_UNTIL,
  type ChannelError,
  ChannelList,
  ChannelIncident,
  type ChannelPost,
  type ChannelPostInput,
  type ChannelPostPage,
  ChannelPostsPage,
  type CommandId,
  type EnvironmentId,
  type RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type RunId,
  OrchestratorMcpFailure,
  type OrchestrationV2LinkOrigin,
} from "@weave/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { modelSelectionCommandType } from "@weave/shared/model";
import { topOfPinnedRunOrderKey } from "@weave/shared/pinOrderKey";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as AutomationLimits from "../../../scheduledTasks/AutomationLimits.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  dispatchFailure,
  loadCaller,
  newCommandId,
  readCaller,
  readThread,
  threadNotFound,
  assertFullAccess,
  type Caller,
  unavailable,
} from "../../threadAccess.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ApprovalHistory from "../../../orchestration-v2/ApprovalHistory.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { queuedRunsInDeliveryOrder } from "../../../orchestration-v2/QueuedRunOrder.ts";
import { ThreadToolkit } from "./tools.ts";
import { htmlRenderFailure } from "../html/handlers.ts";
import { callerIsOutside, isOutsideThread } from "../../../orchestration-v2/StartedOutside.ts";
import { frameChannelReports } from "./channelReportFrame.ts";
import * as ThreadHandoff from "../../../peer/ThreadHandoff.ts";
import type { DispatchedCommand } from "../../../profiles/wordsOf.ts";
import { assertNotLinked, callerLinkOrigin } from "../../linkOrigin.ts";

function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  const characters = Array.from(message.text);
  return {
    queuedRunId: run.id,
    text: characters.slice(0, limit).join(""),
    truncated: characters.length > limit,
  };
}
const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => DispatchedCommand,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

/**
 * Places an agent pin at the top of the Pinned section, as a client pin is placed.
 * Without a key the sidebar sorts the pin below every keyed pin. Ordering is
 * best effort: if the index cannot be read, the pin still lands, keyless.
 */
const topOfPinnedRunKey = Effect.fn("mcp.topOfPinnedRunKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => null));
  if (index === null) return undefined;
  const pinnedKeys = index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey]));
  return topOfPinnedRunOrderKey(pinnedKeys) ?? undefined;
});

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"]);
  const request = context.projection.runtimeRequests.find(
    (request) => request.id === input.requestId && request.kind === "user_input",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { ...context, request, item };
});
/** A field the chosen action needs. `null` counts as given, as in `beforeRunId: null`. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);
/** The linked server's thread a handoff comes from; only a linked server sends one. */
const linkedHandoffSender = Effect.fn("ThreadToolkit.linkedHandoffSender")(function* (
  linkOrigin: OrchestrationV2LinkOrigin | undefined,
) {
  const { client } = yield* McpInvocationContext.McpInvocationContext;
  if (client?.linked !== true || client.senderThread === undefined || linkOrigin === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Only a linked environment can send a thread handoff, and only as the environment it linked as. Link it again if its identity changed.",
    });
  }
  return {
    thread: client.senderThread,
    origin: linkOrigin,
    peerEnvironmentId: client.peerEnvironmentId,
  };
});
/**
 * A linked machine may hand off only to itself, pulling the thread there: to the environment it
 * declared when it linked, which its session records, never to one a request names.
 */
const handoffDestination = Effect.fn("ThreadToolkit.handoffDestination")(function* (
  caller: Caller,
  destination: EnvironmentId | undefined,
) {
  const wanted = yield* required(destination, "destination");
  if (callerLinkOrigin(caller) === undefined) return wanted;
  const own =
    caller.scope.client?.linked === true ? caller.scope.client.peerEnvironmentId : undefined;
  if (own !== undefined && wanted === own) return wanted;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message:
      own === undefined
        ? "A linked caller cannot send conversations to other environments."
        : "A linked machine can only pull a thread to itself: pass its own environment as destination.",
  });
});
const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

/** Refuses a limited automation's agent changing turns in a thread outside the automation. */
const limitedOutside = Effect.fn("ThreadToolkit.limitedOutside")(function* (
  check: (
    limits: AutomationLimits.AutomationLimits["Service"],
    callerThreadId: ThreadId,
  ) => Effect.Effect<void, OrchestratorMcpFailure>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
  if (scope.thread !== undefined && Option.isSome(limits))
    yield* check(limits.value, scope.thread.threadId);
});

/** `writesThread` for actions that start, resume or reorder turns there. */
const movesTurns = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  action: string,
  handle: (params: P) => Effect.Effect<A, E, R>,
) =>
  writesThread((params: P) =>
    limitedOutside((limits, callerThreadId) =>
      limits.refuseOtherThread({
        callerThreadId,
        targetThreadId: params.threadId ?? callerThreadId,
        action,
      }),
    ).pipe(Effect.andThen(handle(params))),
  );

/** Whether a thread's agent is at work now, by its own runs and never by what it says. */
const isWorkingShell = (
  shell: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "deletedAt" | "activeRunId" | "pendingBackgroundTasks"
  >,
) =>
  shell.archivedAt === null &&
  shell.deletedAt === null &&
  (shell.activeRunId !== null || (shell.pendingBackgroundTasks?.length ?? 0) > 0);

const clientPostingIdentity = (client: McpInvocationContext.McpClientCaller) =>
  `mcp:${McpInvocationContext.isLocalCli(client) ? McpInvocationContext.LOCAL_CLI_IDENTITY : (client.postingIdentity ?? `session:${client.sessionId}`)}`;

const encodeChannelList = Schema.encodeEffect(ChannelList);
const encodeChannelPage = Schema.encodeEffect(ChannelPostsPage);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/**
 * Leaves out what the user has read, saved or taken as a to-do, which only the app shows them. The
 * command line cannot do without some of these. It gets them blank, since a program that runs it
 * cannot be told from a person.
 */
const channelsFor = (
  { client }: McpInvocationContext.McpInvocationScope,
  channels: typeof ChannelList.Encoded,
) =>
  channels.map((channel) => ({
    ...Struct.omit(channel, [
      "unreadCount",
      "unreadHasIssues",
      "unreadAnswers",
      "readThroughPostId",
      "seenPosts",
      "unreadPosts",
      "newPostCount",
      "newIssueCount",
      "marksRevision",
      // It rises with a mark on a post, too.
      "postsRevision",
    ]),
    ...(McpInvocationContext.isLocalCli(client) ? { unreadCount: 0, unreadHasIssues: false } : {}),
  }));
const postsFor = (
  { client }: McpInvocationContext.McpInvocationScope,
  posts: (typeof ChannelPostsPage.Encoded)["posts"],
) =>
  posts.map((post) => ({
    ...Struct.omit(post, ["reminder", "mark", "flagged", "newAnswersFrom"]),
    ...(McpInvocationContext.isLocalCli(client) ? { flagged: false } : {}),
  }));
const encodeIncident = Schema.encodeEffect(Schema.fromJsonString(ChannelIncident));
const channelFailure = (error: ChannelError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const refusedPage = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** Only this environment's own agents may post a page; anyone else's post stays Markdown. */
const storePostPage = Effect.fn("ThreadHandlers.storePostPage")(function* (
  html: string,
  body: string | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) {
    return yield* refusedPage(
      "Only agents in this environment can post html. Post body as Markdown.",
    );
  }
  if (!body?.trim()) {
    return yield* refusedPage("Pass body too: it is the post's text where html cannot show.");
  }
  const { limits } = yield* loadCaller();
  const htmlRender = yield* HtmlRender.HtmlRender;
  return yield* htmlRender
    .storeForFeed({ html, localImages: limits.runtimeMode === "full-access" })
    .pipe(Effect.mapError(htmlRenderFailure));
});

/** Posts as the caller; a Post-to-feeds client's post stays within its grant. */
/**
 * Where the caller writes a feed message from. Any sign-in but the machine's own command line is
 * outside, as is a thread that such a sign-in, its tasks or a linked machine started, whatever
 * access they have. An agent here
 * carries what it may do, because it may wake only a thread it could message directly.
 */
const feedMessageOrigin = Effect.fn("ThreadHandlers.feedMessageOrigin")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const outside = yield* callerIsOutside(threads.getThreadShell).pipe(
      Effect.mapError(unavailable),
    );
    return outside ? ("outside" as const) : ("here" as const);
  }
  const context = yield* readCaller();
  if (callerLinkOrigin(context) !== undefined || isOutsideThread(context.caller ?? null)) {
    return "outside" as const;
  }
  const automations = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
  const limited =
    Option.isSome(automations) &&
    (yield* automations.value.forThread(scope.thread.threadId)) !== null;
  const { runtimeMode, interactionMode } = context.limits;
  return { runtimeMode, interactionMode, ...(limited ? { limited: true as const } : {}) };
});

const outsideCannotAct = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Work that was started from outside this machine cannot act on its alerts.",
  });

export const postToChannel = Effect.fn("ThreadHandlers.postToChannel")(function* ({
  html,
  ...post
}: ChannelPostInput & { readonly html?: string }) {
  const notifications = yield* NotificationService.NotificationService;
  const caller = yield* McpInvocationContext.McpInvocationContext;
  const client = caller.thread === undefined ? caller.client : undefined;
  const author =
    caller.thread === undefined
      ? {
          kind: "system" as const,
          id: caller.client?.label.trim().slice(0, 256) || "MCP client",
        }
      : { kind: "agent" as const, id: caller.thread.threadId };
  const origin = yield* feedMessageOrigin();
  const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
  const suppressNotification =
    caller.thread !== undefined &&
    Option.isSome(limits) &&
    !(yield* limits.value.allowsNotify(caller.thread.threadId));
  const send = (page?: ChannelPostPage) =>
    notifications
      .postChannel(post, author, {
        suppressNotification,
        origin,
        ...(page === undefined ? {} : { page }),
        ...(caller.client === undefined
          ? {}
          : { sourceIdentity: clientPostingIdentity(caller.client) }),
        ...(client?.access === "post-to-feeds"
          ? { feedGrant: { key: client.sessionId, channels: client.feedChannels ?? [] } }
          : {}),
      })
      .pipe(Effect.mapError(channelFailure));
  if (html === undefined) return yield* send();
  const htmlRender = yield* HtmlRender.HtmlRender;
  const stored = yield* Effect.uninterruptibleMask((restore) =>
    restore(storePostPage(html, post.body)).pipe(
      Effect.flatMap((page) =>
        restore(send(page)).pipe(
          // A call cancelled after its post was stored fails too, and that post keeps its page.
          Effect.onError(() =>
            notifications.hasPage(page.attachmentId).pipe(
              Effect.flatMap((owned) =>
                owned ? Effect.void : htmlRender.discard([page.attachmentId]),
              ),
              Effect.ignore,
            ),
          ),
        ),
      ),
    ),
  );
  return SCRIPTED_HTML.test(html) ? { ...stored, note: SCRIPTS_LEFT_OUT } : stored;
});

const SCRIPTED_HTML = /<script\b|<[^>]*\son[a-z]+\s*=|javascript:/i;
const SCRIPTS_LEFT_OUT =
  "Posted, but a feed shows pages without scripts, so the script in this one does nothing there. Interactive pages belong in your thread: use html_render.";

const LISTED_BODY_CHARS = 1000;
const LISTED_ANSWERS = 3;
const LISTED_ANSWER_CHARS = 300;
const READ_ANSWERS_CHARS = 12_000;

const cut = (text: string, limit: number) => {
  const characters = Array.from(text);
  return characters.length <= limit ? null : characters.slice(0, limit).join("");
};

/** A post as a list shows it: the start of a long body and of its last answers, saying what is left out. */
const listedPost = (post: ChannelPost): ChannelPost => {
  const body = cut(post.body, LISTED_BODY_CHARS);
  const notes =
    body === null ? [] : ["[Body truncated. Read this post by ID for the full report.]"];
  if (post.replies === undefined)
    return { ...post, body: [body ?? post.body, ...notes].join("\n") };
  const replies = post.replies.slice(-LISTED_ANSWERS).map((reply) => {
    const start = cut(reply.body, LISTED_ANSWER_CHARS);
    return start === null ? reply : { ...reply, body: `${start}…` };
  });
  const omitted = post.replies.length - replies.length;
  if (omitted > 0 || replies.some((reply) => !post.replies!.includes(reply))) {
    notes.push(
      `[${omitted > 0 ? `${omitted} earlier answers left out` : "Answers shortened"}. Read this post by ID for the answers.]`,
    );
  }
  return { ...post, body: [body ?? post.body, ...notes].join("\n"), replies };
};

/** A post read by its ID: its whole body and the latest answers that fit, older ones a call away. */
const readPost = (post: ChannelPost, answersBefore: number | undefined): ChannelPost => {
  if (post.replies === undefined) return post;
  const answers = post.replies.filter(
    ({ id }) => answersBefore === undefined || id < answersBefore,
  );
  let characters = 0;
  let first = answers.length;
  while (first > 0) {
    characters += answers[first - 1]!.body.length;
    if (characters > READ_ANSWERS_CHARS) break;
    first -= 1;
  }
  const replies = answers.slice(first);
  return first === 0
    ? { ...post, replies }
    : {
        ...post,
        body: `${post.body}\n[${first} earlier answers left out. Read this post again with answersBefore ${replies[0]!.id}.]`,
        replies,
      };
};

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  weave_context_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId, []);
      return yield* (yield* ContextRecords.ContextRecords)
        .get({
          ...input,
          threadId: projection.thread.id,
          limit: input.limit ?? 3,
          maxBytes: input.maxBytes ?? 24000,
          includeInjectedTools: input.includeInjectedTools ?? false,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: cause.message }),
          ),
        );
    }),
  ),
  respond_monitoring_advisory: McpToolAccess.writesThreads(
    () => [undefined],
    (input) =>
      Effect.gen(function* () {
        const { caller } = yield* readCaller();
        if (!caller)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Monitoring replies require a thread-scoped caller.",
          });
        const dialogue = yield* MonitoringDialogue.MonitoringDialogue;
        return yield* dialogue
          .respond({ ...input, role: "agent", callerThreadId: caller.id })
          .pipe(Effect.mapError(unavailable));
      }),
  ),
  weave_channel_post: McpToolAccess.postsToFeeds(postToChannel),
  // Only this environment's own threads answer, never an outside client or a linked one's work.
  weave_channel_answer: McpToolAccess.actsAsCaller(({ channelId, postId, body, passedTo }) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      yield* assertNotLinked(context, "answer in this environment's feeds");
      const { thread } = yield* McpInvocationContext.requireThreadScope(context.scope, "This tool");
      if (body === undefined && passedTo === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass body, passedTo or both.",
        });
      }
      if (passedTo !== undefined) yield* readThread(passedTo, []);
      const notifications = yield* NotificationService.NotificationService;
      return yield* notifications
        .answerPost(
          {
            channelId,
            postId,
            body,
            passedTo,
            origin: yield* feedMessageOrigin(),
          },
          thread.threadId,
        )
        .pipe(Effect.mapError(channelFailure));
    }),
  ),
  // Only this environment's own agents: not an outside sign-in, a linked machine or its work here.
  weave_alert_update: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* readCaller();
      const { thread } = yield* McpInvocationContext.requireThreadScope(context.scope, "This tool");
      yield* assertNotLinked(context, "act on this environment's alerts");
      if ((yield* feedMessageOrigin()) === "outside") return yield* outsideCannotAct();
      const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
      if (Option.isSome(limits) && !(yield* limits.value.allowsNotify(thread.threadId)))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This automation's limits turn notifications off.",
        });
      const threads = yield* ThreadManagement.ThreadManagementService;
      const notifications = yield* NotificationService.NotificationService;
      const random = yield* SecureRandom.SecureRandom;
      const incident = yield* notifications
        .updateIncident(input, thread.threadId, (worker) =>
          threads.getThreadShell(worker).pipe(
            Effect.map((shell) => shell !== null && isWorkingShell(shell)),
            // Unreadable is no proof that the other agent stopped, so it keeps the alert.
            Effect.orElseSucceed(() => true),
            actingFor(theServer("sees whether the agent on an alert still works")),
          ),
        )
        .pipe(Effect.mapError(channelFailure));
      // Its title, summary and need can be another author's words.
      const json = yield* encodeIncident(incident).pipe(Effect.mapError(unavailable));
      return { alert: frameChannelReports(json, yield* random.uuidV4()) };
    }),
  ),
  weave_channel_alert: McpToolAccess.writes(({ resolved, ...post }) =>
    Effect.gen(function* () {
      const caller = yield* McpInvocationContext.McpInvocationContext;
      if (caller.thread !== undefined || caller.client === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Thread agents raise alerts with weave_notify.",
        });
      }
      const notifications = yield* NotificationService.NotificationService;
      if (resolved === true) {
        if (post.dedupeKey === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Pass the dedupeKey of the alert that is over.",
          });
        // A program ends its own alerts from outside. A command of an agent here speaks for this
        // machine, so work that came from outside may not end this machine's alerts with it.
        if (
          McpInvocationContext.isLocalCli(caller.client) &&
          (yield* feedMessageOrigin()) === "outside"
        )
          return yield* outsideCannotAct();
        const ended = yield* notifications
          .resolveAlert(
            { dedupeKey: post.dedupeKey, title: post.title, body: post.body },
            clientPostingIdentity(caller.client),
          )
          .pipe(Effect.mapError(channelFailure));
        return ended ?? { ignored: true as const };
      }
      return yield* notifications
        .postChannel(
          { ...post, name: "alerts" },
          { kind: "system", id: caller.client.label.trim().slice(0, 256) || "MCP client" },
          {
            sourceIdentity: clientPostingIdentity(caller.client),
            origin: yield* feedMessageOrigin(),
          },
        )
        .pipe(Effect.mapError(channelFailure));
    }),
  ),
  weave_channel_read: McpToolAccess.reads(({ name, answersBefore, ...input }) =>
    Effect.gen(function* () {
      const notifications = yield* NotificationService.NotificationService;
      const random = yield* SecureRandom.SecureRandom;
      const scope = yield* McpInvocationContext.McpInvocationContext;
      // Older command lines always send it, as false.
      if (input.flagged === true)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only the app shows what the user saved.",
        });
      if (name === undefined) {
        if (answersBefore !== undefined || Object.keys(input).length > 0) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Give a channel name to page posts or apply filters.",
          });
        }
        const channels = yield* notifications
          .listChannels(false)
          .pipe(Effect.mapError(channelFailure));
        const json = yield* encodeChannelList(channels).pipe(
          Effect.flatMap((list) => encodeJson(channelsFor(scope, list))),
          Effect.mapError(unavailable),
        );
        return { channels: frameChannelReports(json, yield* random.uuidV4()) };
      }
      if (answersBefore !== undefined && input.postId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass postId with answersBefore.",
        });
      }
      const page = yield* notifications
        .pageChannelByName(name, {
          ...input,
          limit: input.postId === undefined ? (input.limit ?? 10) : 1,
        })
        .pipe(Effect.mapError(channelFailure));
      const json = yield* encodeChannelPage({
        ...page,
        posts: page.posts.map((post) =>
          input.postId === undefined ? listedPost(post) : readPost(post, answersBefore),
        ),
      }).pipe(
        Effect.flatMap((shown) => encodeJson({ ...shown, posts: postsFor(scope, shown.posts) })),
        Effect.mapError(unavailable),
      );
      return { reports: frameChannelReports(json, yield* random.uuidV4()) };
    }),
  ),
  weave_notify: McpToolAccess.actsAsCaller(({ threadId, importance, ...input }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((context) =>
          McpInvocationContext.requireThreadScope(context, "weave_notify"),
        ),
      );
      const threads = yield* ThreadManagement.ThreadManagementService;
      const callerId = scope.thread.threadId;
      const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
      if (Option.isSome(limits) && !(yield* limits.value.allowsNotify(callerId)))
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This automation's limits turn notifications off.",
        });
      const targetId = threadId ?? callerId;
      const target = yield* threads.getThreadShell(targetId).pipe(Effect.mapError(unavailable));
      if (target === null || target.deletedAt !== null)
        return yield* threadNotFound(threads, scope, targetId, "The thread was not found.");
      const notifications = yield* NotificationService.NotificationService;
      const { notification, status } = yield* notifications
        .raise({
          ...input,
          severity: importance === "urgent" ? "critical" : "warning",
          source: { kind: "agent", threadId: callerId, origin: yield* feedMessageOrigin() },
          threadId: target.id,
          projectId: target.projectId,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "NotificationRateLimitedError" ||
            error._tag === "NotificationInvalidError"
              ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
              : unavailable(),
          ),
        );
      return { notificationId: notification.id, status };
    }),
  ),
  run_scheduled_task_now: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const caller = (yield* readCaller()).scope.thread;
      const limits = yield* Effect.serviceOption(AutomationLimits.AutomationLimits);
      if (Option.isSome(limits) && caller !== undefined)
        yield* limits.value.refuseScheduling(caller.threadId);
      const scheduler = yield* ScheduledTasks.ScheduledTaskService;
      const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
      const found = tasks.find((task) => task.id === input.taskId);
      if (found === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The scheduled task was not found.",
        });
      if (found.wake === true)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: ScheduledTasks.wakeIsNotATask(found.id),
        });
      const { task, threadId } = yield* scheduler
        .runNow({ id: input.taskId }, { byAgent: true })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return {
        taskId: task.id,
        threadId,
        ...(threadId === null
          ? {}
          : {
              link: McpInvocationContext.threadLinkFor(scope, threadId),
            }),
        lastRunStatus: task.lastRunStatus,
        lastRunError: task.lastRunError,
        runCount: task.runCount,
        nextRunAt: task.nextRunAt,
      };
    }),
  ),
  weave_thread_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { caller } = yield* readCaller();
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const { matches } = yield* threadSearch
        .searchThreads({ ...input, projectId: input.projectId ?? caller?.projectId })
        .pipe(Effect.mapError(unavailable));
      return {
        currentThreadId: scope.thread?.threadId ?? null,
        matches: matches.map((match) => ({
          ...match,
          link: McpInvocationContext.threadLinkFor(scope, match.threadId, match.title),
        })),
      };
    }),
  ),
  weave_thread_transfer: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
        return {
          ...(projection.thread.continuedFrom && {
            continuedFrom: projection.thread.continuedFrom,
          }),
          ...(projection.thread.continuedOn && { continuedOn: projection.thread.continuedOn }),
          transfers: projection.contextTransfers.map(
            ({ id, sourceThreadId, targetThreadId, status }) => ({
              id,
              sourceThreadId,
              targetThreadId,
              status,
            }),
          ),
        };
      }),
    ),
    McpToolAccess.either(
      (input) => input.action === "handoff" && input.conversation !== undefined,
      McpToolAccess.startsThreads(
        () => ({ runtimeMode: "approval-required" }),
        (input, { interactionMode, linkOrigin }) =>
          Effect.gen(function* () {
            const sender = yield* linkedHandoffSender(linkOrigin);
            const projectId = yield* required(input.projectId, "projectId");
            const conversation = yield* required(input.conversation, "conversation");
            const handoff = yield* Effect.serviceOption(ThreadHandoff.ThreadHandoff);
            return Option.isNone(handoff)
              ? yield* unavailable()
              : yield* handoff.value.receive(
                  { projectId, ...conversation },
                  sender.thread,
                  sender.origin,
                  interactionMode,
                );
          }),
        "stamped",
      ),
      McpToolAccess.writesThreads(
        (input) => [input.threadId, input.targetThreadId],
        (input) =>
          Effect.gen(function* () {
            yield* limitedOutside((limits, callerThreadId) =>
              limits.refuseOutside(callerThreadId, "fork or merge threads"),
            );
            if (input.action === "handoff") {
              const caller = yield* readCaller();
              yield* assertFullAccess(caller, "Handing off a conversation requires full access.");
              const destination = yield* handoffDestination(caller, input.destination);
              const { projection } = yield* readThread(input.threadId);
              // Stopping its own turn would end this call before the handoff completes.
              if (input.stopFirst === true && caller.caller?.id === projection.thread.id) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "A thread cannot stop itself to hand off. Ask from another thread.",
                });
              }
              const handoff = yield* Effect.serviceOption(ThreadHandoff.ThreadHandoff);
              return Option.isNone(handoff)
                ? yield* unavailable()
                : yield* handoff.value
                    .move(
                      {
                        threadId: projection.thread.id,
                        destination,
                        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
                        ...(input.stopFirst === true ? { stopFirst: true } : {}),
                        ...(input.workspace === "skip" ? { workspace: "skip" as const } : {}),
                        ...(input.nativeSession === "skip"
                          ? { nativeSession: "skip" as const }
                          : {}),
                        ...(input.contextCarry === undefined
                          ? {}
                          : { contextCarry: input.contextCarry }),
                      },
                      caller.scope.capabilities.has("terminal"),
                    )
                    .pipe(
                      Effect.catchTags({
                        ThreadHandoffConversationOnly: (refusal) =>
                          Effect.fail(
                            new OrchestratorMcpFailure({
                              code: "invalid_request",
                              message: refusal.message,
                            }),
                          ),
                      }),
                    );
            }
            const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
            const { threads, projection } = yield* readThread(input.threadId);
            const commandId = yield* newCommandId();
            if (input.action === "merge_back") {
              const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
              yield* readThread(targetThreadId);
              const result = yield* threads
                .dispatch({
                  type: "thread.merge_back",
                  commandId,
                  sourceThreadId: projection.thread.id,
                  targetThreadId,
                  sourcePoint,
                  scope: input.scope ?? "additional",
                  createdBy: "agent",
                  creationSource: "mcp",
                })
                .pipe(Effect.mapError(dispatchFailure));
              return { sequence: result.sequence, targetThreadId };
            }
            const targetThreadId = ThreadId.make(`${commandId}:fork`);
            const result = yield* threads
              .dispatch({
                type: "thread.fork",
                commandId,
                sourceThreadId: projection.thread.id,
                targetThreadId,
                sourcePoint,
                ...(input.title === undefined ? {} : { title: input.title }),
                createdBy: "agent",
                creationSource: "mcp",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence, targetThreadId };
          }),
      ),
    ),
  ),
  // Asks for no mode, so the call gets the narrower of the sender's limit and the link's access,
  // which bounds the moved thread's mode.
  weave_thread_handoff_receive: McpToolAccess.startsThreads(
    () => ({}),
    (input, { interactionMode, runtimeMode, linkOrigin }) =>
      Effect.gen(function* () {
        const sender = yield* linkedHandoffSender(linkOrigin);
        const handoff = yield* Effect.serviceOption(ThreadHandoff.ThreadHandoff);
        return Option.isNone(handoff)
          ? yield* unavailable()
          : yield* handoff.value.receive(
              {
                projectId: input.projectId,
                ...input.conversation,
                historyBlob: input.history,
                ...(input.records !== undefined && { recordsBlob: input.records }),
              },
              sender.thread,
              sender.origin,
              interactionMode,
              input.workspace,
              runtimeMode,
              sender.peerEnvironmentId,
            );
      }),
    "stamped",
  ),
  weave_thread_handoff_check: McpToolAccess.startsThreads(
    () => ({}),
    (input, { runtimeMode, linkOrigin }) =>
      Effect.gen(function* () {
        const sender = yield* linkedHandoffSender(linkOrigin);
        const project =
          input.projectId !== undefined
            ? { projectId: input.projectId }
            : { repository: yield* required(input.repository, "projectId` or `repository") };
        const handoff = yield* Effect.serviceOption(ThreadHandoff.ThreadHandoff);
        return Option.isNone(handoff)
          ? yield* unavailable()
          : yield* handoff.value.check(
              {
                ...project,
                ...input.conversation,
                ...(input.history !== undefined && { historyUpload: input.history }),
                ...(input.records !== undefined && { recordsUpload: input.records }),
              },
              sender.thread,
              sender.origin,
              input.workspace,
              runtimeMode,
            );
      }),
    "stamped",
  ),
  weave_thread_configure: McpToolAccess.either(
    (input) => input.modelSelection === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const modelSelection = yield* required(input.modelSelection, "modelSelection");
        const {
          threads,
          projection: { thread },
        } = yield* readThread(input.threadId);
        const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
        const result = yield* threads
          .dispatch({ type, threadId: thread.id, commandId: yield* newCommandId(), modelSelection })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  weave_pending_request: McpToolAccess.either(
    (input) => input.action !== "respond",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        if (input.action === "list") {
          const { projection } = yield* readThread(input.threadId, ["runtimeRequests"]);
          return {
            requestIds: projection.runtimeRequests
              .filter((request) => request.kind === "user_input" && request.status === "pending")
              .map((request) => request.id),
          };
        }
        const requestId = yield* required(input.requestId, "requestId");
        const { item } = yield* readQuestion({ threadId: input.threadId, requestId });
        return { requestId, questions: item.questions };
      }),
    ),
    movesTurns("answer requests in threads outside it", (input) =>
      Effect.gen(function* () {
        const requestId = yield* required(input.requestId, "requestId");
        const answers = yield* required(input.answers, "answers");
        const { threads, projection, request } = yield* readQuestion({
          threadId: input.threadId,
          requestId,
        });
        if (request.onlyUser === true)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: ONLY_USER_ANSWERS,
          });
        const result = yield* threads
          .dispatch({
            type: "runtime-request.respond",
            threadId: projection.thread.id,
            commandId: yield* newCommandId(),
            requestId,
            answers,
          })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  weave_approval_list: McpToolAccess.readsAsCallerOfOthers((input) =>
    Effect.gen(function* () {
      const { projection, threads, ...caller } = yield* readThread(input.threadId);
      if (callerLinkOrigin(caller) !== undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Work started from another computer cannot read this one's approvals.",
        });
      const history = yield* ApprovalHistory.ApprovalHistory;
      const page = yield* history
        .list({
          ...(input.allThreads === true ? {} : { threadId: projection.thread.id }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        })
        .pipe(Effect.mapError(unavailable));
      // Each thread a row names goes through the read every thread tool uses, so a thread this
      // agent may not read stays out, by its rows and by its title as a lead.
      const named = new Set(
        page.approvals.flatMap(({ threadId, lead }) => [threadId, lead?.threadId ?? threadId]),
      );
      const readable = new Set(
        yield* Effect.filter(named, (threadId) =>
          threads.getThreadShell(threadId).pipe(
            Effect.mapError(unavailable),
            Effect.map((shell) => shell !== null && shell.deletedAt === null),
          ),
        ),
      );
      return {
        approvals: page.approvals.flatMap(({ lead, ...row }) =>
          readable.has(row.threadId)
            ? [lead !== undefined && readable.has(lead.threadId) ? { ...row, lead } : row]
            : [],
        ),
        nextCursor: page.nextCursor,
      };
    }),
  ),
  weave_queue: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { threads, projection: queued } = yield* readThread(input.threadId, ["runs"], {
          runStatuses: ["queued"],
        });
        const messages = yield* threads
          .getMessagesById(
            queued.thread.id,
            queued.runs.map((run) => run.userMessageId),
          )
          .pipe(Effect.mapError(unavailable));
        const projection = { runs: queued.runs, messages: [...messages.values()] };
        if (input.action === "list") {
          const runs = queuedRunsInDeliveryOrder(projection);
          const cursor = input.cursor ?? 0;
          const end = cursor + (input.limit ?? 20);
          return {
            items: runs.slice(cursor, end).flatMap((run) => {
              const entry = queueEntry(projection, run.id, 1000);
              return entry === undefined ? [] : [entry];
            }),
            nextCursor: end < runs.length ? end : null,
          };
        }
        const queuedRunId = yield* required(input.queuedRunId, "queuedRunId");
        return (
          queueEntry(projection, queuedRunId, 16000) ??
          (yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The queued message was not found.",
          }))
        );
      }),
    ),
    movesTurns("change queued turns in threads outside it", (input) =>
      Effect.gen(function* () {
        const runId = yield* required(input.queuedRunId, "queuedRunId");
        switch (input.action) {
          case "edit": {
            const text = yield* required(input.text, "text");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.edit",
              runId,
              text,
            }));
          }
          case "reorder": {
            const beforeRunId = yield* required(input.beforeRunId, "beforeRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.reorder",
              runId,
              beforeRunId,
            }));
          }
          case "promote_to_steer": {
            const targetRunId = yield* required(input.targetRunId, "targetRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-message.promote-to-steer",
              queuedRunId: runId,
              targetRunId,
            }));
          }
          default:
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.cancel",
              runId,
            }));
        }
      }),
    ),
  ),
  weave_thread_organize: McpToolAccess.either(
    (input) => input.action === "settle_delegates" && input.scope === "project",
    McpToolAccess.writesEnvironment(
      (input) =>
        Effect.gen(function* () {
          const { threads, projection } = yield* readThread(input.threadId);
          const { sequence } = yield* threads
            .settleDelegates({
              type: "thread.settle-delegates",
              commandId: yield* newCommandId(),
              threadId: projection.thread.id,
              scope: "project",
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence };
        }),
      {
        hereOnly:
          "settle_delegates with scope project settles only this machine's projects. On a linked machine, pass the threadId there of a thread this machine started, without scope project.",
      },
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const { threads, projection, caller } = yield* readThread(input.threadId);
        const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
        if (input.action === "settle") {
          return yield* threads
            .settleThread({ ...common, byOwnAgent: caller?.id === projection.thread.id })
            .pipe(Effect.mapError(dispatchFailure));
        }
        let command: DispatchedCommand;
        switch (input.action) {
          case "snooze":
            if (input.snoozedUntil === undefined) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "snooze requires snoozedUntil.",
              });
            }
            command = {
              ...common,
              type: "thread.snooze",
              snoozedUntil:
                input.snoozedUntil === "indefinitely"
                  ? INDEFINITE_THREAD_SNOOZE_UNTIL
                  : input.snoozedUntil,
            };
            break;
          case "unsnooze":
          case "unsettle":
            command = { ...common, type: `thread.${input.action}`, reason: "user" };
            break;
          case "mark_unread":
            command = { ...common, type: "thread.mark-unread" };
            break;
          case "pin": {
            // A concurrent unpin can commit before this pin, so compute an order key
            // even if the projection still shows the thread as pinned.
            const orderKey = yield* topOfPinnedRunKey(threads);
            command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
            break;
          }
          case "settle_delegates": {
            const { sequence } = yield* threads
              .settleDelegates({
                ...common,
                type: "thread.settle-delegates",
                scope: "thread",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence };
          }
          default:
            command = { ...common, type: `thread.${input.action}` };
        }
        const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
});
