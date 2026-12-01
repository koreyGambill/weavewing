import {
  CommandId,
  type EnvironmentId,
  EventId,
  isProviderAvailable,
  OrchestratorMcpFailure,
  type OrchestrationV2AppThread,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2LinkOrigin,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type ProjectId,
  type ProviderInteractionMode,
  resolveProjectProviderInstanceEnabled,
  ThreadHandoffAcceptance,
  ThreadTransferTarget,
  type ThreadHandoffConversation,
  type OrchestrationV2ThreadTransferCommand,
  ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  threadStopExpectation,
  threadHasHeldQueuedRun,
  threadUnchangedSince,
  threadWorkInFlight,
} from "../orchestration-v2/threadWork.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { listMatchingLinkedProjects } from "./linkedProjects.ts";

const MAX_HISTORY_BYTES = 1024 * 1024;
const MAX_HISTORY_MESSAGES = 2000;
const STOP_SETTLE_WAIT = "10 seconds";
const STOP_REASON = "Stopped to continue on another machine";
const STOP_PROGRESS_EVENTS: ReadonlySet<string> = new Set([
  "run.updated",
  "runtime-request.updated",
  "subagent.updated",
  "provider-thread.updated",
  "thread.deleted",
]);

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The thread handoff could not be saved. Try again.",
  });
const stopFailed = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The thread did not stop, so it stays here. Try again.",
  });
const superseded = () =>
  refused("A new turn started on this thread, so it was not force stopped. Try again.");
const queuedWork = () =>
  refused("Send or remove this thread's queued message first, then try again.");
const changedDuringCheck = () =>
  refused(
    "The thread changed while the other machine was checking it, so it was not stopped. Try again.",
  );
const BUSY_MESSAGE =
  "Wait for the thread and its background work to finish before continuing it elsewhere.";

type TransferDestination = Pick<
  OrchestrationV2ThreadTransferCommand,
  "threadId" | "destination" | "projectId" | "stopFirst"
>;
type IncomingConversation = ThreadHandoffConversation & { readonly projectId: ProjectId };

export class ThreadHandoff extends Context.Service<
  ThreadHandoff,
  {
    readonly move: (
      input: TransferDestination,
    ) => Effect.Effect<typeof ThreadTransferTarget.Type, OrchestratorMcpFailure>;
    readonly receive: (
      input: IncomingConversation,
      source: OrchestrationV2LinkedSender,
      origin: OrchestrationV2LinkOrigin,
      interactionMode: ProviderInteractionMode,
    ) => Effect.Effect<typeof ThreadTransferTarget.Type, OrchestratorMcpFailure>;
    /** Runs every check `receive` does, without importing anything. */
    readonly check: (
      input: IncomingConversation,
      source: OrchestrationV2LinkedSender,
      origin: OrchestrationV2LinkOrigin,
    ) => Effect.Effect<typeof ThreadHandoffAcceptance.Type, OrchestratorMcpFailure>;
  }
>()("t3/peer/ThreadHandoff") {}

function historyMessages(items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) {
  return items.flatMap(({ item }) =>
    item.type === "user_message" || item.type === "assistant_message"
      ? [
          {
            role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
            text: item.text,
            createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
          },
        ]
      : [],
  );
}

function importIdentity(input: IncomingConversation, source: OrchestrationV2LinkedSender) {
  return new TextEncoder().encode(
    JSON.stringify([
      source.environmentId,
      source.threadId,
      input.projectId,
      input.title,
      input.messages,
    ]),
  );
}

function isChildThread(thread: OrchestrationV2AppThread) {
  return thread.lineage.parentThreadId !== null && thread.lineage.relationshipToParent !== "fork";
}

/** A run Stop held stays queued, so waiting cannot clear it; a wake Stop cancels still counts. */
function hasWorkStopCanEnd(projection: OrchestrationV2ThreadProjection) {
  return threadWorkInFlight({
    ...projection,
    runs: projection.runs.filter((run) => !(run.status === "queued" && run.queueHeld === true)),
  });
}

/** A recovered question outlives its run; neither Stop nor Force stop ends it. */
function questionsStopLeaves(projection: OrchestrationV2ThreadProjection) {
  return projection.runtimeRequests.filter(
    (request) =>
      request.status === "pending" &&
      request.kind === "user_input" &&
      request.responseCapability.type === "message",
  );
}

