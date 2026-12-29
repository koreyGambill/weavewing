import {
  CommandId,
  OrchestratorMcpFailure,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type ThreadMetadataMcpAction,
  type ThreadMetadataMcpUpdateInput,
  type ThreadMetadataMcpUpdateResult,
  ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { threadNotFound } from "./threadAccess.ts";

export class ThreadMetadataMcpService extends Context.Service<
  ThreadMetadataMcpService,
  {
    readonly update: (
      scope: McpInvocationScope,
      input: ThreadMetadataMcpUpdateInput,
    ) => Effect.Effect<ThreadMetadataMcpUpdateResult, OrchestratorMcpFailure>;
  }
>()("weave/mcp/ThreadMetadataMcpService") {}

function failure(code: OrchestratorMcpFailure["code"], message: string): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code, message });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stablePart(value: string): string {
  return encodeURIComponent(value);
}

function commandId(input: {
  readonly scope: McpInvocationScope;
  readonly threadId: ThreadId;
  readonly action: ThreadMetadataMcpAction;
  readonly requestKey: string;
  /** As the agent wrote it, so a request id reused for another label is another request. */
  readonly label: string | undefined;
}): CommandId {
  return CommandId.make(
    [
      "command",
      "mcp",
      stablePart(input.scope.requestNamespace),
      "thread-update",
      stablePart(input.threadId),
      stablePart(input.action),
      stablePart(input.requestKey),
      ...(input.label === undefined ? [] : [stablePart(input.label)]),
    ].join(":"),
  );
}

function metadataCommand(input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly update: ThreadMetadataMcpUpdateInput;
  readonly label: string | undefined;
  readonly byAgent: { readonly threadId?: ThreadId };
}): Extract<
  OrchestrationV2Command,
  { readonly type: "thread.metadata.update" | "thread.tag.set" }
> {
  switch (input.update.action) {
    case "rename":
      return {
        type: "thread.metadata.update",
        commandId: input.commandId,
        threadId: input.threadId,
        title: input.update.title!,
      };
    case "regenerate_title":
      return {
        type: "thread.metadata.update",
        commandId: input.commandId,
        threadId: input.threadId,
        regenerateTitle: true,
      };
    case "add_label":
    case "remove_label":
      return {
        type: "thread.tag.set",
        commandId: input.commandId,
        threadId: input.threadId,
        tag: input.label!,
        tagged: input.update.action === "add_label",
        byAgent: input.byAgent,
      };
  }
}

/** A thread's labels with who applied each. */
export const threadLabels = (thread: Pick<OrchestrationV2AppThread, "tags" | "agentTags">) =>
  (thread.tags ?? []).map((label) => {
    const applied = thread.agentTags?.find(({ tag }) => tag === label);
    return {
      label,
      addedBy: applied === undefined ? ("user" as const) : ("agent" as const),
      ...(applied?.threadId === undefined ? {} : { threadId: applied.threadId }),
    };
  });

/** Letter case and inner spacing do not make another label. */
const labelKey = (label: string) => label.toLowerCase().replace(/[\s_-]+/gu, " ");
const LISTED_LABELS = 50;

