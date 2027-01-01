import {
  type EnvironmentId,
  latestProviderTurnForAttempt,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextCarry,
  OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextHandoffSource,
  type OrchestrationV2HandoffCarry,
  type OrchestrationV2HistoricalMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type TurnItemId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { handoffCoverage, historicalMessage } from "@weave/provider-core/server/handoffBudget";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import { withAgentFileNames } from "@weave/shared/composerContextReferences";
import { fittingEnd, quotedText } from "@weave/provider-core/server/quotedText";
import { senderLabel } from "@weave/provider-core/server/turnOriginText";
import { createOrchestrationV2TurnItemVisibility } from "@weave/shared/orchestrationV2Timeline";
import {
  createInheritedTurnItemVisibility,
  forkInheritedRunOrdinals,
  inheritedForkStartOrdinal,
  type ProjectionStoreV2Shape,
} from "./ProjectionStore.ts";
import { actingFor, theServer } from "../profiles/callerHome.ts";

export class ContextHandoffPrepareError extends Schema.TaggedError<ContextHandoffPrepareError>()(
  "ContextHandoffPrepareError",
  {
    threadId: ThreadId,
    targetRunId: RunId,
    fromProviderThreadIds: Schema.Array(ProviderThreadId),
    toProviderThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to prepare context handoff for run ${this.targetRunId} in thread ${this.threadId}.`;
  }
}

export const ContextHandoffServiceV2Error = Schema.Union([ContextHandoffPrepareError]);
export type ContextHandoffServiceV2Error = typeof ContextHandoffServiceV2Error.Type;

export interface ContextHandoffServiceV2Shape {
  readonly prepareLegacyImport: (input: {
    readonly threadId: ThreadId;
    readonly targetRunId: RunId;
    readonly toProviderThreadId: ProviderThreadId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly carry?: OrchestrationV2ContextCarry;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
  readonly prepareForkDelta: (input: {
    readonly sourceThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
    readonly targetRunId: RunId;
    readonly transferId: OrchestrationV2ContextHandoff["transferId"];
    readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly toProviderThreadId: ProviderThreadId;
    readonly fromProviderInstanceId: ProviderInstanceId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly deltaItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
  readonly prepareProviderHandoff: (input: {
    readonly threadId: ThreadId;
    /** Thread the items came from, when it is not `threadId` (a fork's source). */
    readonly sourceThreadId?: ThreadId;
    readonly targetRunId: RunId;
    readonly transferId: OrchestrationV2ContextHandoff["transferId"];
    readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly toProviderThreadId: ProviderThreadId;
    readonly fromProviderInstanceId: ProviderInstanceId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly strategy: Extract<
      OrchestrationV2ContextHandoff["strategy"],
      "delta_since_target_last_seen" | "full_thread_summary"
    >;
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly omittedItems?: number;
    /** A provider switch's choice of what to carry; fork handoffs leave it unset. */
    readonly carry?: OrchestrationV2ContextCarry;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
  /** Parent activity after the fork point, prepended to a side chat's first provider turn. */
  readonly prepareSideChatContext: (input: {
    readonly threadId: ThreadId;
    readonly parentThreadId: ThreadId;
    readonly targetRunId: RunId;
    readonly transferId: NonNullable<OrchestrationV2ContextHandoff["transferId"]>;
    readonly toProviderThreadId: ProviderThreadId;
    readonly fromProviderInstanceId: ProviderInstanceId;
    readonly toProviderInstanceId: ProviderInstanceId;
    readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
    readonly parentItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly selectedText?: string | undefined;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2ContextHandoff, ContextHandoffServiceV2Error>;
}

export class ContextHandoffServiceV2 extends Context.Service<
  ContextHandoffServiceV2,
  ContextHandoffServiceV2Shape
>()("weave/orchestration-v2/ContextHandoffService/ContextHandoffServiceV2") {}

function compactText(text: string, maxLength = 240): string {
  const compacted = text.replace(/\s+/g, " ").trim();
  if (compacted.length <= maxLength) {
    return compacted;
  }
  const end = maxLength - 3;
  const last = compacted.charCodeAt(end - 1);
  return `${compacted.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end)}...`;
}

export function visibleDeltaRunOrdinals(
  projection: { readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">> },
  items: ReadonlyArray<Pick<OrchestrationV2TurnItem, "runId">>,
): OrchestrationV2ContextHandoff["coveredRunOrdinals"] {
  const ordinalByRunId = new Map(projection.runs.map((run) => [run.id, run.ordinal]));
  let from = Infinity;
  let to = -Infinity;
  for (const item of items) {
    const ordinal = item.runId === null ? undefined : ordinalByRunId.get(item.runId);
    if (ordinal === undefined) continue;
    from = Math.min(from, ordinal);
    to = Math.max(to, ordinal);
  }
  return from === Infinity ? { from: 1, to: 1 } : { from, to };
}

/** Drops rolled-back runs and cancelled queued messages, which are not part of the conversation. */
export function visibleConversationItems(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts">,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
): ReadonlyArray<OrchestrationV2TurnItem> {
  const visible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items,
  });
  return items.filter(visible);
}

/** Restores the status a pre-existing fork saw before a later conversation split. */
export function restoreArchivedRunsForFork(
  runs: ReadonlyArray<OrchestrationV2Run>,
  forkCreatedAt: DateTime.Utc,
): ReadonlyArray<OrchestrationV2Run> {
  return runs.map((run) =>
    run.status === "rolled_back" &&
    run.contextSplitArchivedStatus !== undefined &&
    run.completedAt !== null &&
    !DateTime.isLessThan(run.completedAt, forkCreatedAt)
      ? { ...run, status: run.contextSplitArchivedStatus }
      : run,
  );
}

/** A fork keeps the history it began with, also when its source moves to another profile later. */
const ofTheForkItself = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  actingFor(theServer("the history a fork began with is its own"))(read);

type ForkHistorySource = Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts">;

type ForkHistoryStore = Pick<
  ProjectionStoreV2Shape,
  "getThreadRecords" | "getThreadProjection" | "getForkSourceRewindOrdinal"
>;

const forkHistoryStartOrdinal = Effect.fn("orchestrationV2.contextHandoff.forkHistoryStartOrdinal")(
  function* (
    projectionStore: ForkHistoryStore,
    thread: OrchestrationV2AppThread,
    throughRunOrdinal: number,
    targetThreadId: ThreadId,
  ) {
    if (thread.contextRewind === undefined) return 1;
    const cut = yield* projectionStore.getForkSourceRewindOrdinal(thread.id, targetThreadId);
    return inheritedForkStartOrdinal(throughRunOrdinal, cut);
  },
);

const handoffPageSize = 128;

export const readSwitchPages = Effect.fn("orchestrationV2.contextHandoff.readSwitchPages")(
  function* (
    store: Pick<ForkHistoryStore, "getThreadRecords">,
    threadId: ThreadId,
    runIds: ReadonlyArray<RunId | null>,
    collect: (item: OrchestrationV2TurnItem) => void,
    fork?: Pick<ForkHistorySource, "runs" | "attempts">,
    archive = false,
  ) {
    if (runIds.length === 0) return;
    const requests = fork?.attempts.some((attempt) => attempt.status === "superseded")
      ? (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemRunIds: runIds,
          turnItemTypes: ["run_interrupt_request"],
        })).turnItems
      : [];
    const visibility = archive
      ? createInheritedTurnItemVisibility
      : createOrchestrationV2TurnItemVisibility;
    const visible = fork && visibility({ ...fork, items: requests });
    let before: OrchestrationV2TurnItem | undefined;
    while (true) {
      const page: ReadonlyArray<OrchestrationV2TurnItem> = (yield* store.getThreadRecords(
        threadId,
        ["turnItems"],
        {
          turnItemRunIds: runIds,
          turnItemTypes: [
            "user_message",
            "assistant_message",
            "command_execution",
            "error",
            "run_interrupt_result",
            "file_change",
            "proposed_plan",
            "approval_request",
            "handoff",
          ],
          turnItemPage: { before, limit: handoffPageSize },
        },
      )).turnItems;
      for (const item of page) if (!visible || visible(item)) collect(item);
      if (page.length === 0) break;
      before = page.at(-1);
    }
  },
);

const readOwnHistoryItems = Effect.fn("orchestrationV2.contextHandoff.readOwnHistoryItems")(
  function* (
    projectionStore: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
    source: ForkHistorySource,
    throughRunOrdinal: number,
    fromRunOrdinal: number,
    forkCreatedAt: DateTime.Utc,
    collect?: (item: OrchestrationV2TurnItem) => void,
    archive = false,
  ) {
    const eligible = archive ? forkInheritedRunOrdinals(source.runs, forkCreatedAt) : undefined;
    const turnItemRunIds = [
      ...source.runs
        .filter(
          (run) =>
            run.ordinal >= fromRunOrdinal &&
            run.ordinal <= throughRunOrdinal &&
            (!eligible || eligible.has(run.id)),
        )
        .map((run) => run.id),
      ...(fromRunOrdinal === 1 && source.thread.historyOrigin === "v1_import" ? [null] : []),
    ];
    const fork = { ...source, runs: restoreArchivedRunsForFork(source.runs, forkCreatedAt) };
    if (collect) {
      yield* readSwitchPages(
        projectionStore,
        source.thread.id,
        turnItemRunIds,
        collect,
        archive ? source : fork,
        archive,
      );
      return [];
    }
    const { turnItems } = yield* projectionStore.getThreadRecords(source.thread.id, ["turnItems"], {
      turnItemRunIds,
    });
    return visibleConversationItems(fork, turnItems);
  },
);

/** History `thread` shows from its fork ancestors, oldest first. */
export const readInheritedHandoffItems = Effect.fn(
  "orchestrationV2.contextHandoff.readInheritedHandoffItems",
)(function* (
  projectionStore: ForkHistoryStore,
  thread: OrchestrationV2AppThread,
  collect?: (item: OrchestrationV2TurnItem) => void,
) {
  const segments: Array<ReadonlyArray<OrchestrationV2TurnItem>> = [];
  const seen = new Set([thread.id]);
  let current = thread;
  while (true) {
    const archive = current.lineage.contextArchive;
    if (archive !== undefined && !collect) {
      const projection = yield* projectionStore.getThreadProjection(current.id);
      segments.unshift(
        projection.visibleTurnItems
          .filter((row) => row.visibility === "inherited")
          .map((row) => row.item),
      );
      break;
    }
    if (current.forkedFrom === null || (current.lineage.sideChat === true && !archive)) break;
    let point = current.forkedFrom.type === "run" ? current.forkedFrom : undefined;
    if (point === undefined) {
      // Delegates retain their supervising node; their inherited conversation has its own transfer.
      const records = yield* projectionStore.getThreadRecords(current.id, ["contextTransfers"]);
      const transfer = records.contextTransfers.find(
        (candidate) => candidate.type === "fork" && candidate.status === "consumed",
      );
      if (transfer?.sourcePoint.runId !== undefined) {
        point = {
          type: "run",
          threadId: transfer.sourceThreadId,
          runId: transfer.sourcePoint.runId,
        };
      }
    }
    if (point === undefined || seen.has(point.threadId)) break;
    const { threadId, runId } = point;
    seen.add(threadId);
    const source = yield* projectionStore
      .getThreadRecords(threadId, ["runs", "attempts"])
      .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
    const forkRun = source?.runs.find((run) => run.id === runId);
    if (source === null || forkRun === undefined) break;
    const fromRunOrdinal =
      archive?.fromRunOrdinal ??
      (yield* forkHistoryStartOrdinal(projectionStore, source.thread, forkRun.ordinal, current.id));
    segments.unshift(
      yield* readOwnHistoryItems(
        projectionStore,
        source,
        forkRun.ordinal,
        fromRunOrdinal,
        current.createdAt,
        collect,
        archive !== undefined,
      ),
    );
    if (fromRunOrdinal > 1) break;
    current = source.thread;
  }
  return segments.flat();
}, ofTheForkItself);

/** Scan newest first. Large command logs must not displace the conversation before ranking. */
export const readSwitchHistory = Effect.fn("orchestrationV2.contextHandoff.readSwitchHistory")(
  function* (
    store: ForkHistoryStore,
    thread: OrchestrationV2AppThread,
    runs: ReadonlyArray<Pick<OrchestrationV2Run, "id">>,
    inherited: boolean,
    legacy: ReadonlyArray<OrchestrationV2TurnItem>,
    carry?: OrchestrationV2ContextCarry,
  ) {
    const items: OrchestrationV2TurnItem[] = [];
    let omittedItems = 0;
    // Allow roughly a million tokens per group before rendering, ranking and consent hashing.
    const groupBytes = 4_000_000;
    const remaining = { user: groupBytes, conversation: groupBytes, work: groupBytes };
    const collect = (item: OrchestrationV2TurnItem) => {
      const message = historicalMessage(item, null);
      if (!message) return;
      const group =
        message.role === "user"
          ? "user"
          : item.type === "assistant_message" ||
              item.type === "proposed_plan" ||
              item.type === "handoff"
            ? "conversation"
            : "work";
      const bytes = Buffer.byteLength(JSON.stringify(item));
      if ((carry?.mode === "recent" && omittedItems > 0) || bytes > remaining[group]) {
        remaining[group] = 0;
        omittedItems++;
        return;
      }
      remaining[group] -= bytes;
      items.push(item);
    };
    yield* readSwitchPages(
      store,
      thread.id,
      runs.map((run) => run.id),
      collect,
    );
    for (const item of legacy.toReversed()) collect(item);
    if (inherited) {
      const archived = yield* readInheritedHandoffItems(store, thread, collect);
      for (const item of archived.toReversed()) collect(item);
    }
    return { items: items.reverse(), omittedItems };
  },
);

/** What a portable fork from `throughRun` of `source` carries: inherited rows, then its own. */
export const readForkHistoryItems = Effect.fn(
  "orchestrationV2.contextHandoff.readForkHistoryItems",
)(function* (
  projectionStore: ForkHistoryStore,
  source: ForkHistorySource,
  throughRun: Pick<OrchestrationV2Run, "ordinal">,
  targetThread: Pick<OrchestrationV2AppThread, "id" | "createdAt">,
) {
  const fromRunOrdinal = yield* forkHistoryStartOrdinal(
    projectionStore,
    source.thread,
    throughRun.ordinal,
    targetThread.id,
  );
  return [
    ...(fromRunOrdinal === 1
      ? yield* readInheritedHandoffItems(projectionStore, source.thread)
      : []),
    ...(yield* readOwnHistoryItems(
      projectionStore,
      source,
      throughRun.ordinal,
      fromRunOrdinal,
      targetThread.createdAt,
    )),
  ];
}, ofTheForkItself);

/** The items a handoff delivers, in order, grouped by the thread that stores them. */
function historySources(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
): ReadonlyArray<OrchestrationV2ContextHandoffSource> {
  const sources: Array<{ threadId: ThreadId; itemIds: Array<TurnItemId> }> = [];
  for (const item of items) {
    if (historicalMessage(item, null) === null) continue;
    const last = sources.at(-1);
    if (last?.threadId === item.threadId) last.itemIds.push(item.id);
    else sources.push({ threadId: item.threadId, itemIds: [item.id] });
  }
  return sources;
}

/** The carry a provider switch's handoff item shows before delivery adds what it left out. */
export function handoffItemCarry(handoff: OrchestrationV2ContextHandoff): {
  readonly carry?: OrchestrationV2HandoffCarry;
} {
  const carry = handoff.history?.carry;
  if (carry === undefined) return {};
  return {
    carry: {
      mode: carry.mode,
      ...(carry.mode === "recent" ? { recentTokens: carry.tokens } : {}),
      coveredItems: (handoff.history?.sources ?? []).reduce(
        (count, source) => count + source.itemIds.length,
        handoff.history?.omittedItems ?? 0,
      ),
    },
  };
}

export interface NativeSummaryBoundary {
  readonly run: OrchestrationV2Run;
  readonly sourceDriver: ProviderDriverKind;
  readonly nativeSessionId: string;
  readonly nativeTurnId: string;
}

/** Resolves a completed run's strong native session and turn boundary for tool-free native summary. */
export function resolveNativeSummaryBoundary(input: {
  readonly run: OrchestrationV2Run | undefined;
  readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
}): NativeSummaryBoundary | null {
  const { run, providerThreads, providerTurns } = input;
  if (run === undefined || run.status !== "completed" || run.providerThreadId === null) {
    return null;
  }
  const providerThread = providerThreads.find((candidate) => candidate.id === run.providerThreadId);
  const providerTurn = latestProviderTurnForAttempt(
    providerTurns.filter((candidate) => candidate.providerThreadId === providerThread?.id),
    run.activeAttemptId,
  );
  const sessionRef = providerThread?.nativeThreadRef;
  const turnRef = providerTurn?.nativeTurnRef;
  if (
    providerThread === undefined ||
    !sessionRef?.nativeId ||
    sessionRef.strength !== "strong" ||
    providerThread.providerInstanceId !== run.modelSelection.instanceId ||
    !turnRef?.nativeId ||
    turnRef.driver !== sessionRef.driver ||
    providerTurn?.status !== "completed"
  ) {
    return null;
  }
  return {
    run,
    sourceDriver: sessionRef.driver,
    nativeSessionId: sessionRef.nativeId,
    nativeTurnId: turnRef.nativeId,
  };
}

/** Handoff source items as they read now, in source order, each with its run's current status. */
export const readHandoffSources = Effect.fn("orchestrationV2.contextHandoff.readHandoffSources")(
  function* (
    projectionStore: Pick<ProjectionStoreV2Shape, "getHandoffSourceItems">,
    receivingEnvironmentId: EnvironmentId | null,
    sources: ReadonlyArray<OrchestrationV2ContextHandoffSource>,
  ) {
    const wanted = new Map<ThreadId, Set<TurnItemId>>();
    for (const source of sources)
      for (const itemId of source.itemIds)
        wanted.set(source.threadId, (wanted.get(source.threadId) ?? new Set()).add(itemId));
    const read = new Map<string, OrchestrationV2HistoricalMessage>();
    for (const [threadId, itemIds] of wanted) {
      const ids = [...itemIds];
      for (let offset = 0; offset < ids.length; offset += handoffPageSize) {
        const rows = yield* projectionStore.getHandoffSourceItems(
          threadId,
          ids.slice(offset, offset + handoffPageSize),
        );
        for (const { item, runStatus } of rows) {
          const message = historicalMessage(item, receivingEnvironmentId);
          if (message !== null)
            read.set(item.id, runStatus === undefined ? message : { ...message, runStatus });
        }
      }
    }
    return sources.flatMap((source) =>
      source.itemIds.flatMap((itemId) => {
        const message = read.get(itemId);
        return message === undefined ? [] : [message];
      }),
    );
  },
  ofTheForkItself,
);

function summarizeDeltaItem(item: OrchestrationV2TurnItem): string | null {
  const line = (label: string, text: string) => `- ${label}: ${quotedText(compactText(text))}`;
  switch (item.type) {
    case "user_message":
      if (item.declinedRequestId !== undefined) return null;
      return line(senderLabel(item) ?? "User", withAgentFileNames(item));
    case "approval_request": {
      const declined = historicalMessage(item, null);
      if (declined === null) return null;
      const note =
        declined.declineNote === undefined ? "" : `, and wrote ${quotedText(declined.declineNote)}`;
      const cut = compactText(declined.text) !== declined.text;
      return line(`The user declined${cut ? " (shortened here)" : ""}`, declined.text) + note;
    }
    case "assistant_message":
      return line("Assistant", item.text);
    case "command_execution":
      return line("Command", item.input);
    case "file_change":
      return line(
        "File change",
        item.changes?.length ? item.changes.map((change) => change.path).join(", ") : item.fileName,
      );
    case "checkpoint":
      return `- Checkpoint: ${item.files.length} files`;
    case "handoff":
      return line("Handoff", item.summary ?? item.strategy);
    default:
      return null;
  }
}

function makeForkDeltaSummary(input: {
  readonly sourceThreadId: ThreadId;
  readonly targetThreadId: ThreadId;
  readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
  readonly deltaItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): string {
  const itemLines = input.deltaItems.flatMap((item) => {
    const line = summarizeDeltaItem(item);
    return line === null ? [] : [line];
  });
  return [
    "Merge-back context from forked conversation.",
    `Source thread: ${input.sourceThreadId}`,
    `Target thread: ${input.targetThreadId}`,
    `Covered fork runs: ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}`,
    "",
    "Fork delta:",
    ...(itemLines.length === 0 ? ["- No user-visible delta items."] : itemLines),
  ].join("\n");
}

const SIDE_CHAT_CONTEXT_MAX_CHARS = 8_000;

/** Oldest first; raw parent items are summarized only until the context cap is reached. */
export function makeSideChatContext(input: {
  readonly parentThreadId: ThreadId;
  readonly digest: ReadonlyArray<string | OrchestrationV2TurnItem>;
  readonly selectedText?: string | undefined;
}): string {
  const framing =
    "You are in a side chat beside the main thread. The main thread may still be running in the same worktree. Answer the user's questions; do not continue or redo the main thread's task.";
  const header = "Main thread activity since this side chat's starting point:";
  const truncated = "- Earlier items truncated.";
  const footer = `Use weave_thread_read on thread ${input.parentThreadId} to see the main thread's live state.`;
  const passage =
    input.selectedText === undefined
      ? []
      : [
          "",
          "Passage selected by the user for this side chat (JSON string):",
          quotedText(input.selectedText),
        ];
  const kept: Array<string> = [];
  let omitted = false;
  // Fit the parent digest around the framing and the user's selected passage.
  let remaining =
    SIDE_CHAT_CONTEXT_MAX_CHARS -
    [framing, ...passage, "", header, truncated, "", footer].join("\n").length;
  for (let index = input.digest.length - 1; index >= 0; index--) {
    const item = input.digest[index]!;
    const line = typeof item === "string" ? item : summarizeDeltaItem(item);
    if (line === null) continue;
    if (line.length + 1 > remaining) {
      omitted = true;
      break;
    }
    kept.unshift(line);
    remaining -= line.length + 1;
  }
  return [
    framing,
    ...passage,
    ...(kept.length === 0 ? [] : ["", header, ...(omitted ? [truncated] : []), ...kept]),
    "",
    footer,
  ].join("\n");
}

