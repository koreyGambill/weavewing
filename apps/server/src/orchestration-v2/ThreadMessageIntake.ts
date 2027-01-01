import {
  remapComposerContextAttachments,
  sanitizeComposerContextLabel,
  unavailableComposerContextReferences,
} from "@weave/shared/composerContextReferences";
import { stripHtmlRenderAnswerText } from "@weave/shared/htmlRender";
import { appendUserInputAttachmentPaths } from "../provider/userInputAttachments.ts";
import {
  goalLookFinding,
  type ChatAttachment,
  type OrchestrationMessageContext,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  ScheduledTaskError,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@weave/contracts";
import * as NodeUtil from "node:util";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { attachmentBelongsToThread } from "@weave/shared/attachmentIds";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { citedDiscussNotes, type DiscussNote } from "../threadWorkspace/questionDelivery.ts";
import * as Orchestrator from "./Orchestrator.ts";

import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import { readWorktreeProvider } from "../git/worktreeProvider.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as AttachmentClaims from "./AttachmentClaims.ts";
import { isGoalLookThread } from "./groups/goalLookThread.ts";
import { GroupService } from "./groups/GroupService.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import type { ClientCommand } from "../profiles/wordsOf.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

// These failures precede commitCommand; generic dispatch errors can follow commits and remain ambiguous.
export function dispatchWasNotAccepted(
  error: Orchestrator.OrchestratorV2Error | ThreadManagement.ThreadManagementError,
) {
  switch (error._tag) {
    case "OrchestratorCommandRejectedError":
    case "OrchestratorThreadAlreadyExistsError":
    case "OrchestratorProjectionError":
    case "OrchestratorProviderAdapterError":
    case "OrchestratorCommandPreviouslyRejectedError":
    case "OrchestratorCommandIdConflictError":
    case "OrchestratorSubagentThreadReadOnlyError":
    case "OrchestratorGoalLookClosedError":
    case "OrchestratorThreadAboveModeLimitError":
    case "OrchestratorApprovalWaitingError":
    case "OrchestratorAnswersAlreadySentError":
    case "OrchestratorThreadsChangedError":
    case "OrchestratorProviderSelectionBusyError":
    case "OrchestratorRuntimeModeAboveCeilingError":
    case "ThreadManagementProviderInstanceDisabledError":
    case "ThreadManagementWorktreeRestoreError":
      return true;
    default:
      return false;
  }
}
const isOrchestratorError = Schema.is(Orchestrator.OrchestratorV2Error);
const isThreadManagementError = Schema.is(ThreadManagement.ThreadManagementError);

const releaseUnusedClaims = Effect.fn("ThreadMessageIntake.releaseUnusedClaims")(function* (
  claimedPaths: ReadonlyArray<string>,
  accepted: ReadonlyArray<ChatAttachment>,
) {
  if (claimedPaths.length === 0) return;
  const config = yield* ServerConfig.ServerConfig;
  const retained = new Set(
    accepted.flatMap((attachment) => {
      const path = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      return path ? [path, `${path}.txt`] : [];
    }),
  );
  yield* AttachmentClaims.releaseClaimedAttachments(
    claimedPaths.filter((path) => !retained.has(path)),
  );
});

/**
 * Drops page answers naming a page outside this thread (copied or forged), or any page answer
 * without a thread id. Cleans the rest as the browser does, whichever client sent them, and
 * drops one left with no text.
 */
function withOwnPageAnswers(
  threadId: string | undefined,
  context: OrchestrationMessageContext,
): OrchestrationMessageContext {
  let changed = false;
  const records = context.records.flatMap((record) => {
    if (record.kind !== "page-answer") return [record];
    changed = true;
    if (
      !("pageAttachmentId" in record) ||
      threadId === undefined ||
      !attachmentBelongsToThread(record.pageAttachmentId, threadId)
    )
      return [];
    const text = stripHtmlRenderAnswerText(record.text);
    if (text.length === 0) return [];
    const label = sanitizeComposerContextLabel(
      stripHtmlRenderAnswerText(record.label),
      "page-answer",
    );
    const title = stripHtmlRenderAnswerText(record.title).replace(/\s+/g, " ");
    return [{ ...record, text, label, title: title.length > 0 ? title : label }];
  });
  return changed ? { ...context, records } : context;
}

/**
 * Takes away a goal's finding unless it is the one this server stores for that goal now. No client
 * can put its own words under the watching agent's name. The goal itself stays.
 */
const withStoredFindings = Effect.fn("ThreadMessageIntake.withStoredFindings")(function* (
  context: OrchestrationMessageContext,
) {
  if (!context.records.some((record) => "finding" in record)) return context;
  const groups = Option.getOrUndefined(yield* Effect.serviceOption(GroupService));
  const records = yield* Effect.forEach(context.records, (record) =>
    Effect.gen(function* () {
      if (record.kind !== "goal" || !("groupId" in record)) return record;
      const { finding, ...rest } = record;
      if (finding === undefined) return rest;
      const goal = yield* groups === undefined
        ? Effect.undefined
        : groups.goal(record.groupId).pipe(Effect.orElseSucceed(() => undefined));
      const stored = goal && goalLookFinding(goal);
      return stored && NodeUtil.isDeepStrictEqual({ ...finding }, { ...stored }) ? record : rest;
    }),
  );
  return { ...context, records };
});

const withOwnRecords = (threadId: string | undefined, context: OrchestrationMessageContext) =>
  withStoredFindings(withOwnPageAnswers(threadId, context));

const withOwnRecordsInCommand = Effect.fnUntraced(function* (command: ClientCommand) {
  switch (command.type) {
    case "message.dispatch":
    case "queued-run.edit":
      return command.context === undefined
        ? command
        : { ...command, context: yield* withOwnRecords(command.threadId, command.context) };
    case "thread.create": {
      return command.initialMessage?.context === undefined
        ? command
        : // Only the context changes, so whose words it holds stays named.
          ({
            ...command,
            initialMessage: {
              ...command.initialMessage,
              context: yield* withOwnRecords(command.threadId, command.initialMessage.context),
            },
          } as ClientCommand);
    }
    default:
      return command;
  }
});

function sentMessage(command: OrchestrationV2Command) {
  switch (command.type) {
    case "message.dispatch":
    case "queued-run.edit":
      return { threadId: command.threadId, text: command.text, context: command.context };
    case "thread.create":
      return command.initialMessage === undefined
        ? undefined
        : {
            threadId: command.threadId,
            text: command.initialMessage.text,
            context: command.initialMessage.context,
          };
    default:
      return undefined;
  }
}

// The agent will see these references as unavailable. Ids only, never what the user wrote.
const logUnavailableReferences = Effect.fn("ThreadMessageIntake.logUnavailableReferences")(
  function* (command: OrchestrationV2Command) {
    const message = sentMessage(command);
    if (message === undefined) return;
    const missing = unavailableComposerContextReferences({
      text: message.text,
      records: message.context?.records ?? [],
    });
    if (missing.length === 0) return;
    yield* Effect.logWarning("A user message references context it does not carry", {
      threadId: message.threadId,
      references: missing.map(({ kind, contextId }) => ({ kind, contextId })),
    });
  },
);

/** The keys of one kind of waiting item a user's message discusses, from its Discuss references. */
function discussedKeys(
  context: OrchestrationMessageContext | undefined,
  itemKind: "question" | "task",
) {
  return (context?.records ?? []).flatMap((record) =>
    record.kind === "waiting-item" && "itemKind" in record && record.itemKind === itemKind
      ? [record.key]
      : [],
  );
}

// Discussing is a display mirror the next user action clears, so a failed write is only logged.
// It also takes each sent Discuss note off its card, here where the server accepted the message,
// so no client has to write the draft after sending.
const markDiscussed = Effect.fn("ThreadMessageIntake.markDiscussed")(function* (
  command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
) {
  if (command.createdBy !== "user" || command.origin.kind !== "user") return;
  const target = { threadId: command.threadId, messageId: command.messageId };
  const questionIds = discussedKeys(command.context, "question");
  const taskIds = discussedKeys(command.context, "task");
  if (questionIds.length > 0 || taskIds.length > 0) {
    const workspace = yield* ThreadWorkspace;
    yield* workspace
      .markDiscussed({
        ...target,
        questionIds,
        taskIds,
        notes: citedDiscussNotes(command.text, command.context),
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not mark questions or tasks as discussed", error),
        ),
      );
  }
});

const recordTrackedMessages = Effect.fn("ThreadMessageIntake.recordTrackedMessages")(function* (
  threadId: ThreadId,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  editing = false,
) {
  if (
    !editing &&
    !messages.some(
      (message) => message.context?.trackedAsk || message.context?.discussAnswers?.length,
    )
  )
    return;
  const workspace = yield* ThreadWorkspace;
  yield* workspace.recordTrackedMessages(threadId, messages, false, editing);
});

/**
 * Dispatches a command the user's client sent. A queued edit that drops a Discuss reference puts
 * the note it carried back on the question's card when the card's note is empty, since the
 * card gave the note up when the message was first accepted.
 */
/** A client sent a field only the server may set. */
export class ThreadMessageIntakeServerFieldError extends Schema.TaggedError<ThreadMessageIntakeServerFieldError>()(
  "ThreadMessageIntakeServerFieldError",
  { commandType: Schema.String, field: Schema.String },
) {
  override get message(): string {
    return `${this.field} on ${this.commandType} is set only by the server.`;
  }
}

export const dispatchCommand = Effect.fn("ThreadMessageIntake.dispatchCommand")(function* (
  command: ClientCommand,
) {
  if (command.type === "thread.create" && command.commentAnswerer !== undefined)
    return yield* new ThreadMessageIntakeServerFieldError({
      commandType: command.type,
      field: "commentAnswerer",
    });
  if (command.type === "thread.create" && command.looksOnly !== undefined)
    return yield* new ThreadMessageIntakeServerFieldError({
      commandType: command.type,
      field: "looksOnly",
    });
  if (command.type === "thread.create" && command.goalLook !== undefined)
    return yield* new ThreadMessageIntakeServerFieldError({
      commandType: command.type,
      field: "goalLook",
    });
  if (command.type === "message.dispatch" && isGoalLookThread(command.threadId))
    return yield* new Orchestrator.OrchestratorGoalLookClosedError(command);
  if (command.type === "thread.fork" && command.comment !== undefined)
    return yield* new ThreadMessageIntakeServerFieldError({
      commandType: command.type,
      field: "comment",
    });
  const incoming = yield* withOwnRecordsInCommand(command);
  yield* logUnavailableReferences(incoming);
  if (incoming.type !== "queued-run.edit") return yield* dispatchAccepted(incoming);
  const workspace = yield* ThreadWorkspace;
  const before = yield* workspace
    .queuedRunDiscussNotes(incoming.threadId, incoming.runId)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<DiscussNote> => []));
  const result = yield* dispatchAccepted(incoming);
  const kept = new Set(
    citedDiscussNotes(incoming.text, incoming.context).map((entry) => entry.questionId),
  );
  const dropped = before.filter((entry) => !kept.has(entry.questionId));
  if (dropped.length > 0)
    yield* workspace
      .restoreDiscussNotes(incoming.threadId, dropped)
      .pipe(Effect.catch((error) => Effect.logWarning("Could not restore Discuss notes", error)));
  return result;
});