function resultFromThread(input: {
  readonly action: ThreadMetadataMcpAction;
  readonly commandId: CommandId;
  readonly sequence: number;
  readonly thread: Pick<
    OrchestrationV2AppThread,
    "id" | "title" | "titleRegeneration" | "linkedPullRequest" | "updatedAt" | "tags" | "agentTags"
  >;
}): ThreadMetadataMcpUpdateResult {
  return {
    threadId: input.thread.id,
    action: input.action,
    commandId: input.commandId,
    sequence: input.sequence,
    title: input.thread.title,
    titleRegeneration:
      input.thread.titleRegeneration === undefined || input.thread.titleRegeneration === null
        ? null
        : {
            requestId: input.thread.titleRegeneration.requestId,
            startedAt: DateTime.formatIso(input.thread.titleRegeneration.startedAt),
          },
    linkedPullRequest: input.thread.linkedPullRequest ?? null,
    labels: threadLabels(input.thread),
    updatedAt: DateTime.formatIso(input.thread.updatedAt),
  };
}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;

  // One agent's label is saved before the next is looked up, so two spellings never become two labels.
  const labeling = yield* Semaphore.make(1);

  /** The label to save: the thread's own spelling of it, else the one most in use, else a new one. */
  const resolveLabel = Effect.fn("ThreadMetadataMcpService.resolveLabel")(function* (
    threadId: ThreadId,
    { action, label, newLabel }: ThreadMetadataMcpUpdateInput,
  ) {
    if (label === undefined) return undefined;
    const readFailure = Effect.mapError((error: unknown) =>
      failure("orchestration_error", errorMessage(error)),
    );
    const key = labelKey(label);
    const spelledIn = (labels: ReadonlyArray<string>) =>
      labels.includes(label) ? label : labels.find((candidate) => labelKey(candidate) === key);
    const own = spelledIn(
      (yield* readFailure(threadManagement.getThreadShell(threadId)))?.tags ?? [],
    );
    if (own !== undefined || action === "remove_label") return own ?? label;
    const inUse = yield* readFailure(threadManagement.listThreadLabels);
    const known = spelledIn(inUse);
    if (known !== undefined || newLabel === true) return known ?? label;
    const listed = inUse.slice(0, LISTED_LABELS).map((candidate) => `"${candidate}"`);
    return yield* failure(
      "invalid_request",
      `No thread has the label "${label}" yet. ${
        listed.length === 0
          ? "There are no labels so far."
          : `Labels in use: ${listed.join(", ")}. Use one of these if it fits.`
      } To make a new label, repeat the call with newLabel true.`,
    );
  });

  const update = Effect.fn("ThreadMetadataMcpService.update")(function* (
    scope: McpInvocationScope,
    input: ThreadMetadataMcpUpdateInput,
  ) {
    if (!scope.capabilities.has("orchestration")) {
      return yield* failure(
        "capability_denied",
        "This MCP credential does not grant orchestration capabilities.",
      );
    }

    const threadId = input.threadId ?? scope.thread?.threadId;
    if (threadId === undefined) {
      return yield* failure(
        "target_required",
        "Pass threadId: this MCP client is not running inside a Weave thread.",
      );
    }
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to locate thread ${threadId}: ${errorMessage(error)}`,
          ),
        ),
      );
    if (shell === null || shell.deletedAt !== null) {
      return yield* threadNotFound(
        threadManagement,
        scope,
        threadId,
        `Thread ${threadId} was not found.`,
      );
    }
    const requestKey =
      input.clientRequestId === undefined ? yield* random.uuidV4() : input.clientRequestId;
    const updateCommandId = commandId({
      scope,
      threadId,
      action: input.action,
      requestKey,
      label: input.label,
    });
    const run = Effect.gen(function* () {
      // A repeated request gets its first answer, whatever became of the label since.
      const repeated =
        input.clientRequestId !== undefined &&
        (yield* threadManagement.hasReceipt(updateCommandId));
      const label = repeated ? input.label : yield* resolveLabel(threadId, input);
      return yield* threadManagement
        .dispatch(
          metadataCommand({
            commandId: updateCommandId,
            threadId,
            update: input,
            label,
            byAgent: scope.thread === undefined ? {} : { threadId: scope.thread.threadId },
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            failure(
              "orchestration_error",
              `Unable to ${input.action} for thread ${threadId}: ${errorMessage(error)}`,
            ),
          ),
        );
    });
    if (input.label !== undefined) {
      // Imports an old thread's transcript, if it still has to be, before other agents' labels wait.
      yield* threadManagement
        .getThreadRecords(threadId, [])
        .pipe(Effect.mapError((error) => failure("orchestration_error", errorMessage(error))));
    }
    const dispatched = yield* input.label === undefined ? run : labeling.withPermits(1)(run);
    const metadataEvent = dispatched.storedEvents.find(
      ({ event }) =>
        event.type === "thread.metadata-updated" || event.type === "thread.tags-updated",
    );
    // Retries may find stored events compacted away; answer from the projection.
    const thread =
      metadataEvent?.event.type === "thread.metadata-updated" ||
      metadataEvent?.event.type === "thread.tags-updated"
        ? metadataEvent.event.payload
        : yield* threadManagement
            .getThreadShell(threadId)
            .pipe(Effect.mapError((error) => failure("orchestration_error", errorMessage(error))));
    if (thread === null) {
      return yield* failure(
        "orchestration_error",
        `Thread ${threadId} metadata update completed without a resultant state.`,
      );
    }
    return resultFromThread({
      action: input.action,
      commandId: updateCommandId,
      sequence: dispatched.sequence,
      thread,
    });
  });

  return ThreadMetadataMcpService.of({ update });
});

export const layer: Layer.Layer<
  ThreadMetadataMcpService,
  never,
  SecureRandom.SecureRandom | ThreadManagementService.ThreadManagementService
> = Layer.effect(ThreadMetadataMcpService, make);