/** For handing over from a thread that belongs to another profile now. */
export const HANDOFF_OUT_OF_REACH =
  "The other thread is out of reach, so nothing was brought over.";

/** Side chat context is prepended to the provider prompt, never replayed as budgeted history. */
export const isSideChatContextHandoff = (handoff: OrchestrationV2ContextHandoff): boolean =>
  handoff.strategy === "manual_context" && handoff.transferId != null;

function makeLegacyImportSummary(items: ReadonlyArray<OrchestrationV2TurnItem>): string {
  const sections = items.flatMap((item) => {
    switch (item.type) {
      case "user_message":
        return [{ label: senderLabel(item) ?? "User", body: withAgentFileNames(item) }];
      case "assistant_message":
        return [{ label: "Assistant", body: item.text }];
      default:
        return [];
    }
  });
  const header =
    "Imported conversation history from the previous Weavewing orchestrator. Use it as context; do not repeat it unless the user asks.";
  const maxChars = 32_000;
  const selected: Array<string> = [];
  let remaining = maxChars - header.length - 2;
  for (const section of sections.toReversed()) {
    if (remaining <= 0) break;
    const fullSection = `${section.label}:\n${quotedText(section.body)}`;
    if (fullSection.length <= remaining) {
      selected.unshift(fullSection);
      remaining -= fullSection.length + 2;
      continue;
    }

    const prefix = `${section.label} (only the end):\n`;
    const end = fittingEnd(section.body, remaining - prefix.length, quotedText);
    // Starts at a word, unless what is left is one long word.
    const inWord = /\S$/.test(section.body.slice(0, section.body.length - end.length));
    const words = (inWord ? end.replace(/^\S+(?=\s)/, "") : end).trimStart();
    if (words.length === 0) continue;

    const suffix = `${prefix}${quotedText(words)}`;
    selected.unshift(suffix);
    remaining -= suffix.length + 2;
  }
  return [header, ...selected].join("\n\n");
}