const dispatchAccepted = Effect.fn("ThreadMessageIntake.dispatchAccepted")(function* (
  command: ClientCommand,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  if (command.type === "runtime-request.respond" && command.attachmentsByQuestionId) {
    const config = yield* ServerConfig.ServerConfig;
    const incomingByQuestionId = command.attachmentsByQuestionId;
    yield* AttachmentClaims.validateAttachmentLimits(Object.values(incomingByQuestionId).flat());
    const claimedPaths: string[] = [];
    const prepared = yield* Effect.gen(function* () {
      const attachmentsByQuestionId: import("@weave/contracts").UserInputAttachments = {};
      for (const [questionId, attachments] of Object.entries(incomingByQuestionId)) {
        const claimed = yield* AttachmentClaims.claimPendingAttachments({
          threadId: command.threadId,
          attachments,
        });
        claimedPaths.push(...claimed.claimedPaths);
        Object.defineProperty(attachmentsByQuestionId, questionId, {
          value: claimed.attachments,
          enumerable: true,
        });
      }
      const answers = yield* appendUserInputAttachmentPaths({
        answers: command.answers ?? {},
        attachmentsByQuestionId,
        attachmentsDir: config.attachmentsDir,
      }).pipe(
        Effect.mapError(
          (cause) => new AttachmentClaims.AttachmentClaimError({ message: cause.issue }),
        ),
      );
      return { answers, attachmentsByQuestionId };
    }).pipe(Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(claimedPaths)));
    return yield* threads
      .dispatch({
        ...command,
        answers: prepared.answers,
        attachmentsByQuestionId: prepared.attachmentsByQuestionId,
      })
      .pipe(
        Effect.tap((result) => {
          // Replayed receipts refer to the first answer; release this attempt's unused copies only with a resolved item.
          // Missing questionAnswer means no accepted attachments; missing resolution leaves delivery ambiguous.
          const answeredItems = result.storedEvents.flatMap(({ event }) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "user_input_request" &&
            event.payload.requestId === command.requestId
              ? [event.payload]
              : [],
          );
          return answeredItems.length > 0
            ? releaseUnusedClaims(
                claimedPaths,
                answeredItems.flatMap((item) =>
                  item.questionAnswer === undefined
                    ? []
                    : Object.values(item.questionAnswer.attachmentsByQuestionId).flat(),
                ),
              )
            : Effect.void;
        }),
        Effect.tapError((error) =>
          dispatchWasNotAccepted(error)
            ? AttachmentClaims.releaseClaimedAttachments(claimedPaths)
            : Effect.void,
        ),
      );
  }
  if (command.type === "thread.settle-delegates") return yield* threads.settleDelegates(command);
  if (
    command.type !== "message.dispatch" &&
    (command.type !== "queued-run.edit" || command.attachments === undefined)
  )
    return yield* threads.dispatch(command);
  const notAccepted = (error: unknown) =>
    isOrchestratorError(error) || isThreadManagementError(error)
      ? dispatchWasNotAccepted(error)
      : false;
  // A decided command's retry replays its receipt, whatever became of its files or may be sent now.
  if ((command.attachments ?? []).length > 0 && (yield* threads.hasReceipt(command.commandId))) {
    return yield* dispatchClaimingUploads(command, threads.dispatch, notAccepted, { replay: true });
  }
  let alreadyCarried: ReadonlySet<string> | undefined;
  if (command.type === "queued-run.edit") {
    if (
      command.attachments?.some((attachment) =>
        AttachmentClaims.isForeignAttachment(command.threadId, attachment),
      )
    ) {
      const { runs, messages } = yield* threads.getThreadRecords(
        command.threadId,
        ["runs", "messages"],
        { runIds: [command.runId], messageRunIds: [command.runId], messageRoles: ["user"] },
      );
      const edited = runs.find((run) => run.id === command.runId)?.userMessageId;
      alreadyCarried = new Set(
        messages.find((message) => message.id === edited)?.attachments.map(({ id }) => id),
      );
    }
    // Checked before the files are looked up, so a refusal never tells whether a foreign file exists.
    yield* AttachmentClaims.refuseForeignAttachments(
      command.threadId,
      command.attachments ?? [],
      alreadyCarried,
    );
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    // A stale view can keep a file that another client's edit dropped and deleted.
    for (const attachment of command.attachments ?? []) {
      if (AttachmentClaims.attachmentIsPendingUpload(attachment)) continue;
      const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      if (
        path !== null &&
        !(yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* new AttachmentClaims.AttachmentClaimError({
          message: `Attachment '${attachment.name}' cannot be sent: attachment not found.`,
        });
      }
    }
  }
  return yield* dispatchClaimingUploads(command, threads.dispatch, notAccepted, { alreadyCarried });
});

