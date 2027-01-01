import {
  CommandId,
  isCompactionCommandMessage,
  OrchestrationV2PrepareSummaryHandoffError,
  type OrchestrationV2RpcSchemas,
  type MessageId,
  type ThreadId,
} from "@weave/contracts";
import { withAgentFileNames } from "@weave/shared/composerContextReferences";
import { blockQuote, fittingEnd } from "@weave/provider-core/server/quotedText";
import { senderLabel } from "@weave/provider-core/server/turnOriginText";
import * as NodeOS from "node:os";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveProjectSettings } from "@weave/shared/projectSettings";
import { settingsForThread } from "@weave/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { HANDOFF_SUMMARY_INPUT_LIMIT } from "@weave/provider-core/server/textGenerationPrompts";
import * as ThreadRecord from "../threadRecord/ThreadRecord.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import { GroupService } from "./groups/GroupService.ts";
import { briefContextMap, sourceGroupContext } from "../threadWorkspace/briefContextMap.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { incomingCardSummarySource, messageSummarySourceHash } from "./incomingCardSummary.ts";
import {
  renderSavedContextHandoff,
  type SavedContextInput,
  type SavedContextMessage,
} from "./savedContextHandoff.ts";

/** Attempts per UTC day, failures included; past it cards keep their first line until tomorrow. */
const DAILY_SUMMARY_LIMIT = 100;

export class MessageSummaryService extends Context.Service<
  MessageSummaryService,
  {
    readonly prepareHandoff: (
      input: typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.input.Type,
    ) => Effect.Effect<
      typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.output.Type,
      OrchestrationV2PrepareSummaryHandoffError
    >;
    readonly execute: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
    }) => Effect.Effect<void>;
  }
>()("weave/orchestration-v2/MessageSummaryService") {}