const makeContextHandoffService = Effect.fn("orchestrationV2.ContextHandoffService.layer")(
  function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;

    const prepareLegacyImport = Effect.fn("orchestrationV2.contextHandoff.prepareLegacyImport")(
      function* (input: {
        readonly threadId: ThreadId;
        readonly targetRunId: RunId;
        readonly toProviderThreadId: ProviderThreadId;
        readonly toProviderInstanceId: ProviderInstanceId;
        readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
        readonly carry?: OrchestrationV2ContextCarry;
        readonly createdAt: DateTime.Utc;
      }) {
        const handoffId = yield* idAllocator.allocate
          .contextHandoff({
            threadId: input.threadId,
            fromProviderInstanceId: ProviderInstanceId.make("legacy"),
            toProviderInstanceId: input.toProviderInstanceId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ContextHandoffPrepareError({
                  threadId: input.threadId,
                  targetRunId: input.targetRunId,
                  fromProviderThreadIds: [],
                  toProviderThreadId: input.toProviderThreadId,
                  cause,
                }),
            ),
          );
        const coverage = handoffCoverage({ ...input, coveredRunOrdinals: { from: 1, to: 1 } });
        return {
          id: handoffId,
          transferId: null,
          threadId: input.threadId,
          targetRunId: input.targetRunId,
          fromProviderThreadIds: [],
          toProviderThreadId: input.toProviderThreadId,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: makeLegacyImportSummary(input.items),
          history: {
            sources: historySources(input.items),
            coverage,
            omittedItems: 0,
            ...(input.carry === undefined ? {} : { carry: input.carry }),
          },
          createdByProviderInstanceId: null,
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
        } satisfies OrchestrationV2ContextHandoff;
      },
    );

    const prepareForkDelta = Effect.fn("orchestrationV2.contextHandoff.prepareForkDelta")(
      function* (input: {
        readonly sourceThreadId: ThreadId;
        readonly targetThreadId: ThreadId;
        readonly targetRunId: RunId;
        readonly transferId: OrchestrationV2ContextHandoff["transferId"];
        readonly fromProviderThreadIds: ReadonlyArray<ProviderThreadId>;
        readonly toProviderThreadId: ProviderThreadId;
        readonly fromProviderInstanceId: ProviderInstanceId;
        readonly toProviderInstanceId: ProviderInstanceId;
        readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
        readonly deltaItems: ReadonlyArray<OrchestrationV2TurnItem>;
        readonly createdAt: DateTime.Utc;
      }) {
        const handoffId = yield* idAllocator.allocate
          .contextHandoff({
            threadId: input.targetThreadId,
            fromProviderInstanceId: input.fromProviderInstanceId,
            toProviderInstanceId: input.toProviderInstanceId,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ContextHandoffPrepareError({
                  threadId: input.targetThreadId,
                  targetRunId: input.targetRunId,
                  fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
                  toProviderThreadId: input.toProviderThreadId,
                  cause,
                }),
            ),
          );
        const coverage = handoffCoverage({
          threadId: input.sourceThreadId,
          coveredRunOrdinals: input.coveredRunOrdinals,
          items: input.deltaItems,
        });
        return {
          id: handoffId,
          transferId: input.transferId,
          threadId: input.targetThreadId,
          targetRunId: input.targetRunId,
          fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
          toProviderThreadId: input.toProviderThreadId,
          coveredRunOrdinals: input.coveredRunOrdinals,
          strategy: "fork_delta_summary",
          status: "ready",
          summaryMessageId: null,
          summaryText: makeForkDeltaSummary(input),
          history: { sources: historySources(input.deltaItems), coverage, omittedItems: 0 },
          createdByProviderInstanceId: null,
          createdAt: input.createdAt,
          updatedAt: input.createdAt,
        } satisfies OrchestrationV2ContextHandoff;
      },
    );

    const prepareProviderHandoff = Effect.fn(
      "orchestrationV2.contextHandoff.prepareProviderHandoff",
    )(function* (input: Parameters<ContextHandoffServiceV2Shape["prepareProviderHandoff"]>[0]) {
      const handoffId = yield* idAllocator.allocate
        .contextHandoff({
          threadId: input.threadId,
          fromProviderInstanceId: input.fromProviderInstanceId,
          toProviderInstanceId: input.toProviderInstanceId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ContextHandoffPrepareError({
                threadId: input.threadId,
                targetRunId: input.targetRunId,
                fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
                toProviderThreadId: input.toProviderThreadId,
                cause,
              }),
          ),
        );
      const coverage = handoffCoverage({
        ...input,
        threadId: input.sourceThreadId ?? input.threadId,
      });
      return {
        id: handoffId,
        transferId: input.transferId,
        threadId: input.threadId,
        targetRunId: input.targetRunId,
        fromProviderThreadIds: Array.from(input.fromProviderThreadIds),
        toProviderThreadId: input.toProviderThreadId,
        coveredRunOrdinals: input.coveredRunOrdinals,
        strategy: input.strategy,
        status: "ready",
        summaryMessageId: null,
        summaryText: coverage,
        history: {
          sources: historySources(input.items),
          coverage,
          omittedItems: input.omittedItems ?? 0,
          ...(input.carry === undefined ? {} : { carry: input.carry }),
        },
        createdByProviderInstanceId: null,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      } satisfies OrchestrationV2ContextHandoff;
    });

    const prepareSideChatContext = Effect.fn(
      "orchestrationV2.contextHandoff.prepareSideChatContext",
    )(function* (input: Parameters<ContextHandoffServiceV2Shape["prepareSideChatContext"]>[0]) {
      const handoffId = yield* idAllocator.allocate
        .contextHandoff({
          threadId: input.threadId,
          fromProviderInstanceId: input.fromProviderInstanceId,
          toProviderInstanceId: input.toProviderInstanceId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ContextHandoffPrepareError({
                threadId: input.threadId,
                targetRunId: input.targetRunId,
                fromProviderThreadIds: [],
                toProviderThreadId: input.toProviderThreadId,
                cause,
              }),
          ),
        );
      return {
        id: handoffId,
        transferId: input.transferId,
        threadId: input.threadId,
        targetRunId: input.targetRunId,
        fromProviderThreadIds: [],
        toProviderThreadId: input.toProviderThreadId,
        coveredRunOrdinals: input.coveredRunOrdinals,
        strategy: "manual_context",
        status: "ready",
        summaryMessageId: null,
        summaryText: makeSideChatContext({
          parentThreadId: input.parentThreadId,
          digest: input.parentItems,
          selectedText: input.selectedText,
        }),
        createdByProviderInstanceId: null,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      } satisfies OrchestrationV2ContextHandoff;
    });

    return ContextHandoffServiceV2.of({
      prepareLegacyImport,
      prepareForkDelta,
      prepareProviderHandoff,
      prepareSideChatContext,
    });
  },
);

export const layer: Layer.Layer<ContextHandoffServiceV2, never, IdAllocator.IdAllocatorV2> =
  Layer.effect(ContextHandoffServiceV2, makeContextHandoffService());