type ClaimingSend = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" | "queued-run.edit" }
>;

/**
 * Sends a message with its pending uploads claimed, the way every user send does: copies the
 * send does not keep are released, and all of them when it was not accepted. Discussed and
 * tracked notes are recorded once it is. A `replay` claims nothing: the first send's receipt decides.
 */
export const dispatchClaimingUploads = Effect.fn("ThreadMessageIntake.dispatchClaimingUploads")(
  function* <Send extends ClaimingSend, E, R>(
    given: Send,
    send: (claimed: Send) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult, E, R>,
    notAccepted: (
      error: E | Orchestrator.OrchestratorDispatchError,
    ) => boolean | Effect.Effect<boolean, never, R>,
    options?: {
      readonly replay?: boolean;
      readonly alreadyCarried?: ReadonlySet<string> | undefined;
    },
  ) {
    // An approved provider switch comes here straight from the client.
    const command =
      given.context === undefined
        ? given
        : { ...given, context: yield* withStoredFindings(given.context) };
    const attachments = command.attachments ?? [];
    const claimed: AttachmentClaims.ClaimedAttachments =
      options?.replay === true
        ? { attachments, claimedPaths: [] }
        : yield* AttachmentClaims.claimPendingAttachments({
            threadId: command.threadId,
            attachments,
            alreadyCarried: options?.alreadyCarried,
          });
    // The same command with its own files, so what the caller knows of its type still holds.
    const kept = AttachmentClaims.withClaimedAttachments(command, claimed.attachments) as Send;
    return yield* send(kept).pipe(
      Effect.tap((result) =>
        releaseUnusedClaims(
          claimed.claimedPaths,
          result.storedEvents.flatMap(({ event }) =>
            event.type === "message.updated" ? event.payload.attachments : [],
          ),
        ),
      ),
      Effect.tap(() =>
        command.type === "message.dispatch" ? markDiscussed(command) : Effect.void,
      ),
      Effect.tap((result) =>
        recordTrackedMessages(
          command.threadId,
          result.storedEvents.flatMap(({ event }) =>
            event.type === "message.updated" ? [event.payload] : [],
          ),
          command.type === "queued-run.edit",
        ).pipe(
          Effect.mapError(
            (cause) =>
              new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        ),
      ),
      Effect.tapError((error) => {
        const verdict = notAccepted(error);
        return Effect.when(
          AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths),
          typeof verdict === "boolean" ? Effect.succeed(verdict) : verdict,
        );
      }),
    );
  },
);