const make = Effect.fn("MessageSummaryService.make")(function* (dailyLimit: number) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const groups = yield* Effect.serviceOption(GroupService);
  const workspaces = yield* ThreadWorkspace.ThreadWorkspace;
  const threadRecord = yield* ThreadRecord.ThreadRecord;

  // Reserved before the call and never released, so a restart or replay cannot pay twice.
  const reserveAttempt = Effect.fn("MessageSummaryService.reserveAttempt")(function* (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  }) {
    const now = yield* DateTime.now;
    const day = DateTime.formatIsoDateUtc(now);
    const reserved = yield* sql`
      INSERT INTO message_summary_attempts (thread_id, message_id, day, attempted_at)
      SELECT ${input.threadId}, ${input.messageId}, ${day}, ${DateTime.formatIso(now)}
      WHERE (SELECT COUNT(*) FROM message_summary_attempts WHERE day = ${day}) < ${dailyLimit}
      ON CONFLICT DO NOTHING
      RETURNING message_id`;
    return reserved.length > 0;
  });

  const execute: MessageSummaryService["Service"]["execute"] = Effect.fn(
    "MessageSummaryService.execute",
  )(
    function* (input) {
      const settings = yield* serverSettings.settingsOfThread(input.threadId);
      if (!settings.incomingCardSummaries) return;
      const { thread, messages } = yield* threads.getThreadRecords(input.threadId, ["messages"], {
        messageIds: [input.messageId],
      });
      const message = messages.find((candidate) => candidate.id === input.messageId);
      const source = message === undefined ? null : incomingCardSummarySource(message);
      // Writing a summary runs a provider outside a looks-only thread's lock, with its text.
      const generate =
        thread.looksOnly === undefined ? textGeneration.generateMessageSummary : undefined;
      if (!generate || message === undefined || source === null || !(yield* reserveAttempt(input)))
        return;
      const { summary } = yield* generate({
        // A summary needs no project, so the thread's provider runs it from a temp dir.
        cwd: NodeOS.tmpdir(),
        source,
        message: withAgentFileNames(message),
        modelSelection: settingsForThread(
          resolveProjectSettings(settings, thread.projectId).settings,
          thread.modelSelection,
        ).textGenerationModelSelection,
        homeProfileId: thread.homeProfileId,
      });
      if (summary.length === 0) return;
      yield* threads.dispatch({
        type: "message.summary.set",
        commandId: CommandId.make(`message-summary:${input.threadId}:${input.messageId}`),
        threadId: input.threadId,
        messageId: input.messageId,
        summary,
        sourceHash: messageSummarySourceHash(message.text),
      });
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("Message summary generation failed", { cause }),
    ),
  );

  /**
   * The thread, its runs, the completed run a handoff stops at, and the saved messages up to that
   * run's reply, newest last, read through `reader`.
   */
  const readHandoffMessages = Effect.fn("MessageSummaryService.readHandoffMessages")(function* (
    input: typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.input.Type,
    reader: Pick<
      ThreadManagementService.ThreadManagementServiceShape,
      "getThreadRecords" | "getTimelinePage"
    >,
  ) {
    const { threadId } = input;
    const { thread, runs } = yield* reader
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.mapError((cause) => new OrchestrationV2PrepareSummaryHandoffError({ cause })));
    if (thread.deletedAt !== null) {
      return yield* new OrchestrationV2PrepareSummaryHandoffError({
        cause: "Thread was deleted.",
      });
    }
    const boundary =
      input.throughRunId === undefined
        ? undefined
        : runs.find((run) => run.id === input.throughRunId && run.status === "completed");
    if (input.throughRunId !== undefined && boundary === undefined) {
      return yield* new OrchestrationV2PrepareSummaryHandoffError({
        cause: "Choose a completed reply.",
      });
    }
    let beforePosition = Number.POSITIVE_INFINITY;
    if (boundary) {
      const { turnItems } = yield* reader
        .getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: [boundary.id] })
        .pipe(Effect.mapError((cause) => new OrchestrationV2PrepareSummaryHandoffError({ cause })));
      const reply = turnItems.findLast(
        (item) =>
          item.type === "assistant_message" &&
          item.status === "completed" &&
          item.phase !== "commentary" &&
          item.phase !== "partial_answer",
      );
      if (!reply)
        return yield* new OrchestrationV2PrepareSummaryHandoffError({
          cause: "The completed reply is unavailable.",
        });
      const located = yield* reader
        .getTimelinePage(threadId, { view: "messages", itemId: reply.id, limit: 1 })
        .pipe(Effect.mapError((cause) => new OrchestrationV2PrepareSummaryHandoffError({ cause })));
      const position = located.items.find((row) => row.sourceItemId === reply.id)?.position;
      if (position === undefined)
        return yield* new OrchestrationV2PrepareSummaryHandoffError({
          cause: "The completed reply is unavailable.",
        });
      beforePosition = position + 1;
    }
    const page = yield* reader
      .getTimelinePage(threadId, { view: "messages", beforePosition, limit: 100 })
      .pipe(Effect.mapError((cause) => new OrchestrationV2PrepareSummaryHandoffError({ cause })));
    const items = page.items.flatMap(({ item }) =>
      boundary &&
      item.runId !== null &&
      !runs.some((run) => run.id === item.runId && run.ordinal <= boundary.ordinal)
        ? []
        : [item],
    );
    return { thread, runs, boundary, items, hasEarlier: page.hasEarlier };
  });

  const preparePortableHandoff = Effect.fn("MessageSummaryService.preparePortableHandoff")(
    function* (input: typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.input.Type) {
      const read = yield* readHandoffMessages(input, threads);
      const { thread } = read;
      const history = read.items.flatMap((item) => {
        if (item.type === "user_message" && !item.workflowScript && item.text.trim()) {
          return [{ label: senderLabel(item) ?? "User", text: withAgentFileNames(item).trim() }];
        }
        if (
          item.type === "assistant_message" &&
          !item.streaming &&
          item.phase !== "commentary" &&
          item.text.trim()
        ) {
          return [{ label: "Assistant", text: item.text.trim() }];
        }
        return [];
      });
      if (history.length === 0)
        return { kind: "empty", text: "", truncated: read.hasEarlier } as const;

      const excerpt: string[] = [];
      let remaining = HANDOFF_SUMMARY_INPUT_LIMIT;
      let truncated = read.hasEarlier;
      for (const { label, text } of history.toReversed()) {
        const entry = `${label}:\n${blockQuote(text)}`;
        if (entry.length + 2 > remaining) {
          truncated = true;
          if (excerpt.length === 0) {
            const quoteEnd = (end: string) => `${label}:\n${blockQuote(`…${end}`)}`;
            excerpt.push(quoteEnd(fittingEnd(text, remaining - 2, quoteEnd)));
          }
          break;
        }
        excerpt.push(entry);
        remaining -= entry.length + 2;
      }
      const transcript = excerpt.reverse().join("\n\n");
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const generated =
        settings && thread.looksOnly === undefined && textGeneration.generateMessageSummary
          ? yield* textGeneration
              .generateMessageSummary({
                cwd: NodeOS.tmpdir(),
                source: "Conversation handoff",
                message: transcript,
                purpose: "handoff",
                modelSelection: input.modelSelection ?? thread.modelSelection,
                homeProfileId: thread.homeProfileId,
              })
              .pipe(Effect.orElseSucceed(() => null))
          : null;
      return generated?.summary.trim()
        ? ({ kind: "summary", text: generated.summary, truncated } as const)
        : ({ kind: "excerpt", text: transcript, truncated } as const);
    },
  );

  // Reads saved records only: no provider request, and nothing is written. Reading through the
  // projection rather than thread management leaves a pending v1 transcript unimported.
  const prepareSavedContextHandoff = Effect.fn("MessageSummaryService.prepareSavedContextHandoff")(
    function* (input: typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.input.Type) {
      // Checked first, so an import finishing during the read cannot hide missing messages.
      const legacyHistory = yield* threads.legacyTranscriptPending(input.threadId).pipe(
        Effect.map((pending): SavedContextInput["legacyHistory"] =>
          pending ? "pending" : "complete",
        ),
        Effect.orElseSucceed((): SavedContextInput["legacyHistory"] => "unknown"),
      );
      const read = yield* readHandoffMessages(input, orchestrator);
      const { thread, boundary } = read;
      const unreadable: string[] = [];
      const orNull = <A, E>(effect: Effect.Effect<A, E>, ...what: string[]) =>
        effect.pipe(Effect.catch(() => Effect.sync(() => (unreadable.push(...what), null))));
      const saved = yield* orNull(workspaces.readSaved(thread.id), "brief", "questions");
      const workspace =
        boundary === undefined
          ? yield* orNull(
              workspaces.get({ threadId: thread.id, briefOnly: true }),
              "workspace index",
            )
          : null;
      const groupContext =
        boundary === undefined && Option.isSome(groups)
          ? yield* groups.value.list().pipe(
              Effect.flatMap((snapshot) =>
                groups.value
                  .scopeThread(thread.id)
                  .pipe(Effect.map((source) => sourceGroupContext(snapshot, source))),
              ),
              Effect.orElseSucceed(() => null),
            )
          : null;
      const record = yield* orNull(threadRecord.overview(thread.id), "standing instructions");
      const messages: SavedContextMessage[] = [];
      let leftOutMessages = 0;
      for (const item of read.items) {
        if (item.type !== "user_message" && item.type !== "assistant_message") continue;
        // Commentary and partial answers are progress; the run's final reply follows them.
        if (
          item.type === "assistant_message" &&
          (item.status !== "completed" ||
            item.streaming ||
            item.phase === "commentary" ||
            item.phase === "partial_answer")
        )
          continue;
        const attachments = item.attachments?.length ?? 0;
        const chat =
          item.type === "assistant_message" ||
          (item.createdBy === "user" &&
            (item.origin === undefined || item.origin.kind === "user") &&
            // Messages forwarded from another thread before origins existed carry only a sender.
            item.senderThreadId === undefined &&
            item.linkedSender === undefined &&
            item.scheduledTaskId === undefined &&
            item.delegatedCompletion === undefined &&
            !item.workflowScript &&
            !isCompactionCommandMessage({ role: "user", ...item }));
        if (!chat || item.status === "failed" || item.status === "cancelled") {
          leftOutMessages += 1;
          continue;
        }
        const text = (item.type === "user_message" ? withAgentFileNames(item) : item.text).trim();
        if (item.textOmitted || (text === "" && attachments === 0)) continue;
        messages.push({
          label: item.type === "user_message" ? "User" : "Assistant",
          text: text === "" ? "(attachments only)" : text,
          at: DateTime.formatIso(item.completedAt ?? item.startedAt ?? item.updatedAt),
          attachments,
        });
      }
      const rendered = renderSavedContextHandoff({
        thread: { id: thread.id, title: thread.title },
        throughRunId: boundary?.id ?? null,
        cutoffMs:
          boundary === undefined
            ? null
            : boundary.completedAt === null
              ? Number.NEGATIVE_INFINITY
              : DateTime.toEpochMillis(boundary.completedAt),
        messages,
        earlierMessages: read.hasEarlier,
        leftOutMessages,
        brief: saved?.brief ?? null,
        questions: saved?.questions ?? [],
        groupContext,
        olderQuestions: saved?.more ?? 0,
        record: record?.inForce ?? [],
        unreadable,
        legacyHistory,
        sourceIndex:
          workspace === null
            ? null
            : {
                revision: workspace.revision,
                updatedAt: workspace.updatedAt,
                map: briefContextMap(workspace, { includeQuestions: false, groups: groupContext }),
              },
      });
      return { kind: "saved_context", ...rendered } as const;
    },
  );

  const nativeUnavailable = (reason: string) => ({ kind: "native_unavailable", reason }) as const;
  const prepareNativeHandoff = Effect.fn("MessageSummaryService.prepareNativeHandoff")(function* (
    input: typeof OrchestrationV2RpcSchemas.prepareSummaryHandoff.input.Type,
  ) {
    const generate = textGeneration.generateNativeHandoffSummary;
    const { thread, runs, providerThreads, providerTurns } = yield* threads
      .getThreadRecords(input.threadId, ["runs", "providerThreads", "providerTurns"])
      .pipe(Effect.mapError((cause) => new OrchestrationV2PrepareSummaryHandoffError({ cause })));
    const boundary = runs.findLast(
      (run) =>
        run.status === "completed" &&
        run.ordinal > (thread.contextRewind?.runOrdinal ?? 0) &&
        (input.throughRunId === undefined || run.id === input.throughRunId),
    );
    if (!boundary || thread.deletedAt !== null) {
      return nativeUnavailable(
        "Native preparation needs a completed turn in the source conversation.",
      );
    }
    const nativeBoundary = ContextHandoffService.resolveNativeSummaryBoundary({
      run: boundary,
      providerThreads,
      providerTurns,
    });
    if (!generate || nativeBoundary === null || thread.looksOnly !== undefined) {
      return nativeUnavailable("The source turn has no usable native conversation boundary.");
    }
    const cwd =
      thread.worktreePath ??
      (yield* projects.get(thread.projectId).pipe(
        Effect.map(Option.map((project) => project.workspaceRoot)),
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      ));
    if (cwd === undefined) {
      return nativeUnavailable("The source conversation workspace is unavailable.");
    }
    return yield* generate({
      cwd,
      sourceDriver: nativeBoundary.sourceDriver,
      nativeSessionId: nativeBoundary.nativeSessionId,
      nativeTurnId: nativeBoundary.nativeTurnId,
      modelSelection: thread.modelSelection,
      homeProfileId: thread.homeProfileId,
    }).pipe(
      Effect.map(({ summary }) => {
        const text = summary.trim();
        return text
          ? ({ kind: "native_summary", text, truncated: false } as const)
          : nativeUnavailable("The native summary returned no text.");
      }),
      Effect.catch((error) =>
        Effect.logDebug("Native summary preparation was unavailable", {
          detail: error.detail,
        }).pipe(
          Effect.as(
            nativeUnavailable("The source provider could not prepare a tool-free native summary."),
          ),
        ),
      ),
    );
  });

  const prepareHandoff: MessageSummaryService["Service"]["prepareHandoff"] = (input) =>
    input.strategy === "saved_context"
      ? prepareSavedContextHandoff(input)
      : input.strategy === "portable" || input.modelSelection !== undefined
        ? preparePortableHandoff(input)
        : prepareNativeHandoff(input);
  return MessageSummaryService.of({ execute, prepareHandoff });
});

export const layer = Layer.effect(MessageSummaryService, make(DAILY_SUMMARY_LIMIT));
export const layerWithDailyLimit = (dailyLimit: number) =>
  Layer.effect(MessageSummaryService, make(dailyLimit));