function historyFits(messages: IncomingConversation["messages"]) {
  return (
    messages.length <= MAX_HISTORY_MESSAGES &&
    Buffer.byteLength(JSON.stringify(messages)) <= MAX_HISTORY_BYTES
  );
}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const links = yield* PeerLinks.PeerLinks;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const digest = yield* Digest.Digest;
  const locks = yield* KeyedLock.make<ThreadId>();

  const destinationProject = Effect.fn("ThreadHandoff.destinationProject")(function* (
    input: TransferDestination,
    projectId: ProjectId,
  ) {
    if (input.projectId !== undefined) return input.projectId;
    const here = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
    const key = Option.isNone(here)
      ? undefined
      : (yield* repositoryIdentities.resolve(here.value.workspaceRoot))?.canonicalKey;
    if (key === undefined) {
      return yield* refused("This project has no repository to match on the other machine.");
    }
    const { t3_project_list: list } = ProjectToolkit.tools;
    const matches = yield* listMatchingLinkedProjects(key, (cursor) =>
      peer.call({
        environmentId: input.destination,
        tool: list.name,
        arguments: { cursor, limit: 100 },
        limits: { runtimeMode: "approval-required", interactionMode: "plan" },
        success: list.successSchema,
      }),
    );
    const [match] = matches;
    if (matches.length === 1 && match) return match.id;
    return yield* refused(
      matches.length === 0
        ? "Add this repository as a project on the other machine, then try again."
        : "Several projects on the other machine match this repository. Specify a destination project with t3_thread_transfer.",
    );
  });

  const snapshotOf = (threadId: ThreadId) =>
    threads.getThreadSnapshot(threadId).pipe(Effect.mapError(unavailable));

  /** The first snapshot, from now or after a later event, with no work Stop can still end. */
  const awaitStopped = Effect.fn("ThreadHandoff.awaitStopped")(function* (
    threadId: ThreadId,
    afterSequence: number,
  ) {
    const changes = sink.stream({ threadId, afterSequence }).pipe(
      Stream.filter(({ event }) => STOP_PROGRESS_EVENTS.has(event.type)),
      Stream.mapError(unavailable),
    );
    const stopped = yield* Stream.concat(Stream.succeed(undefined), changes).pipe(
      Stream.mapEffect(() => snapshotOf(threadId)),
      Stream.filter(
        ({ projection }) => projection.thread.deletedAt !== null || !hasWorkStopCanEnd(projection),
      ),
      Stream.runHead,
      Effect.timeoutOption(STOP_SETTLE_WAIT),
    );
    return Option.flatten(stopped);
  });

  const stopForHandoff = Effect.fn("ThreadHandoff.stopForHandoff")(function* (
    projection: OrchestrationV2ThreadProjection,
    snapshotSequence: number,
  ) {
    const threadId = projection.thread.id;
    const stopped = ThreadManagement.forceStopTarget(projection);
    // Taken before the other machine's check; Stop refuses if the thread moved on since.
    const expected = threadStopExpectation(projection);
    const stopFrom = yield* sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable));
    const stop = yield* threads
      .dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`thread-handoff-stop:${threadId}:${snapshotSequence}`),
        threadId,
        reason: STOP_REASON,
        onlyIfUnchanged: expected,
      })
      .pipe(Effect.result);
    if (stop._tag === "Failure") {
      const { projection: current } = yield* snapshotOf(threadId);
      if (threadHasHeldQueuedRun(current)) return yield* queuedWork();
      return yield* threadUnchangedSince(current, expected) ? stopFailed() : changedDuringCheck();
    }
    for (const request of questionsStopLeaves(projection)) {
      // One the user answered meanwhile is gone; the re-check below sees any that remains.
      yield* threads
        .dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`thread-handoff-dismiss:${threadId}:${request.id}`),
          threadId,
          requestId: request.id,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("thread-handoff.question-dismiss-failed", {
              threadId,
              requestId: request.id,
              error,
            }),
          ),
        );
    }
    const settled = yield* awaitStopped(threadId, stopFrom);
    if (Option.isSome(settled)) return settled.value;
    // Force stop only the turn Stop targeted, never one that started since.
    const current = yield* snapshotOf(threadId);
    if (ThreadManagement.forceStopTarget(current.projection)?.id !== stopped?.id)
      return yield* superseded();
    const forceFrom = yield* sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable));
    yield* threads
      .forceStopThread({ threadId, ...(stopped && { runId: stopped.id }) })
      .pipe(
        Effect.mapError((error) => (error.reason === "superseded" ? superseded() : stopFailed())),
      );
    const forced = yield* awaitStopped(threadId, forceFrom);
    if (Option.isSome(forced)) return forced.value;
    return yield* stopFailed();
  });

  const receiverCall = (input: {
    readonly destination: EnvironmentId;
    readonly here: EnvironmentId;
    readonly projectId: ProjectId;
    readonly thread: OrchestrationV2AppThread;
    readonly messages: IncomingConversation["messages"];
  }) =>
    ({
      environmentId: input.destination,
      limits: { runtimeMode: "approval-required", interactionMode: input.thread.interactionMode },
      sender: { environmentId: input.here, threadId: input.thread.id, title: input.thread.title },
      conversation: {
        projectId: input.projectId,
        conversation: { title: input.thread.title, messages: input.messages },
      },
    }) as const;

  const move = Effect.fn("ThreadHandoff.move")(function* (input: TransferDestination) {
    return yield* locks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const here = yield* environment.getEnvironmentId;
        if (!(yield* links.enabled) || input.destination === here) {
          return yield* refused("Choose another linked environment.");
        }
        const link = yield* links.get(input.destination).pipe(Effect.mapError(unavailable));
        if (Option.isNone(link) || link.value.access === "read-only") {
          return yield* refused("The destination needs a link with write access.");
        }
        yield* threads.ensureLegacyTranscript(input.threadId).pipe(Effect.mapError(unavailable));
        const byteFloor = yield* orchestrator
          .getTranscriptByteFloor(input.threadId, MAX_HISTORY_BYTES)
          .pipe(Effect.mapError(unavailable));
        if (byteFloor > MAX_HISTORY_BYTES) {
          return yield* refused("This conversation is too large to hand off.");
        }
        let { snapshotSequence, projection } = yield* snapshotOf(input.threadId);
        let projectId: ProjectId | undefined;
        const stoppingMessages = historyMessages(projection.visibleTurnItems);
        const stoppable =
          input.stopFirst === true &&
          projection.thread.deletedAt === null &&
          projection.thread.archivedAt === null &&
          !isChildThread(projection.thread) &&
          threadWorkInFlight(projection);
        // Stop holds a queued follow-up, and the guard below would then refuse it.
        if (stoppable && threadHasHeldQueuedRun(projection)) {
          return yield* queuedWork();
        }
        if (stoppable && historyFits(stoppingMessages)) {
          // Confirm the destination would take it first, so a refused handoff stops nothing.
          projectId = yield* destinationProject(input, projection.thread.projectId);
          const { conversation, ...receiver } = receiverCall({
            destination: input.destination,
            here,
            projectId,
            thread: projection.thread,
            messages: stoppingMessages,
          });
          yield* peer
            .call({
              ...receiver,
              tool: "t3_thread_handoff_check",
              arguments: conversation,
              success: ThreadHandoffAcceptance,
            })
            .pipe(
              Effect.mapError((failure) =>
                refused(
                  `The other machine did not accept this thread, so it was not stopped. ${failure.message}`,
                ),
              ),
            );
          ({ snapshotSequence, projection } = yield* stopForHandoff(projection, snapshotSequence));
        }
        const { thread } = projection;
        if (thread.deletedAt !== null) return yield* refused("The source thread was deleted.");
        if (thread.archivedAt !== null) {
          if (thread.continuedOn?.environmentId === input.destination) {
            return {
              sequence: snapshotSequence,
              targetThreadId: thread.continuedOn.threadId,
              continuation: { ...thread.continuedOn, sourceArchived: true },
            };
          }
          return yield* refused("Restore this thread before continuing it on another machine.");
        }
        if (isChildThread(thread) || threadWorkInFlight(projection)) {
          return yield* refused(BUSY_MESSAGE);
        }

        const messages = historyMessages(projection.visibleTurnItems);
        if (!historyFits(messages))
          return yield* refused("This conversation is too large to hand off.");
        projectId ??= yield* destinationProject(input, thread.projectId);
        const { conversation, ...receiver } = receiverCall({
          destination: input.destination,
          here,
          projectId,
          thread,
          messages,
        });
        const landed = yield* peer.call({
          ...receiver,
          tool: "t3_thread_transfer",
          arguments: { action: "handoff", ...conversation },
          success: ThreadTransferTarget,
        });
        const target = {
          environmentId: input.destination,
          threadId: landed.targetThreadId,
          title: thread.title,
          environmentLabel: link.value.label,
        };
        const archived = yield* threads
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make(
              `thread-handoff:${thread.id}:${snapshotSequence}:${input.destination}:${landed.targetThreadId}`,
            ),
            threadId: thread.id,
            handoff: { snapshotSequence, target },
          })
          .pipe(Effect.result);
        return {
          sequence: archived._tag === "Success" ? archived.success.sequence : snapshotSequence,
          targetThreadId: target.threadId,
          continuation: {
            environmentId: target.environmentId,
            threadId: target.threadId,
            sourceArchived: archived._tag === "Success",
            environmentLabel: target.environmentLabel,
          },
        };
      }),
    );
  });

  /** The thread an incoming conversation imports as, once its shape is acceptable. */
  const incomingThreadId = Effect.fn("ThreadHandoff.incomingThreadId")(function* (
    input: IncomingConversation,
    source: OrchestrationV2LinkedSender,
  ) {
    if (source.environmentId === (yield* environment.getEnvironmentId)) {
      return yield* refused("The source must be another environment.");
    }
    if (input.messages.some((message) => Option.isNone(DateTime.make(message.createdAt)))) {
      return yield* refused("Each imported message needs a valid timestamp.");
    }
    if (!historyFits(input.messages))
      return yield* refused("This conversation is too large to hand off.");
    const hash = yield* digest
      .digest(Digest.sha256, importIdentity(input, source))
      .pipe(Effect.mapError(unavailable));
    return ThreadId.make(`thread:handoff:${Hex.encode(hash)}`);
  });

  /** Whether this link already imported the conversation, or the model a new import uses. */
  const admit = Effect.fn("ThreadHandoff.admit")(function* (
    input: IncomingConversation,
    threadId: ThreadId,
    origin: OrchestrationV2LinkOrigin,
  ) {
    const existing = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (existing !== null) {
      if (existing.deletedAt !== null || existing.linkOrigin?.sessionId !== origin.sessionId) {
        return yield* refused(
          "This conversation was already imported and is unavailable to this link.",
        );
      }
      return { imported: true } as const;
    }
    const project = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
    if (
      Option.isNone(project) ||
      project.value.archivedAt != null ||
      project.value.deletedAt !== null
    ) {
      return yield* refused("The destination project is unavailable.");
    }
    const currentSettings = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const { settings: defaults } = resolveProjectSettings(
      currentSettings,
      input.projectId,
      project.value,
    );
    const selection = defaults.defaultModelSelection;
    const providers = yield* registry.getProviders;
    const provider = providers.find((candidate) => candidate.instanceId === selection?.instanceId);
    if (
      selection === null ||
      !provider?.enabled ||
      !provider.installed ||
      !isProviderAvailable(provider) ||
      provider.auth.status === "unauthenticated" ||
      (provider.supportedRuntimeModes?.length &&
        !provider.supportedRuntimeModes.includes("approval-required")) ||
      !resolveProjectProviderInstanceEnabled(currentSettings, input.projectId, selection.instanceId)
    ) {
      return yield* refused("Set an available default provider for the destination project.");
    }
    return { imported: false, selection } as const;
  });

  const check = Effect.fn("ThreadHandoff.check")(function* (
    input: IncomingConversation,
    source: OrchestrationV2LinkedSender,
    origin: OrchestrationV2LinkOrigin,
  ) {
    yield* admit(input, yield* incomingThreadId(input, source), origin);
    return { accepted: true } as const;
  });

  const receive = Effect.fn("ThreadHandoff.receive")(function* (
    input: IncomingConversation,
    source: OrchestrationV2LinkedSender,
    origin: OrchestrationV2LinkOrigin,
    interactionMode: ProviderInteractionMode,
  ) {
    const threadId = yield* incomingThreadId(input, source);
    return yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        const admitted = yield* admit(input, threadId, origin);
        if (admitted.imported) {
          return {
            targetThreadId: threadId,
            sequence: yield* sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable)),
          };
        }
        const { selection } = admitted;
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          id: threadId,
          projectId: input.projectId,
          title: input.title,
          providerInstanceId: selection.instanceId,
          modelSelection: { instanceId: selection.instanceId, model: selection.model },
          runtimeMode: "approval-required",
          interactionMode,
          branch: null,
          worktreePath: null,
          linkedPullRequest: null,
          branchPullRequest: null,
          activeProviderThreadId: null,
          historyOrigin: "v1_import",
          linkOrigin: origin,
          continuedFrom: { ...source, title: input.title, environmentLabel: origin.label },
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "server",
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          unsettledAt: null,
          snoozedUntil: null,
          snoozedAt: null,
          pinnedAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        yield* sink
          .write({
            events: [
              {
                id: EventId.make(`thread-handoff:${threadId}:created`),
                type: "thread.created",
                threadId,
                providerInstanceId: selection.instanceId,
                occurredAt: now,
                payload: thread,
              },
              ...input.messages.flatMap((message, index) =>
                importedMessageEvents({ prefix: "thread-handoff", threadId, index, message }),
              ),
            ],
          })
          .pipe(Effect.mapError(unavailable));
        return {
          targetThreadId: threadId,
          sequence: yield* sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable)),
        };
      }),
    );
  });

  return ThreadHandoff.of({ move, receive, check });
});

export const layer = Layer.effect(ThreadHandoff, make);