export const sendToThread = Effect.fn("ThreadMessageIntake.sendToThread")(function* (
  request: ThreadManagement.ThreadManagementSendInput,
) {
  const input =
    request.context === undefined
      ? request
      : { ...request, context: yield* withOwnRecords(request.threadId, request.context) };
  const threads = yield* ThreadManagement.ThreadManagementService;
  const claimed = yield* AttachmentClaims.claimPendingAttachments(input);
  return yield* threads.sendToThread({ ...input, attachments: claimed.attachments }).pipe(
    Effect.tap((result) => releaseUnusedClaims(claimed.claimedPaths, result.message.attachments)),
    Effect.tapError((error) =>
      dispatchWasNotAccepted(error)
        ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
        : Effect.void,
    ),
  );
});

/**
 * Saves a scheduled task. A scheduled message's uploads are claimed into its thread now, because
 * an unclaimed upload is swept after a day and the message can wait longer than that.
 */
export const upsertScheduledTask = Effect.fn("ThreadMessageIntake.upsertScheduledTask")(function* (
  input: ScheduledTaskUpsertInput,
  options?: { readonly mayRunScripts: boolean },
) {
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
  const message = input.message;
  if (message === undefined) return yield* scheduledTasks.upsert(input, options);
  if (input.threadId == null) {
    return yield* new ScheduledTaskError({ message: "A scheduled message needs its thread." });
  }
  const threadId = input.threadId;
  const sanitizedContext =
    message.context === undefined ? undefined : yield* withOwnRecords(threadId, message.context);
  if (
    message.attachments.some(
      (attachment) => !AttachmentClaims.attachmentIsPendingUpload(attachment),
    )
  ) {
    return yield* new ScheduledTaskError({
      message: "Scheduled message attachments must be pending uploads.",
    });
  }
  if (message.attachments.length === 0) {
    return yield* scheduledTasks.upsert({
      ...input,
      message: {
        ...message,
        ...(sanitizedContext === undefined ? {} : { context: sanitizedContext }),
      },
    });
  }
  const claimed = yield* AttachmentClaims.claimPendingAttachments({
    threadId,
    attachments: message.attachments,
  }).pipe(Effect.mapError((cause) => new ScheduledTaskError({ message: cause.message, cause })));
  return yield* scheduledTasks
    .upsert({
      ...input,
      message: {
        ...message,
        attachments: claimed.attachments,
        ...(sanitizedContext === undefined
          ? {}
          : {
              context: remapComposerContextAttachments(
                sanitizedContext,
                message.attachments,
                claimed.attachments,
              ),
            }),
      },
    })
    .pipe(
      Effect.tap((result) =>
        releaseUnusedClaims(claimed.claimedPaths, result.task.message?.attachments ?? []),
      ),
      Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)),
    );
});

