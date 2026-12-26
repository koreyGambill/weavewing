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
    // An existing label's own spelling wins, so agents do not add near duplicates.
    let label = input.label;
    if (label !== undefined && input.action === "remove_label") {
      const key = labelKey(label);
      const tags = shell.tags ?? [];
      label = tags.includes(label) ? label : (tags.find((tag) => labelKey(tag) === key) ?? label);
    } else if (label !== undefined) {
      const { threads } = yield* threadManagement
        .getShellSnapshot()
        .pipe(Effect.mapError((error) => failure("orchestration_error", errorMessage(error))));
      const key = labelKey(label);
      const uses = new Map<string, number>();
      for (const tag of [...(shell.tags ?? []), ...threads.flatMap(({ tags }) => tags ?? [])])
        uses.set(tag, (uses.get(tag) ?? 0) + 1);
      const existing = [...uses.keys()].toSorted((a, b) => uses.get(b)! - uses.get(a)!);
      const match = uses.has(label) ? label : existing.find((tag) => labelKey(tag) === key);
      if (match === undefined && input.newLabel !== true) {
        const listed = existing.slice(0, LISTED_LABELS).map((tag) => `"${tag}"`);
        return yield* failure(
          "invalid_request",
          `No thread has the label "${label}" yet. ${
            listed.length === 0
              ? "There are no labels so far."
              : `Labels in use: ${listed.join(", ")}. Use one of these if it fits.`
          } To make a new label, repeat the call with newLabel true.`,
        );
      }
      label = match ?? label;
    }
    const requestKey =
      input.clientRequestId === undefined ? yield* random.uuidV4() : input.clientRequestId;
    const updateCommandId = commandId({
      scope,
      threadId,
      action: input.action,
      requestKey,
    });
    const dispatched = yield* threadManagement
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
