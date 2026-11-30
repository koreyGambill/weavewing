import {
  CommandId,
  EventId,
  isOrchestrationV2WorkActive,
  isProviderAvailable,
  OrchestratorMcpFailure,
  type OrchestrationV2AppThread,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2LinkOrigin,
  type OrchestrationV2ProjectedTurnItem,
  type ProjectId,
  type ProviderInteractionMode,
  ThreadHandoffImportResult,
  type ThreadHandoffImportInput,
  type ThreadHandoffInput,
  type ThreadHandoffResult,
  ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  resolveProjectProviderInstanceEnabled,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Tool from "effect/ai/Tool";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

const MAX_HISTORY_BYTES = 1024 * 1024;
const MAX_HISTORY_MESSAGES = 2000;

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The thread handoff could not be saved. Try again.",
  });

export class ThreadHandoff extends Context.Service<
  ThreadHandoff,
  {
    readonly move: (
      input: ThreadHandoffInput,
    ) => Effect.Effect<ThreadHandoffResult, OrchestratorMcpFailure>;
    readonly receive: (
      input: ThreadHandoffImportInput,
      source: OrchestrationV2LinkedSender,
      origin: OrchestrationV2LinkOrigin,
      interactionMode: ProviderInteractionMode,
    ) => Effect.Effect<{ readonly threadId: ThreadId }, OrchestratorMcpFailure>;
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

function importIdentity(input: ThreadHandoffImportInput, source: OrchestrationV2LinkedSender) {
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

function historyFits(messages: ThreadHandoffImportInput["messages"]) {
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
    input: ThreadHandoffInput,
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
    const matches: ProjectId[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: Tool.Success<typeof list> = yield* peer.call({
        environmentId: input.destination,
        tool: list.name,
        arguments: { cursor, limit: 100 },
        limits: { runtimeMode: "approval-required", interactionMode: "plan" },
        success: list.successSchema,
      });
      matches.push(
        ...page.projects
          .filter((project) => project.repositoryIdentity?.canonicalKey === key)
          .map((project) => project.id),
      );
      cursor = page.nextCursor;
    }
    if (matches.length === 1 && matches[0] !== undefined) return matches[0];
    return yield* refused(
      matches.length === 0
        ? "Add this repository as a project on the other machine, then try again."
        : "Several projects on the other machine match this repository. Specify a destination project with t3_thread_transfer.",
    );
  });

  const move = Effect.fn("ThreadHandoff.move")(function* (input: ThreadHandoffInput) {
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
        const { snapshotSequence, projection } = yield* threads
          .getThreadSnapshot(input.threadId)
          .pipe(Effect.mapError(unavailable));
        const { thread } = projection;
        if (thread.deletedAt !== null) return yield* refused("The source thread was deleted.");
        if (thread.archivedAt !== null) {
          if (thread.continuedOn?.environmentId === input.destination) {
            return { ...thread.continuedOn, sourceArchived: true };
          }
          return yield* refused("Restore this thread before continuing it on another machine.");
        }
        if (
          (thread.lineage.parentThreadId !== null &&
            thread.lineage.relationshipToParent !== "fork") ||
          Orchestrator.threadHasUnfinishedWork(projection) ||
          projection.subagents.some((task) => isOrchestrationV2WorkActive(task.status)) ||
          projection.providerThreads.some(
            ({ pendingBackgroundTasks }) => pendingBackgroundTasks?.length,
          )
        ) {
          return yield* refused(
            "Wait for the thread and its background work to finish before continuing it elsewhere.",
          );
        }

        const messages = historyMessages(projection.visibleTurnItems);
        if (!historyFits(messages))
          return yield* refused("This conversation is too large to hand off.");
        const projectId = yield* destinationProject(input, thread.projectId);
        const landed = yield* peer.call({
          environmentId: input.destination,
          tool: "t3_thread_import",
          arguments: { projectId, title: thread.title, messages },
          limits: { runtimeMode: "approval-required", interactionMode: thread.interactionMode },
          sender: { environmentId: here, threadId: thread.id, title: thread.title },
          success: ThreadHandoffImportResult,
        });
        const target = {
          environmentId: input.destination,
          threadId: landed.threadId,
          title: thread.title,
          environmentLabel: link.value.label,
        };
        const archived = yield* threads
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make(
              `thread-handoff:${thread.id}:${snapshotSequence}:${landed.threadId}`,
            ),
            threadId: thread.id,
            handoff: { snapshotSequence, target },
          })
          .pipe(Effect.result);
        return {
          environmentId: target.environmentId,
          threadId: target.threadId,
          sourceArchived: archived._tag === "Success",
          environmentLabel: target.environmentLabel,
        };
      }),
    );
  });

  const receive = Effect.fn("ThreadHandoff.receive")(function* (
    input: ThreadHandoffImportInput,
    source: OrchestrationV2LinkedSender,
    origin: OrchestrationV2LinkOrigin,
    interactionMode: ProviderInteractionMode,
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
    const threadId = ThreadId.make(`thread:handoff:${Hex.encode(hash)}`);
    return yield* locks.withLock(
      threadId,
      Effect.gen(function* () {
        const existing = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
        if (existing !== null) {
          return existing.deletedAt === null && existing.linkOrigin?.sessionId === origin.sessionId
            ? { threadId }
            : yield* refused(
                "This conversation was already imported and is unavailable to this link.",
              );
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
        const provider = providers.find(
          (candidate) => candidate.instanceId === selection?.instanceId,
        );
        if (
          selection === null ||
          !provider?.enabled ||
          !provider.installed ||
          !isProviderAvailable(provider) ||
          provider.auth.status === "unauthenticated" ||
          (provider.supportedRuntimeModes?.length &&
            !provider.supportedRuntimeModes.includes("approval-required")) ||
          !resolveProjectProviderInstanceEnabled(
            currentSettings,
            input.projectId,
            selection.instanceId,
          )
        ) {
          return yield* refused("Set an available default provider for the destination project.");
        }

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
        return { threadId };
      }),
    );
  });

  return ThreadHandoff.of({ move, receive });
});

export const layer = Layer.effect(ThreadHandoff, make);