/**
 * A launch as a client or agent asks for it: it may name an Xwing environment, never a resolved
 * binding, so the checkout always comes from this host's Xwing.
 */
type WithoutPlace<Input> = Input extends unknown
  ? Omit<Input, "workspaceStrategy" | "developmentEnvironment">
  : never;
export type ThreadLaunchRequest = WithoutPlace<ThreadLaunch.ThreadLaunchInput> & {
  readonly workspaceStrategy:
    | ThreadLaunch.ThreadLaunchWorkspaceStrategy
    | { readonly type: "xwing_environment"; readonly xwingEnvironmentId: string };
};

export const launchThread = Effect.fn("ThreadMessageIntake.launchThread")(function* (
  incoming: ThreadLaunchRequest,
) {
  const request: ThreadLaunchRequest =
    incoming.initialMessage?.context === undefined
      ? incoming
      : ({
          ...incoming,
          initialMessage: {
            ...incoming.initialMessage,
            context: yield* withOwnRecords(incoming.threadId, incoming.initialMessage.context),
          },
        } as ThreadLaunchRequest);
  const requested = request.workspaceStrategy;
  // Under `worktreeProvider: "xwing"` an isolated launch gets an Xwing environment of its own.
  const prepared =
    requested.type === "worktree" &&
    (yield* ServerSettings.ServerSettingsService.pipe(Effect.flatMap(readWorktreeProvider))) ===
      "xwing"
      ? yield* AttachmentClaims.validateAttachmentLimits(
          request.initialMessage?.attachments ?? [],
        ).pipe(
          Effect.andThen(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle),
          Effect.flatMap((lifecycle) =>
            lifecycle.prepareLaunch({
              projectId: request.projectId,
              launchKey: request.threadId ?? request.commandId,
              title: request.title,
              branch: requested.branch,
              baseRef: requested.baseRef,
              startFromOrigin: requested.startFromOrigin === true,
            }),
          ),
        )
      : null;
  const strategy =
    prepared === null
      ? requested
      : { type: "xwing_environment" as const, xwingEnvironmentId: prepared.xwingEnvironmentId };
  const launch = launchInEnvironment(request, strategy);
  if (prepared === null || !prepared.created) return yield* launch;
  const lifecycle = yield* DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle;
  return yield* launch.pipe(
    Effect.tapError((error) =>
      launchWasNotAccepted(error)
        ? lifecycle.discardLaunch({
            xwingEnvironmentId: prepared.xwingEnvironmentId,
            holdThreadId: request.threadId ?? request.commandId,
            newBranch: prepared.newBranch,
          })
        : Effect.void,
    ),
  );
});

const launchInEnvironment = Effect.fnUntraced(function* (
  request: ThreadLaunchRequest,
  strategy: ThreadLaunchRequest["workspaceStrategy"],
) {
  const input: ThreadLaunch.ThreadLaunchInput =
    strategy.type === "xwing_environment"
      ? {
          ...request,
          ...(yield* DevelopmentEnvironments.DevelopmentEnvironments.pipe(
            Effect.flatMap((environments) =>
              environments.resolveLaunchWorkspace({
                projectId: request.projectId,
                xwingEnvironmentId: strategy.xwingEnvironmentId,
              }),
            ),
          )),
        }
      : { ...request, workspaceStrategy: strategy };
  const launch = launchResolved(input);
  if (input.developmentEnvironment === undefined) return yield* launch;
  const environments = yield* DevelopmentEnvironments.DevelopmentEnvironments;
  return yield* environments.bindLaunch(
    {
      xwingEnvironmentId: input.developmentEnvironment.xwingEnvironmentId,
      threadId: request.threadId,
      commandId: request.commandId,
      title: request.title,
    },
    launch,
  );
});

// The caller's ThreadMessageIntake.launchThread span already covers this.
const launchResolved = Effect.fnUntraced(function* (input: ThreadLaunch.ThreadLaunchInput) {
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const context = input.initialMessage?.context;
  const record = (result: ThreadLaunch.ThreadLaunchResult) =>
    context?.trackedAsk || context?.discussAnswers?.length
      ? recordTrackedMessages(result.projection.thread.id, result.projection.messages).pipe(
          Effect.mapError(
            (cause) =>
              new ThreadLaunch.ThreadLaunchError({
                operation: "dispatch-message",
                commandId: input.commandId,
                projectId: input.projectId,
                threadId: result.projection.thread.id,
                cause,
              }),
          ),
        )
      : Effect.void;
  yield* AttachmentClaims.validateAttachmentLimits(input.initialMessage?.attachments ?? []);
  yield* AttachmentClaims.refuseForeignAttachments(
    input.threadId,
    input.initialMessage?.attachments ?? [],
  );
  if (!input.initialMessage?.attachments.some(AttachmentClaims.attachmentIsPendingUpload)) {
    return yield* launches.launch(input).pipe(Effect.tap(record));
  }
  if (input.threadId === undefined) {
    return yield* new AttachmentClaims.AttachmentClaimError({
      message: "Uploaded attachments need a thread id at launch.",
    });
  }
  const claimed = yield* AttachmentClaims.claimPendingAttachments({
    threadId: input.threadId,
    attachments: input.initialMessage.attachments,
  });
  return yield* launches
    .launch({
      ...input,
      initialMessage: {
        ...input.initialMessage,
        attachments: claimed.attachments,
        ...(input.initialMessage.context
          ? {
              context: remapComposerContextAttachments(
                input.initialMessage.context,
                input.initialMessage.attachments,
                claimed.attachments,
              ),
            }
          : {}),
      },
    })
    .pipe(
      Effect.tap(record),
      Effect.tap((result) =>
        releaseUnusedClaims(
          claimed.claimedPaths,
          result.projection.messages.flatMap((message) => message.attachments),
        ),
      ),
      Effect.tapError((error) =>
        launchWasNotAccepted(error)
          ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
          : Effect.void,
      ),
    );
});

/** True when a launch failed before the server accepted it, so nothing it started is in use. */
function launchWasNotAccepted(error: {
  readonly _tag: string;
  readonly operation?: string;
  readonly cause?: unknown;
}): boolean {
  switch (error._tag) {
    case "AttachmentClaimError":
    case "ThreadManagementProviderInstanceDisabledError":
    case "ThreadLaunchWorktreeProviderError":
    case "DevelopmentEnvironmentCheckoutUnavailableError":
    case "DevelopmentEnvironmentProjectNotFoundError":
      return true;
    case "ThreadLaunchError": {
      // Project/receipt reads precede dispatch; create-thread errors can wrap post-message reads and prove nothing alone.
      const cause = error.cause;
      return (
        error.operation === "resolve-project" ||
        error.operation === "read-receipt" ||
        ((error.operation === "create-thread" || error.operation === "dispatch-message") &&
          (isOrchestratorError(cause) || isThreadManagementError(cause)) &&
          // Projection errors under create-thread can occur after the message commit.
          (error.operation !== "create-thread" || cause._tag !== "OrchestratorProjectionError") &&
          dispatchWasNotAccepted(cause))
      );
    }
    default:
      return false;
  }
}
