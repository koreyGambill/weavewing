// @effect-diagnostics nodeBuiltinImport:off -- compares decoded link records across the handoff.
import { firstProfileName } from "../profiles/homes.ts";
import * as NodeUtil from "node:util";
import {
  CommandId,
  type EnvironmentId,
  EventId,
  GroupId,
  GroupMembershipId,
  MAX_GROUP_DOCUMENT_LINKS,
  MAX_SOURCE_CHECK_SNAPSHOTS,
  type SourceCheckSnapshot,
  type Group,
  type GroupMembership,
  isProviderAvailable,
  linkOriginIsFenced,
  OrchestratorMcpFailure,
  ProviderDriverKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextCarry,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2LinkOrigin,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type TurnOrigin,
  ProjectId,
  UNKNOWN_SENDER_EVENT,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type ProviderSessionId,
  type RuntimeMode,
  resolveProjectProviderInstanceEnabled,
  ThreadHandoffAcceptance,
  type ThreadHandoffBlob,
  type ThreadHandoffBlobRequest,
  type ThreadHandoffConversation,
  type ThreadHandoffHistory,
  ThreadHandoffLinkedMessage,
  ThreadTransferTarget,
  type ThreadHandoffLinkedConversation,
  type ThreadHandoffEvidenceReceipt,
  type ThreadHandoffNativeSession,
  ThreadHandoffRecords,
  type ThreadHandoffRecordsReceipt,
  type ThreadHandoffScratchReceipt,
  type ThreadHandoffSibling,
  THREAD_HANDOFF_DOCUMENTS_MAX,
  THREAD_HANDOFF_SIBLING_REPOSITORIES_MAX,
  THREAD_HANDOFF_SIBLINGS_MAX,
  type ThreadHandoffWorkspace,
  type ThreadHandoffWorkspaceReceipt,
  type ThreadHandoffWorkspaceRequest,
  type OrchestrationV2ThreadTransferCommand,
  type ModelSelection,
  type PeerLink,
  type RepositoryIdentity,
  repositoryGroupingKeyOf,
  repositoryGroupingRemoteOf,
  type ServerProvider,
  ThreadId,
  TurnItemId,
  type XwingEnvironmentPullResult,
} from "@weave/contracts";
import { sanitizeBranchFragment, WORKTREE_BRANCH_PREFIX } from "@weave/shared/git";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import { expandHomePath } from "@weave/provider-core/server/pathExpansion";
import * as HostProcess from "@weave/shared/HostProcess";
import * as KeyedLock from "@weave/shared/KeyedLock";
import { isNetworkPath } from "@weave/shared/path";
import { resolveProjectSettings } from "@weave/shared/projectSettings";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { RuntimePolicyV2 } from "../orchestration-v2/RuntimePolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { readWorktreeProvider } from "../git/worktreeProvider.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import * as WorktreeMcpService from "../mcp/WorktreeMcpService.ts";
import { readGroupProjection, recordGroupChange } from "../orchestration-v2/groups/GroupStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import {
  threadStopExpectation,
  threadHasHeldQueuedRun,
  threadUnchangedSince,
  threadWorkInFlight,
} from "../orchestration-v2/threadWork.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { importedProviderThread } from "../project/AgentSessionImporter.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { resolveTarget } from "../pullRequest/pullRequestTarget.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";
import * as ThreadNotes from "../threadNotes/ThreadNotes.ts";
import { AttachedDocuments, persistedLinks } from "../threadWorkspace/AttachedDocuments.ts";
import {
  ExternalDocumentRegistry,
  externalDocumentNamespace,
  validExternalDocumentSnapshot,
} from "../threadWorkspace/externalDocumentRegistry.ts";
import { externalDocumentReadAccess } from "../threadWorkspace/externalDocumentSource.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import * as WorkspaceFiles from "../workspace/WorkspaceFileSystem.ts";
import * as EvidenceTransfer from "./EvidenceTransfer.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";
import * as HandoffImportRecords from "./HandoffImportRecords.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { messageSender, renderTurnOriginText } from "@weave/provider-core/server/turnOriginText";
import { peerText } from "./peerText.ts";
import { withoutUsersChoice, withUnconfirmedUser } from "./unconfirmedRecords.ts";
import { listMatchingLinkedProjects, requireForkAwarePeer } from "./linkedProjects.ts";
import * as NativeSessionTransfer from "./NativeSessionTransfer.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";
import * as XwingEnvironmentPull from "./XwingEnvironmentPull.ts";

/**
 * The most a conversation's messages may hold as a handoff blob, counted decompressed. The import
 * writes them in one transaction, which these caps keep short.
 */
const HISTORY_MAX_BYTES = 16 * 1024 * 1024;
const HISTORY_MAX_MESSAGES = 12_500;
/** The most a thread's records may hold as a handoff blob, counted decompressed. */
const RECORDS_MAX_BYTES = 64 * 1024 * 1024;
/** Tool output never travels, but reading the thread for a handoff loads all of it. */
const TOOL_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;
/** The caps of a conversation sent inline, to a destination that cannot take handoff blobs. */
const INLINE_HISTORY_MAX_BYTES = 1024 * 1024;
const INLINE_HISTORY_MAX_MESSAGES = 2000;
const INLINE_TOO_LARGE =
  "This conversation is too large for the other machine's older version. Update it there, then try again.";
const TOO_LARGE = `This conversation is too large to hand off: it holds more than ${HISTORY_MAX_MESSAGES.toLocaleString("en-US")} messages, or more than ${HISTORY_MAX_BYTES / (1024 * 1024)} MiB of message text.`;
const TOO_MUCH_TOOL_OUTPUT = `This thread holds more than ${TOOL_OUTPUT_MAX_BYTES / (1024 * 1024)} MiB of tool output, too much to read for a handoff.`;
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
const conversationOnlyImported = () =>
  refused(
    "The destination already has this conversation without its files. Fork this thread to continue it there with them.",
  );
const BUSY_MESSAGE =
  "Wait for the thread and its background work to finish before continuing it elsewhere.";
const driverLabel = (driver: string) =>
  driver === "claudeAgent" ? "Claude" : driver === "codex" ? "Codex" : "provider";
const SESSION_STILL_OPEN = "the provider session is still open on the source.";
const REPORTED_NOTICE_PATHS = 5;
const REPORTED_FILTERED_PATHS = 3;
/** Where a handoff puts a repository this machine has no project for, unless Settings names a folder. */
const DEFAULT_CHECKOUT_FOLDER = "~/code";
// The other machine names the folder, so only a plain repository name becomes one.
const CHECKOUT_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
/** How long adding a missing project may spend cloning it. */
const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
// https, ssh and scp-style addresses only: never a local path, file:// or a transport helper.
const CLONEABLE_URL =
  /^(?:https:\/\/|ssh:\/\/|(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9.-]*:(?![\\/:]))/;

/** The repository's own name in a clone address: its last path segment without `.git`. */
function repositoryNameOf(url: string) {
  return url
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .split(/[/:]/)
    .at(-1)
    ?.replace(/\.git$/, "");
}
const ADD_PROJECT = "Add this repository as a project on the other machine, then try again.";
const SEVERAL_PROJECTS =
  "Several projects on the other machine match this repository. Specify a destination project with weave_thread_transfer.";

/**
 * A handoff refused because the thread's files cannot travel to the destination. Sending it again
 * with `workspace: "skip"` moves the conversation alone.
 */
export class ThreadHandoffConversationOnly extends Schema.TaggedError<ThreadHandoffConversationOnly>()(
  "ThreadHandoffConversationOnly",
  { reason: Schema.String },
) {
  override get message(): string {
    return `Conversation only: ${this.reason} Pass workspace: "skip" to continue with the conversation alone.`;
  }
}

type TransferDestination = Pick<
  OrchestrationV2ThreadTransferCommand,
  | "threadId"
  | "destination"
  | "projectId"
  | "stopFirst"
  | "workspace"
  | "nativeSession"
  | "contextCarry"
>;
type HandoffMessages = ReadonlyArray<ThreadHandoffLinkedMessage>;
/** A conversation that lands in a project here, before its messages are read. */
type AdmittedConversation = ThreadHandoffLinkedConversation & { readonly projectId: ProjectId };
/**
 * A conversation arriving for a project here: from a linked server with its messages in a staged
 * blob, or through `weave_thread_transfer` with them inline.
 */
type IncomingConversation =
  | (AdmittedConversation & {
      readonly historyBlob: ThreadHandoffBlob;
      readonly recordsBlob?: ThreadHandoffBlob;
    })
  | (ThreadHandoffConversation & {
      readonly projectId: ProjectId;
      readonly modelSelection?: ModelSelection;
    });
/**
 * A conversation to check, for a project here or for the repository it should land in, and the
 * compressed size and hash of its messages when the source asks for their upload link.
 */
type CheckedConversation = ThreadHandoffLinkedConversation & {
  readonly historyUpload?: typeof ThreadHandoffBlobRequest.Type;
  readonly recordsUpload?: typeof ThreadHandoffBlobRequest.Type;
} & ({ readonly projectId: ProjectId } | { readonly repository: RepositoryIdentity });
type Selection = { readonly instanceId: ProviderInstanceId; readonly model: string };

export class ThreadHandoff extends Context.Service<
  ThreadHandoff,
  {
    /**
     * Continues a thread on a linked machine with its branch, uncommitted edits and evidence
     * folders, and archives it here once the destination's receipt covers what was sent. Refuses
     * with {@link ThreadHandoffConversationOnly} when the files cannot travel, unless
     * `workspace: "skip"` asks for the conversation alone.
     */
    readonly move: (
      input: TransferDestination,
      filesystemRead?: boolean,
    ) => Effect.Effect<
      typeof ThreadTransferTarget.Type,
      OrchestratorMcpFailure | ThreadHandoffConversationOnly
    >;
    /**
     * Imports a conversation from a linked machine, and its workspace when sent: a new Xwing
     * checkout with the edits restored, and the evidence merged without replacing any file.
     * A failed checkout still keeps the conversation, with a notice and a receipt that says so.
     */
    readonly receive: (
      input: IncomingConversation,
      source: OrchestrationV2LinkedSender,
      origin: OrchestrationV2LinkOrigin,
      interactionMode: ProviderInteractionMode,
      workspace?: ThreadHandoffWorkspace,
      /** The broadest runtime mode the link allows this call; the thread never runs above it. */
      linkRuntimeMode?: RuntimeMode,
      pairedEnvironment?: EnvironmentId,
    ) => Effect.Effect<typeof ThreadTransferTarget.Type, OrchestratorMcpFailure>;
    /**
     * Checks whether the destination can import the conversation. With `workspace`, answers
     * whether a workspace would be taken, and issues upload links for its blobs. Given a
     * `repository` in place of a project, it first finds this machine's project for it, or
     * registers or clones its checkout under the folder for new projects, and answers with it.
     */
    readonly check: (
      input: CheckedConversation,
      source: OrchestrationV2LinkedSender,
      origin: OrchestrationV2LinkOrigin,
      workspace?: typeof ThreadHandoffWorkspaceRequest.Type,
      linkRuntimeMode?: RuntimeMode,
    ) => Effect.Effect<typeof ThreadHandoffAcceptance.Type, OrchestratorMcpFailure>;
  }
>()("weave/peer/ThreadHandoff") {}

/**
 * The conversation as messages another machine can import. A rewind's summary travels in place of
 * the turns it removed; a fork reads its parent's from the item. User-role messages name their
 * sender. For a destination that would take each of them for the user's, the text says it too.
 */
function historyMessages(
  projection: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems" | "contextHandoffs">,
  here: EnvironmentId,
  destination: {
    readonly environmentId: EnvironmentId;
    readonly inline: boolean;
    readonly keepsSenders: boolean;
  },
): HandoffMessages {
  const sent = (text: string, sender: TurnOrigin) => {
    // The destination may know a thread of its own again. No other computer is named to it.
    const origin = ownOrigin(sender, (computer) =>
      computer === destination.environmentId ? computer : here,
    );
    return {
      text: destination.keepsSenders ? text : renderTurnOriginText(origin, text, null, null),
      ...(destination.inline ? {} : { origin }),
    };
  };
  const summaries = new Map(
    projection.contextHandoffs.flatMap((handoff) =>
      handoff.strategy === "checkpoint_summary"
        ? [[handoff.id, handoff.status === "ready" ? handoff.summaryText : undefined] as const]
        : [],
    ),
  );
  return projection.visibleTurnItems.flatMap(({ item }) => {
    const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
    if (item.type === "user_message" || item.type === "assistant_message") {
      return [
        {
          role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
          ...(item.type === "user_message"
            ? sent(item.text, sentOrigin(item, here))
            : { text: item.text }),
          createdAt,
        },
      ];
    }
    const summary =
      item.type !== "handoff" || item.strategy !== "checkpoint_summary"
        ? undefined
        : summaries.has(item.contextHandoffId)
          ? summaries.get(item.contextHandoffId)
          : item.summary;
    return summary === undefined
      ? []
      : [
          {
            role: "user" as const,
            ...sent(summary, { kind: "system", event: "summary of earlier turns" }),
            createdAt,
          },
        ];
  });
}

const IMPORT_PREFIX = "thread-handoff";
/** Room for the nested ids of delegated threads. */
const THREAD_ID_MAX_LENGTH = 512;
const UNKNOWN_SENDER = { kind: "system", event: UNKNOWN_SENDER_EVENT } as const;

/** Who sent a message here, also for one stored before messages kept their origin. */
function sentOrigin(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
  here: EnvironmentId,
): TurnOrigin {
  if (messageSender(item) === null)
    // Imports from before senders travelled marked everyone's words as the user's.
    return item.origin === undefined && item.id.startsWith(`${IMPORT_PREFIX}:`)
      ? UNKNOWN_SENDER
      : { kind: "user" };
  if (item.origin !== undefined && item.origin.kind !== "user") return item.origin;
  if (item.scheduledTaskId !== undefined) return { kind: "scheduled-task", title: "" };
  const thread =
    item.linkedSender ??
    (item.senderThreadId === undefined
      ? undefined
      : { environmentId: here, threadId: item.senderThreadId, title: "" });
  return thread === undefined ? UNKNOWN_SENDER : { kind: "thread", event: "message", ...thread };
}

/**
 * A sender as a machine may name it to another, applied when sending and again when receiving.
 * `computerOf` decides which computer a thread it names counts as being on. References to messages
 * and parents are left out. What was altered to look like something else is unknown.
 */
function ownOrigin(
  origin: TurnOrigin | undefined,
  computerOf: (claimed: EnvironmentId, threadId: ThreadId) => EnvironmentId,
): TurnOrigin {
  switch (origin?.kind) {
    case undefined:
      return UNKNOWN_SENDER;
    case "user":
      return { kind: "user" };
    case "thread":
    case "subagent": {
      const { threadId } = origin;
      if (threadId.length > THREAD_ID_MAX_LENGTH || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(threadId))
        return UNKNOWN_SENDER;
      const sender = {
        title: peerText(origin.title),
        threadId,
        environmentId: computerOf(origin.environmentId, threadId),
      };
      return origin.kind === "thread"
        ? { kind: "thread", event: "message", ...sender }
        : { kind: "subagent", event: origin.event, ...sender };
    }
    case "scheduled-task":
      return {
        kind: "scheduled-task",
        title: peerText(origin.title),
        ...(origin.writtenBy === undefined ? {} : { writtenBy: origin.writtenBy }),
      };
    case "wake":
      // Its thread id would name nothing on this computer.
      return { kind: "wake", detail: peerText(origin.detail) };
    case "system":
      return peerText(origin.event) === origin.event
        ? { kind: "system", event: origin.event }
        : UNKNOWN_SENDER;
  }
}

/**
 * Whether what a link brings may name the user as its author. A full-access link's agents already
 * run as the user here; no other computer may say what the user wrote, answered or decided.
 */
const mayNameUser = (
  origin: OrchestrationV2LinkOrigin,
  source: EnvironmentId,
  paired: EnvironmentId | undefined,
) => paired === source && !linkOriginIsFenced(origin);

/**
 * Whether a sender says more than which agent wrote the message. Weavewing speaks for schedules and
 * wakes too, and a stop of the user's named as one would not make an agent ask first.
 */
const claimsTrust = (origin: TurnOrigin | undefined) =>
  origin?.kind !== "thread" && origin?.kind !== "subagent";

/** What decides a carried session's outcome, so a retry with the same session replays it. */
function nativeSessionIdentity(session: ThreadHandoffNativeSession) {
  return new TextEncoder().encode(
    JSON.stringify([
      session.driver,
      session.providerInstanceId,
      session.nativeId,
      session.model,
      session.files.map((file) => [file.role, file.name ?? null, file.blob.sha256]),
    ]),
  );
}

function importIdentity(input: AdmittedConversation, source: OrchestrationV2LinkedSender) {
  return new TextEncoder().encode(
    JSON.stringify([
      source.environmentId,
      source.threadId,
      input.projectId,
      input.title,
      input.history.sha256,
    ]),
  );
}

/**
 * Records as they travel: message ids name messages only on the machine that wrote them, and
 * link states are read fresh where the records are shown. A design or visual question travels as
 * a plain question, because its mock pages stay on this machine.
 */
function withoutMessageRefs(
  records: ThreadHandoffRecords,
  questionTargets?: ReadonlyMap<GroupId, GroupId>,
): ThreadHandoffRecords {
  return {
    ...records,
    questions: records.questions.map(
      ({
        sentInMessageId: _sent,
        discussedInMessageId: _discussed,
        settledFromMessageId: _settled,
        design: _design,
        visual: _visual,
        targetGroupId,
        ...question
      }) => {
        const target =
          targetGroupId === undefined ? undefined : questionTargets?.get(targetGroupId);
        return target === undefined ? question : { ...question, targetGroupId: target };
      },
    ),
    checklist: {
      ...records.checklist,
      items: records.checklist.items.map(
        ({
          settledFromMessageId: _settled,
          discussedInMessageId: _discussed,
          linkStates: _states,
          ...item
        }) => item,
      ),
    },
  };
}

/** Records as the destination checked them, with the sha256 of the JSON they arrived as. */
interface IncomingRecords {
  readonly source: { readonly environmentId: EnvironmentId; readonly label: string };
  /** Without the user's name on anything, unless `namesUser`. */
  readonly records: ThreadHandoffRecords;
  readonly namesUser: boolean;
  readonly sha256: string;
}

/** The part of the records a thread's workspace holds. */
const carriedWorkspace = (records: ThreadHandoffRecords): ThreadWorkspace.CarriedRecords => ({
  questions: records.questions,
  items: records.checklist.items,
  artifacts: records.artifacts,
  summaryNotes: records.checklist.summaryNotes,
  ...(records.checklist.brief === undefined ? {} : { brief: records.checklist.brief }),
  childPreamble: records.checklist.childPreamble,
  ...(records.checklist.lastTaskRef !== undefined && {
    lastTaskRef: records.checklist.lastTaskRef,
  }),
});

const needsPrivateSummary = (
  metadata: NonNullable<ThreadHandoffRecords["documents"]>[number]["metadata"],
) => (metadata?.userChoice ?? metadata?.choice) === "summary";

export function coversHandoffDocuments(
  documents: NonNullable<ThreadHandoffRecords["documents"]>,
  sha256: string,
  receipt: ThreadHandoffRecordsReceipt | undefined,
) {
  if (receipt?.sha256 !== sha256 || receipt.documents?.length !== documents.length) return false;
  const outcomes = new Map(
    receipt.documents.map((entry) => [JSON.stringify([entry.groupId, entry.linkId]), entry]),
  );
  return (
    outcomes.size === documents.length &&
    documents.every((requirement) => {
      const key = JSON.stringify([requirement.groupId, requirement.linkId]);
      const outcome = outcomes.get(key);
      outcomes.delete(key);
      return (
        (!needsPrivateSummary(requirement.metadata) ||
          (requirement.summary !== undefined &&
            outcome?.summaryVersion?.summaryRevision === requirement.summary.summaryRevision &&
            outcome.summaryVersion.sourceRevision === requirement.summary.sourceRevision)) &&
        requirement.contentVersion !== undefined &&
        outcome?.outcome === "installed" &&
        NodeUtil.isDeepStrictEqual(outcome.metadata, requirement.metadata) &&
        outcome.revision === requirement.revision &&
        outcome.contentVersion === requirement.contentVersion
      );
    })
  );
}

function recordsReceiptOf(
  records: ThreadHandoffRecords,
  sha256: string,
): ThreadHandoffRecordsReceipt {
  return {
    sha256,
    questions: records.questions.length,
    openQuestions: records.questions.filter(
      (question) => question.state === "open" || question.state === "deferred",
    ).length,
    checklistItems: records.checklist.items.length,
    artifacts: records.artifacts.length,
    notes: records.notes.trim() !== "",
    pullRequests: records.pullRequests.length,
  };
}

const RecordsJson = Schema.fromJsonString(ThreadHandoffRecords);
const encodeRecords = Schema.encodeEffect(RecordsJson);
const encodeGroupIdentity = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, Schema.String])),
);
const decodeRecords = Schema.decodeUnknownEffect(RecordsJson);

const MessagesJson = Schema.fromJsonString(Schema.Array(ThreadHandoffLinkedMessage));
const encodeMessages = Schema.encodeEffect(MessagesJson);
const decodeMessages = Schema.decodeUnknownEffect(MessagesJson);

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

/**
 * Whether a JSON array holds more than `limit` values, scanning its bytes only until it knows.
 * Multibyte UTF-8 never contains these ASCII bytes, so the scan is safe on raw bytes.
 */
function arrayRecordsPast(json: Uint8Array, limit: number) {
  let depth = 0;
  let records = 0;
  let inString = false;
  let expectingValue = false;
  for (let index = 0; index < json.length; index++) {
    const byte = json[index]!;
    if (inString) {
      if (byte === 0x5c) index++;
      else if (byte === 0x22) inString = false;
      continue;
    }
    // Whitespace: space, tab, newline, carriage return.
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    if (depth === 1 && expectingValue && byte !== 0x5d) {
      if (++records > limit) return true;
      expectingValue = false;
    }
    if (byte === 0x22) inString = true;
    else if (byte === 0x7b || byte === 0x5b) {
      depth++;
      if (depth === 1) expectingValue = true;
    } else if (byte === 0x7d || byte === 0x5d) depth--;
    else if (byte === 0x2c && depth === 1) expectingValue = true;
  }
  return false;
}

const hasValidTimestamps = (messages: HandoffMessages) =>
  messages.every((message) => Option.isSome(DateTime.make(message.createdAt)));

/** The Xwing environments a thread's own checkout belongs to, which its other edits exclude. */
function ownEnvironments(thread: OrchestrationV2AppThread) {
  const fromPath = thread.worktreePath?.match(/\/\.xwing\/envs\/([A-Za-z0-9_-]+)\//)?.[1];
  const fromNumber =
    thread.developmentEnvironment?.number != null
      ? String(thread.developmentEnvironment.number)
      : undefined;
  return [
    ...new Set(
      [thread.developmentEnvironment?.xwingEnvironmentId, fromNumber, fromPath].filter(
        (id): id is string => id !== undefined,
      ),
    ),
  ];
}

/** Extracts `<home>/.xwing/envs/<envRef>` from a checkout path inside an Xwing environment, or null. */
function xwingEnvRootFromPath(checkoutPath: string | null | undefined): string | null {
  if (checkoutPath == null) return null;
  const match = /^(.+\/\.xwing\/envs\/[A-Za-z0-9_-]+)(?:\/|$)/.exec(checkoutPath);
  return match?.[1] ?? null;
}

/** Why a destination's receipt does not cover the workspace sent, or null when it does. */
function uncovered(
  sent: ThreadHandoffWorkspace,
  landed: typeof ThreadTransferTarget.Type,
  label: string,
): string | null {
  if (landed.workspace === undefined || landed.workspace === null) {
    return `${label} did not confirm it received this thread's files, so this thread stays here.`;
  }
  if (landed.workspace.worktreePath === null) {
    return `${label} has the conversation, but could not check out the files${landed.workspace.problem === undefined ? "." : `: ${landed.workspace.problem}`} This thread stays here with them.`;
  }
  if (sent.evidence !== undefined && landed.evidence === undefined) {
    return `${label} did not confirm it received the evidence folders, so this thread stays here.`;
  }
  if (sent.scratch !== undefined && landed.scratch === undefined) {
    return `${label} did not confirm it received the scratch folder, so this thread stays here.`;
  }
  const notLanded = siblingsNotLanded(sent.siblings ?? [], landed.siblings ?? []);
  if (notLanded.length > 0) {
    return `${label} did not land the work of other Xwing environments (${listed(notLanded)}), so this thread stays here with it. Continue it on ${label} again to finish them.`;
  }
  return null;
}

const listed = (paths: ReadonlyArray<string>) => {
  const shown = paths.slice(0, REPORTED_NOTICE_PATHS).map(peerText).join(", ");
  return paths.length <= REPORTED_NOTICE_PATHS
    ? shown
    : `${shown} and ${paths.length - REPORTED_NOTICE_PATHS} more`;
};

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const CLOSING_COUNT = /^and (\d+) more$/;

/** How many paths a capped list stands for, counting its closing `and N more`. */
const listedCount = (paths: ReadonlyArray<string>) =>
  paths.reduce((sum, entry) => sum + Number(CLOSING_COUNT.exec(entry)?.[1] ?? 1), 0);

/** Formats a path list that may already end with `and N more`, showing up to `REPORTED_NOTICE_PATHS`. */
const listedCapped = (paths: ReadonlyArray<string>) => {
  const total = listedCount(paths);
  const shown = paths
    .filter((entry) => !CLOSING_COUNT.test(entry))
    .slice(0, REPORTED_NOTICE_PATHS)
    .map(peerText);
  return total <= shown.length
    ? shown.join(", ")
    : `${shown.join(", ")} and ${total - shown.length} more`;
};

function missingDocumentsLine(records: ThreadHandoffRecordsReceipt | undefined) {
  const missing = records?.documents?.filter(({ outcome }) => outcome === "missing") ?? [];
  if (missing.length === 0) return null;
  const labels = missing.slice(0, 5).map(({ metadata, linkId }) => {
    const source = metadata?.source;
    const label =
      source?.kind === "project"
        ? source.path
        : source?.kind === "external-reference"
          ? source.label
          : source?.kind === "artifact"
            ? source.id
            : undefined;
    return peerText(label ?? linkId);
  });
  const remaining = missing.length - labels.length;
  const summary = missing.some(({ metadata }) => needsPrivateSummary(metadata));
  return `Document links still need their originals or saved summaries: ${labels.join(", ")}${remaining === 0 ? "" : ` and ${remaining} more`}.${summary ? " Private summaries were not imported." : ""}`;
}

/** One line naming the records a thread holds, or null when it holds none. */
function recordsLine(records: ThreadHandoffRecordsReceipt | undefined) {
  if (records === undefined) return null;
  const parts = [
    records.groups === undefined ? null : counted(records.groups, "goal or arc"),
    records.documents === undefined
      ? null
      : `${records.documents.filter(({ outcome }) => outcome === "installed").length} of ${records.documents.length} attached documents recovered`,
    records.questions === 0
      ? null
      : `${counted(records.questions, "question card")}${records.openQuestions === 0 ? "" : ` (${records.openQuestions} still open)`}`,
    records.checklistItems === 0 ? null : counted(records.checklistItems, "checklist item"),
    records.artifacts === 0 ? null : counted(records.artifacts, "artifact"),
    records.notes ? "its notes" : null,
    records.pullRequests === 0 ? null : counted(records.pullRequests, "linked pull request"),
  ].filter((part) => part !== null);
  const dropped =
    records.droppedPullRequests === undefined
      ? ""
      : ` ${counted(records.droppedPullRequests, "linked pull request")} stayed behind, because ${records.droppedPullRequests === 1 ? "its link does" : "their links do"} not name the pull request sent.`;
  return parts.length === 0 && dropped === ""
    ? null
    : `- ${parts.length === 0 ? "No records." : `${parts.join(", ")}.`}${dropped}`;
}

/**
 * What names a sibling's work: its environment and each repository's commits. Bundles of the
 * same commits need not be byte for byte the same, so their hashes are left out.
 */
const siblingKey = (sibling: ThreadHandoffSibling) =>
  JSON.stringify([
    sibling.xwingEnvironmentId,
    sibling.repositories.map((repository) => [
      repository.name,
      repository.repositoryKey,
      repository.branch,
      repository.tip,
      repository.snapshot,
    ]),
  ]);

const landedWholeFor = (sibling: ThreadHandoffSibling, result: XwingEnvironmentPullResult) =>
  result.repositories.every((repository) => repository.status === "pulled") &&
  (sibling.evidence === undefined || result.evidence !== undefined) &&
  (sibling.scratch === undefined || result.scratch !== undefined);

/**
 * The sent sibling repositories (and any sibling `.evidence` / `.scratch`) a destination's receipt
 * does not report as landed, each matched by its repository, branch and commits, never by display name.
 */
export function siblingsNotLanded(
  sent: ReadonlyArray<ThreadHandoffSibling>,
  landed: ReadonlyArray<XwingEnvironmentPullResult>,
) {
  return sent.flatMap((sibling) => {
    const result = landed.find(
      (entry) => entry.source.xwingEnvironmentId === sibling.xwingEnvironmentId,
    );
    const label = sibling.number ?? sibling.xwingEnvironmentId;
    const missingRepos = sibling.repositories.flatMap((repository) =>
      result?.repositories.some(
        (entry) =>
          entry.status === "pulled" &&
          entry.repositoryKey === repository.repositoryKey &&
          entry.sourceBranch === repository.branch &&
          entry.tip === repository.tip &&
          entry.uncommittedEdits === repository.snapshot,
      ) === true
        ? []
        : [`${label}/${peerText(repository.name)}`],
    );
    const missingExtras = [
      ...(sibling.evidence !== undefined && result?.evidence === undefined
        ? [`${label}/.evidence`]
        : []),
      ...(sibling.scratch !== undefined && result?.scratch === undefined
        ? [`${label}/.scratch`]
        : []),
    ];
    return [...missingRepos, ...missingExtras];
  });
}

const siblingName = (sibling: XwingEnvironmentPullResult) =>
  `Xwing environment ${sibling.source.number ?? sibling.source.xwingEnvironmentId} (${sibling.source.name})`;

// Only ids this plain go into a call a reader copies; any other id is still listed by name.
const PULLABLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * One pull call per environment, for the first few ids safe to quote, from the machine this one's
 * own link names; none without that link.
 */
function pullCalls(sourceEnvironmentId: string | null, environments: ReadonlyArray<string>) {
  if (sourceEnvironmentId === null || !PULLABLE_ID.test(sourceEnvironmentId)) return "";
  const calls = environments
    .slice(0, REPORTED_NOTICE_PATHS)
    .filter((id) => PULLABLE_ID.test(id))
    .map(
      (id) =>
        `\n- \`weave_xwing_environment_pull ${JSON.stringify({ source: sourceEnvironmentId, xwingEnvironment: id })}\``,
    );
  return calls.join("");
}

/** What a destination thread says about what came with it, and what did not. */
function workspaceNotice(input: {
  readonly sourceLabel: string;
  /** The source as this machine's own link to it names it, or null without such a link. */
  readonly sourceEnvironmentId: string | null;
  readonly repositoryPath: string;
  readonly receipt: ThreadHandoffWorkspaceReceipt;
  readonly environmentRootPath: string | null;
  readonly plan: { readonly commit: string; readonly restoreSnapshot: string | null };
  readonly evidence: ThreadHandoffEvidenceReceipt | undefined;
  readonly envEvidencePath: string | null;
  readonly evidenceProblem: string | null;
  readonly skippedEvidenceFolders: ReadonlyArray<string>;
  readonly scratch: ThreadHandoffScratchReceipt | undefined;
  readonly scratchProblem: string | null;
  readonly skippedScratchFolders: ReadonlyArray<string>;
  readonly records: ThreadHandoffRecordsReceipt | undefined;
  readonly siblings: ReadonlyArray<XwingEnvironmentPullResult>;
  readonly otherEnvironments: ReadonlyArray<string>;
  /** The driver whose provider session the next turn resumes, or null. */
  readonly nativeRestored: string | null;
  /** Why a sent provider session was not restored, or null when it was or none was sent. */
  readonly nativeProblem: string | null;
  /** The thread's runtime mode here and on the source, when the source sent it. */
  readonly runtimeMode: { readonly here: RuntimeMode; readonly source: RuntimeMode } | null;
}) {
  const { receipt, plan } = input;
  const source = peerText(input.sourceLabel);
  const filtered = input.evidence?.filtered ?? [];
  const filteredCount = listedCount(filtered);
  const skippedFolderCount = listedCount(input.skippedEvidenceFolders);
  const scratchFiltered = input.scratch?.filtered ?? [];
  const scratchFilteredCount = listedCount(scratchFiltered);
  const skippedScratchCount = listedCount(input.skippedScratchFolders);
  const siblingFailures = input.siblings.flatMap((sibling) =>
    sibling.repositories.flatMap((repository) =>
      repository.status === "pulled"
        ? []
        : [`${siblingName(sibling)}, ${repository.name}: ${repository.reason}`],
    ),
  );
  const siblingExtrasLines = input.siblings.flatMap((sibling) => {
    const pulled = sibling.repositories.find((repository) => repository.status === "pulled");
    const siblingRoot =
      pulled === undefined
        ? null
        : (xwingEnvRootFromPath(pulled.worktreePath) ??
          pulled.worktreePath.slice(0, pulled.worktreePath.lastIndexOf("/")));
    const parts = [
      sibling.evidence === undefined
        ? null
        : `${counted(sibling.evidence.merged, "evidence file")}${siblingRoot === null ? "" : ` at ${siblingRoot}/.evidence`}`,
      sibling.scratch === undefined
        ? null
        : `${counted(sibling.scratch.merged, "scratch file")}${siblingRoot === null ? "" : ` at ${siblingRoot}/.scratch`}`,
    ].filter((part): part is string => part !== null);
    return parts.length === 0 ? [] : [`- ${siblingName(sibling)} files: ${parts.join(", ")}.`];
  });
  const carried = [
    receipt.worktreePath === null
      ? null
      : `- Branch '${peerText(receipt.branch)}', checked out at ${receipt.worktreePath}${plan.restoreSnapshot === null ? "" : " with its uncommitted edits"}.`,
    ...input.siblings.flatMap((sibling) =>
      sibling.repositories.flatMap((repository) =>
        repository.status !== "pulled"
          ? []
          : [
              `- ${siblingName(sibling)}${sibling.environment === undefined ? "" : `, now environment ${sibling.environment.number ?? sibling.environment.xwingEnvironmentId} here`}: ${repository.name} on '${repository.branch}' at ${repository.worktreePath}${repository.uncommittedEdits ? " with its uncommitted edits" : ""}.`,
            ],
      ),
    ),
    ...siblingExtrasLines,
    input.evidence === undefined
      ? null
      : `- ${counted(input.evidence.merged, "evidence file")}${input.envEvidencePath === null ? "" : ` (environment evidence at ${input.envEvidencePath})`}.`,
    input.scratch === undefined
      ? null
      : `- ${counted(input.scratch.merged, "scratch file")}${input.environmentRootPath === null ? "" : ` at ${input.environmentRootPath}/.scratch`}.`,
    recordsLine(input.records),
    input.nativeRestored === null
      ? null
      : `- The ${driverLabel(input.nativeRestored)} session, which the next turn resumes.`,
  ].filter((line) => line !== null);
  const missingDocuments = missingDocumentsLine(input.records);
  const lines = [
    carried.length === 0 ? null : `Carried from ${source}:\n${carried.join("\n")}`,
    receipt.worktreePath === null
      ? `The files arrived, but no checkout was made: ${receipt.problem ?? "the checkout failed."} The commits are in ${input.repositoryPath}: \`git branch ${peerText(receipt.branch)} ${plan.commit}\` recreates the branch${plan.restoreSnapshot === null ? "" : `, and commit ${plan.restoreSnapshot} holds the uncommitted edits`}.`
      : null,
    receipt.renamedFrom === undefined
      ? null
      : `Branch '${peerText(receipt.renamedFrom)}' already exists here, so this work is on '${peerText(receipt.branch)}'.`,
    missingDocuments,
    input.evidenceProblem,
    input.evidence === undefined || input.evidence.skipped.length === 0
      ? null
      : `These evidence files were already present when this attempt ran and were kept as they were: ${listed(input.evidence.skipped)}.`,
    filteredCount === 0
      ? null
      : `${counted(filteredCount, "evidence file")} stayed on ${source}, such as ${filtered
          .filter((entry) => !CLOSING_COUNT.test(entry))
          .slice(0, REPORTED_FILTERED_PATHS)
          .map(peerText)
          .join(", ")}.`,
    skippedFolderCount === 0
      ? null
      : `${counted(skippedFolderCount, "evidence folder")} could not be carried in full and stayed on ${source}: ${listedCapped(input.skippedEvidenceFolders)}.`,
    input.scratchProblem,
    input.scratch === undefined || input.scratch.skipped.length === 0
      ? null
      : `These scratch files were already present when this attempt ran and were kept as they were: ${listed(input.scratch.skipped)}.`,
    scratchFilteredCount === 0
      ? null
      : `${counted(scratchFilteredCount, "scratch file")} stayed on ${source}, such as ${scratchFiltered
          .filter((entry) => !CLOSING_COUNT.test(entry))
          .slice(0, REPORTED_FILTERED_PATHS)
          .map(peerText)
          .join(", ")}.`,
    skippedScratchCount === 0
      ? null
      : `${counted(skippedScratchCount, "scratch path")} could not be carried in full and stayed on ${source}: ${listedCapped(input.skippedScratchFolders)}.`,
    siblingFailures.length === 0
      ? null
      : `Some work from other Xwing environments did not land here, and stays on ${source}: ${siblingFailures.join("; ")}`,
    input.otherEnvironments.length === 0
      ? null
      : `On ${source}, this thread also worked in Xwing environments ${listed(input.otherEnvironments)}, which stay there: they hold no unpushed or uncommitted work, or it could not travel. An agent here can copy one with weave_xwing_environment_pull, which needs this machine's own link to ${source} with full access.${pullCalls(input.sourceEnvironmentId, input.otherEnvironments)}`,
    input.nativeProblem,
    input.runtimeMode === null || input.runtimeMode.here === input.runtimeMode.source
      ? null
      : `Runs at ${input.runtimeMode.here} here, narrower than ${input.runtimeMode.source} on ${source}.`,
  ].filter((line) => line !== null);
  return {
    message: lines.join("\n\n"),
    level:
      receipt.worktreePath === null ||
      input.evidenceProblem !== null ||
      skippedFolderCount > 0 ||
      input.scratchProblem !== null ||
      skippedScratchCount > 0 ||
      siblingFailures.length > 0 ||
      missingDocuments !== null
        ? ("warning" as const)
        : ("info" as const),
  };
}

/** The native session a handoff could carry, before its files are read. */
interface NativeCandidate {
  readonly driver: NativeSessionTransfer.NativeSessionDriver;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly providerSessionId: OrchestrationV2ProviderThread["providerSessionId"];
  readonly nativeId: string;
}

/**
 * The thread's native session when the destination imports its driver, why it stays here, or
 * null when the thread has none to carry. A Claude rollback head or a rewind its session has not
 * taken yet lives only in this machine's records, so that session would resume past it there.
 */
function nativeCandidate(
  projection: OrchestrationV2ThreadProjection,
  destinationDrivers: ReadonlyArray<string>,
): NativeCandidate | { readonly driver: string; readonly skipped: string } | null {
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  const ref = providerThread?.nativeThreadRef;
  if (providerThread === undefined || ref?.strength !== "strong" || ref.nativeId === null) {
    return null;
  }
  const driver = providerThread.driver;
  if (
    !NativeSessionTransfer.isNativeSessionDriver(driver) ||
    !destinationDrivers.includes(driver)
  ) {
    return null;
  }
  const pendingRewind = projection.contextHandoffs.some(
    (handoff) =>
      handoff.strategy === "checkpoint_summary" &&
      handoff.status === "ready" &&
      handoff.delivery === undefined &&
      handoff.toProviderThreadId === providerThread.id,
  );
  if (providerThread.nativeConversationHeadRef !== null || pendingRewind) {
    return { driver, skipped: "its last rollback or rewind has not reached it yet." };
  }
  return {
    driver,
    providerInstanceId: providerThread.providerInstanceId,
    providerThreadId: providerThread.id,
    providerSessionId: providerThread.providerSessionId,
    nativeId: ref.nativeId,
  };
}

/** Whether the thread's runs and native session are still what a candidate was chosen from. */
function sameNativeState(
  chosen: OrchestrationV2ThreadProjection,
  latest: OrchestrationV2ThreadProjection,
  drivers: ReadonlyArray<string>,
) {
  const before = nativeCandidate(chosen, drivers);
  const after = nativeCandidate(latest, drivers);
  return (
    before !== null &&
    after !== null &&
    !("skipped" in before) &&
    !("skipped" in after) &&
    before.providerThreadId === after.providerThreadId &&
    before.nativeId === after.nativeId &&
    latest.runs.length === chosen.runs.length &&
    latest.runs.every((run, index) => run.status === chosen.runs[index]?.status)
  );
}

/**
 * Why a thread here could not run on `provider` in `projectId` with the handoff's runtime mode, as
 * the end of a sentence about it, or null when it could.
 */
function unusableHere(
  provider: ServerProvider | undefined,
  currentSettings: Parameters<typeof resolveProjectProviderInstanceEnabled>[0],
  projectId: ProjectId,
  runtimeMode: RuntimeMode,
) {
  if (provider === undefined) return "is not set up here";
  if (!provider.enabled) return "is turned off here";
  if (!provider.installed) return "is not installed here";
  if (!isProviderAvailable(provider)) return "is unavailable here";
  if (provider.auth.status === "unauthenticated") return "is signed out here";
  if (
    provider.supportedRuntimeModes?.length &&
    !provider.supportedRuntimeModes.includes(runtimeMode)
  ) {
    return runtimeMode === "approval-required"
      ? "cannot ask for approval here"
      : `cannot run at ${runtimeMode} here`;
  }
  if (!resolveProjectProviderInstanceEnabled(currentSettings, projectId, provider.instanceId)) {
    return "is turned off for this project";
  }
  return null;
}

const usableHere = (
  provider: ServerProvider,
  currentSettings: Parameters<typeof resolveProjectProviderInstanceEnabled>[0],
  projectId: ProjectId,
  runtimeMode: RuntimeMode,
) => unusableHere(provider, currentSettings, projectId, runtimeMode) === null;

/**
 * Why this machine would not take a provider session of this shape, or null when it would. The
 * sizes are compressed, so this refuses only what is surely too large; `take` enforces the caps
 * on the decompressed files.
 */
function nativeSessionRefusal(
  request: NonNullable<(typeof ThreadHandoffWorkspaceRequest.Type)["nativeSession"]>,
) {
  if (!NativeSessionTransfer.isNativeSessionDriver(request.driver)) {
    return "This machine does not import that provider's sessions.";
  }
  const total = request.files.reduce((sum, file) => sum + file.sizeBytes, 0);
  return request.files.length > NativeSessionTransfer.NATIVE_SESSION_FILES_MAX ||
    request.files.some(
      (file) => file.sizeBytes > NativeSessionTransfer.NATIVE_SESSION_FILE_MAX_BYTES,
    ) ||
    total > NativeSessionTransfer.NATIVE_SESSION_MAX_BYTES
    ? "The provider session is larger than this machine takes."
    : null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  /** A thread from another computer always arrives in the first profile. */
  const arrivingSettings = settings
    .settingsOfHome({ homeProfileId: undefined })
    .pipe(Effect.mapError(unavailable));
  const links = yield* PeerLinks.PeerLinks;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sink = yield* EventSink.EventSinkV2;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const digest = yield* Digest.Digest;
  const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
  const blobs = yield* HandoffBlobs.HandoffBlobs;
  const evidence = yield* EvidenceTransfer.EvidenceTransfer;
  const records = yield* HandoffImportRecords.HandoffImportRecords;
  const worktrees = yield* WorktreeMcpService.WorktreeMcpService;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  const natives = yield* NativeSessionTransfer.NativeSessionTransfer;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const repositories = yield* SourceControlRepositoryService.SourceControlRepositoryService;
  const workspaces = yield* ThreadWorkspace.ThreadWorkspace;
  const workspaceFiles = yield* Effect.serviceOption(WorkspaceFiles.WorkspaceFileSystem);
  const notes = yield* ThreadNotes.ThreadNotes;
  const pulls = yield* XwingEnvironmentPull.XwingEnvironmentPull;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const locks = yield* KeyedLock.make<ThreadId>();
  const checkoutLocks = yield* KeyedLock.make<string>();

  const externalDocuments = Option.getOrUndefined(
    yield* Effect.serviceOption(ExternalDocumentRegistry),
  );
  const privateDocuments = Option.getOrUndefined(yield* Effect.serviceOption(AttachedDocuments));
  const managedFolders = Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders));
  const runtimePolicy = Option.getOrUndefined(yield* Effect.serviceOption(RuntimePolicyV2));
  const summaryScope = Effect.fn("ThreadHandoff.summaryScope")(function* (
    thread: OrchestrationV2AppThread,
    root: string,
  ) {
    if (runtimePolicy === undefined) return undefined;
    const policy = yield* runtimePolicy
      .resolve({ thread, modelSelection: thread.modelSelection })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (policy?.cwd == null || policy.cwd !== root) return undefined;
    return {
      thread: { environmentId: yield* environment.getEnvironmentId, threadId: thread.id },
      project: { id: thread.projectId, root },
      sandboxPolicy: policy.sandboxPolicy,
      runtimeMode: policy.runtimeMode,
    };
  });

  const projectDocumentVersion = Effect.fn("ThreadHandoff.projectDocumentVersion")(function* (
    checkout: string,
    relativePath: string,
  ) {
    if (Option.isNone(workspaceFiles) || !path.isAbsolute(checkout) || isNetworkPath(checkout))
      return undefined;
    const file = yield* workspaceFiles.value
      .readFile({ cwd: checkout, relativePath, allowMissing: true }, { exactWorkspaceFile: true })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (file === undefined || file.exists === false || file.truncated) return undefined;
    return Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(file.contents)));
  });

  const sourceDocuments = Effect.fn("ThreadHandoff.sourceDocuments")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) {
    const scope = { environmentId, threadId };
    const projection = yield* readGroupProjection(sql, scope, true).pipe(
      Effect.mapError(unavailable),
    );
    return persistedLinks(projection, scope).sort(
      (a, b) => a.groupId.localeCompare(b.groupId) || a.id.localeCompare(b.id),
    );
  });

  const sourceGroups = Effect.fn("ThreadHandoff.sourceGroups")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) {
    const projection = yield* readGroupProjection(sql, { environmentId, threadId }, true).pipe(
      Effect.mapError(unavailable),
    );
    const groups = new Map(projection.groups.map((group) => [group.id, group]));
    const members = new Set(
      projection.memberships
        .filter(
          (link) =>
            link.thread.environmentId === environmentId &&
            link.thread.threadId === threadId &&
            link.relation !== "watches",
        )
        .map((link) => link.groupId),
    );
    const included = new Set<GroupId>();
    for (const id of members) {
      for (
        let group = groups.get(id);
        group && group.kind !== "group" && !included.has(group.id);
        group = group.parentId === null ? undefined : groups.get(group.parentId)
      ) {
        included.add(group.id);
      }
    }
    return [...included].sort().map((id) => {
      const group = groups.get(id)!;
      return {
        id,
        name: group.name,
        parentId: group.parentId,
        kind: group.kind,
        ...(group.purpose === undefined ? {} : { purpose: group.purpose }),
        // The plan itself stays: the results that tell what is left of it do not travel.
        ...(group.plan?.cleared ? { planCleared: true as const } : {}),
        notes: group.notes,
        status: group.status,
        member: members.has(id),
        sourceChecks: group.kind === "goal" ? group.checks : undefined,
        sourceCheckSnapshots: group.kind === "goal" ? group.sourceCheckSnapshots : undefined,
        ...(group.statusReason !== undefined && { statusReason: group.statusReason }),
        decisions: (group.decisions ?? []).map(
          ({ recordedBy: _, source: _source, ...decision }) => decision,
        ),
      };
    });
  });

  /** The messages' JSON and what names them, or a refusal past the caps for how they travel. */
  const describeHistory = Effect.fn("ThreadHandoff.describeHistory")(function* (
    messages: HandoffMessages,
    inline: boolean,
  ) {
    const json = new TextEncoder().encode(
      yield* encodeMessages(messages).pipe(Effect.mapError(unavailable)),
    );
    const [maxMessages, maxBytes] = inline
      ? [INLINE_HISTORY_MAX_MESSAGES, INLINE_HISTORY_MAX_BYTES]
      : [HISTORY_MAX_MESSAGES, HISTORY_MAX_BYTES];
    if (messages.length > maxMessages || json.byteLength > maxBytes) {
      return yield* refused(inline ? INLINE_TOO_LARGE : TOO_LARGE);
    }
    const hash = yield* digest.digest(Digest.sha256, json).pipe(Effect.mapError(unavailable));
    return {
      json,
      history: { sha256: Hex.encode(hash), messageCount: messages.length },
    };
  });

  /** Where an instance here keeps its native sessions, as its own provider process sees it. */
  const sessionHome = (instanceId: ProviderInstanceId) =>
    instances.getInstance(instanceId).pipe(Effect.map((instance) => instance?.nativeSessionHome));

  /**
   * The destination's project for this thread's repository. When it has none, its check adds
   * its checkout or clones it, before anything here stops or uploads.
   */
  const destinationProject = Effect.fn("ThreadHandoff.destinationProject")(function* (
    input: TransferDestination,
    thread: OrchestrationV2AppThread,
    history: ThreadHandoffHistory,
    here: EnvironmentId,
    contextCarry?: OrchestrationV2ContextCarry,
  ) {
    if (input.projectId !== undefined) return input.projectId;
    yield* links.resolve(input.destination).pipe(
      Effect.mapError((error) => refused(error.message)),
      Effect.flatMap(requireForkAwarePeer),
    );
    const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
    const repository = Option.isNone(project)
      ? null
      : yield* repositoryIdentities.resolve(project.value.workspaceRoot);
    if (repository === null) {
      return yield* refused("This project has no repository to match on the other machine.");
    }
    const { weave_project_list: list } = ProjectToolkit.tools;
    const matches = yield* listMatchingLinkedProjects(repository, (cursor) =>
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
    if (matches.length > 1) {
      return yield* refused(SEVERAL_PROJECTS);
    }
    const { conversation, ...receiver } = receiverCall({
      destination: input.destination,
      here,
      projectId: thread.projectId,
      thread,
      history,
      ...(contextCarry !== undefined && { contextCarry }),
    });
    const prepared = yield* peer.call({
      ...receiver,
      tool: "weave_thread_handoff_check",
      arguments: { repository, conversation: conversation.conversation },
      success: ThreadHandoffAcceptance,
    });
    return prepared.projectId ?? (yield* refused(ADD_PROJECT));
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
    readonly history: ThreadHandoffHistory;
    readonly contextCarry?: OrchestrationV2ContextCarry;
  }) =>
    ({
      environmentId: input.destination,
      // The destination takes the narrower of this and the link's own access.
      limits: {
        runtimeMode: input.thread.runtimeMode,
        interactionMode: input.thread.interactionMode,
      },
      sender: { environmentId: input.here, threadId: input.thread.id, title: input.thread.title },
      conversation: {
        projectId: input.projectId,
        conversation: {
          title: input.thread.title,
          history: input.history,
          modelSelection: {
            instanceId: input.thread.modelSelection.instanceId,
            model: input.thread.modelSelection.model,
          },
          runtimeMode: input.thread.runtimeMode,
          ...(input.contextCarry !== undefined && { contextCarry: input.contextCarry }),
        },
      },
    }) as const;

  const conversationOnly = (reason: string) => new ThreadHandoffConversationOnly({ reason });
  const fromCaptureError = (
    error: Effect.Error<ReturnType<WorkspaceTransfer.WorkspaceTransfer["Service"]["preflight"]>>,
  ) =>
    error._tag !== "WorkspaceCaptureError"
      ? refused("This thread's files could not be read for the handoff. Try again.")
      : error.reason === "head-moved"
        ? refused(error.message)
        : conversationOnly(error.message);
  /** Says a refusal came after Stop, so the user knows the thread is no longer running. */
  const afterStop = (error: OrchestratorMcpFailure | ThreadHandoffConversationOnly) =>
    error._tag === "ThreadHandoffConversationOnly"
      ? conversationOnly(`${error.reason} This thread was already stopped.`)
      : new OrchestratorMcpFailure({
          code: error.code,
          message: `This thread was already stopped. ${error.message}`,
        });

  /** Where the thread's files live here and the link that can carry them, or why it cannot. */
  const planWorkspace = Effect.fn("ThreadHandoff.planWorkspace")(function* (
    thread: OrchestrationV2AppThread,
    link: PeerLink,
    resolved: PeerLinks.ResolvedPeerLink,
  ) {
    const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* refused("This thread's project is unavailable.");
    const checkout = thread.worktreePath ?? project.value.workspaceRoot;
    const identity = yield* repositoryIdentities.resolve(checkout);
    if (identity === null) {
      return yield* conversationOnly(
        "This thread's checkout has no Git remote, so its files cannot travel.",
      );
    }
    if (link.access !== "full-access") {
      return yield* conversationOnly(
        `The link to ${link.label} is not paired with full access, which carrying files needs.`,
      );
    }
    if (resolved.capabilities.threadHandoffWorkspace !== true) {
      return yield* conversationOnly(
        `${link.label} runs an older version that cannot receive files.`,
      );
    }
    const remote = repositoryGroupingRemoteOf(identity);
    // Committed work that cannot travel is found before anything stops; capture checks again.
    yield* transfer.preflight({ cwd: checkout, remote }).pipe(Effect.mapError(fromCaptureError));
    return {
      checkout,
      remote,
      nativeDrivers: resolved.capabilities.threadHandoffNativeSessions ?? [],
    };
  });

  /**
   * Closes the thread's provider process when it is idle, as its idle timeout would, since
   * Claude Code keeps one open after each turn, so the session's files settle and can travel.
   * Returns the snapshot taken after the close, which the release's own events move past, or
   * null when the process stays.
   */
  const closeIdleSession = Effect.fn("ThreadHandoff.closeIdleSession")(function* (
    threadId: ThreadId,
    providerSessionId: ProviderSessionId,
  ) {
    // Under the thread's lock, so no turn starts between the check and the snapshot.
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        if (threadWorkInFlight((yield* snapshotOf(threadId)).projection)) return null;
        const released = yield* sessions
          .releaseIfIdle({
            providerSessionId,
            threadId,
            detail: "Closed to continue the thread on another machine.",
          })
          .pipe(Effect.orElseSucceed(() => false));
        if (!released || (yield* sessions.isRunning(providerSessionId))) return null;
        return yield* snapshotOf(threadId);
      }),
    );
  });

  /** Reads a candidate session's files, or says why the destination continues from text. */
  const collectNativeSession = Effect.fn("ThreadHandoff.collectNativeSession")(function* (
    candidate: NativeCandidate,
    projection: OrchestrationV2ThreadProjection,
    checkout: string,
  ) {
    const home = yield* sessionHome(candidate.providerInstanceId);
    if (home === undefined) return { skipped: "its provider's folder is unknown here." };
    const collected = yield* natives
      .collect({ driver: candidate.driver, home, nativeId: candidate.nativeId, cwd: checkout })
      .pipe(Effect.orElseSucceed(() => ({ skipped: "its files could not be read." })));
    if ("skipped" in collected) return { skipped: collected.skipped };
    return {
      driver: candidate.driver,
      providerInstanceId: candidate.providerInstanceId,
      nativeId: candidate.nativeId,
      model: projection.thread.modelSelection.model,
      files: collected.files,
    };
  });

  /** POSTs one file to an upload link the destination issued, only on that destination. */
  const upload = Effect.fn("ThreadHandoff.upload")(function* (
    peerUrl: string,
    relativeUrl: string,
    file: string,
    label: string,
  ) {
    const failed = (detail: string) =>
      refused(`Could not send this thread's files to ${label} (${detail}). Try again.`);
    const url = URL.parse(relativeUrl, peerUrl);
    if (
      url === null ||
      url.origin !== new URL(peerUrl).origin ||
      !url.pathname.startsWith(`${HandoffBlobs.HANDOFF_BLOB_ROUTE_PREFIX}/`)
    ) {
      return yield* failed("an unexpected upload address");
    }
    const status = yield* HttpBody.file(file).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.flatMap((body) =>
        httpClient.execute(HttpClientRequest.post(url.href).pipe(HttpClientRequest.setBody(body))),
      ),
      // The link's token is in the path, so it goes only where the destination issued it.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.map((response) => response.status),
      Effect.mapError(() => failed("the upload did not finish")),
    );
    if (status < 200 || status >= 300) return yield* failed(`HTTP ${status}`);
  });

  /** Compresses a file this handoff sends; the copy stays in the caller's scope. */
  const packFile = (file: string) =>
    blobs
      .pack(fileSystem.stream(file))
      .pipe(
        Effect.mapError(() =>
          refused("This thread's files could not be compressed for the handoff. Try again."),
        ),
      );

  const sourceExternalAccess = Effect.fn("ThreadHandoff.sourceExternalAccess")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    const { thread: current } = yield* orchestrator.getThreadRecords(thread.id, []);
    if (
      current.projectId !== thread.projectId ||
      current.deletedAt !== null ||
      current.archivedAt !== null
    )
      return undefined;
    const project = yield* projects.getById(current.projectId);
    if (Option.isNone(project)) return undefined;
    const checkout = current.worktreePath ?? project.value.workspaceRoot;
    if (!path.isAbsolute(checkout) || isNetworkPath(checkout)) return undefined;
    if (
      yield* managedFolders?.isScratchProject(current.projectId, checkout) ?? Effect.succeed(false)
    )
      return undefined;
    const scope = yield* summaryScope(current, checkout);
    if (scope === undefined) return undefined;
    const instance = yield* instances.getInstance(current.modelSelection.instanceId);
    return externalDocumentReadAccess(
      instance?.driverKind,
      yield* HostProcess.Platform,
      scope.sandboxPolicy,
      scope.runtimeMode,
    );
  });

  /**
   * The JSON of the thread's records as they travel, and its sha256: its question cards,
   * checklist, artifacts, notes and linked pull requests.
   */
  const recordsJson = Effect.fn("ThreadHandoff.recordsJson")(function* (
    thread: OrchestrationV2AppThread,
    documentLinks?: Effect.Success<ReturnType<typeof sourceDocuments>>,
    carryGroups = false,
    readProjectDocuments = false,
    carrySummaries = false,
    carryExternalCopies = false,
    carryCheckSnapshots = false,
  ) {
    const unreadable = (what: string) => () =>
      refused(`This thread's ${what} could not be read for the handoff. Try again.`);
    const workspace = yield* workspaces
      .get({ threadId: thread.id })
      .pipe(Effect.mapError(unreadable("questions, checklist and artifacts")));
    const note = yield* notes
      .get({ threadId: thread.id })
      .pipe(Effect.mapError(unreadable("notes")));
    const lastTaskRef = Math.max(
      workspace.lastTaskRef ?? 0,
      ...workspace.items.map((item) => Number(/^T(\d+)$/.exec(item.ref ?? "")?.[1] ?? 0)),
    );
    const project = readProjectDocuments
      ? yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable))
      : Option.none();
    const root = Option.isSome(project)
      ? (thread.worktreePath ?? project.value.workspaceRoot)
      : undefined;
    const scope =
      carrySummaries &&
      documentLinks?.some((link) => needsPrivateSummary(link)) &&
      root !== undefined &&
      privateDocuments !== undefined
        ? yield* summaryScope(thread, root)
        : undefined;
    const documents: ThreadHandoffRecords["documents"] =
      documentLinks === undefined
        ? undefined
        : yield* Effect.forEach(
            documentLinks,
            Effect.fn("ThreadHandoff.documentRequirement")(function* (link) {
              const { groupId, id, revision, source, choice, userChoice, userPinned } = link;
              const here = yield* environment.getEnvironmentId;
              const sameThread =
                source.kind === "artifact" &&
                source.thread.environmentId === here &&
                source.thread.threadId === thread.id;
              const reference =
                source.kind === "project"
                  ? source.environmentId === here && source.projectId === thread.projectId
                    ? { kind: source.kind, path: source.path }
                    : { kind: "unavailable" as const }
                  : source.kind === "external-reference"
                    ? {
                        kind: source.kind,
                        id: source.id,
                        ...(source.label !== undefined && { label: source.label }),
                      }
                    : sameThread
                      ? { kind: source.kind, id: source.id }
                      : { kind: "unavailable" as const };
              const key = {
                groupId,
                linkId: id,
                revision,
                metadata: {
                  source: reference,
                  choice,
                  ...(userChoice !== undefined && { userChoice }),
                  ...(userPinned !== undefined && { userPinned }),
                },
              };
              const saved =
                scope !== undefined &&
                privateDocuments !== undefined &&
                needsPrivateSummary(key.metadata)
                  ? yield* privateDocuments
                      .handoffSummary({ ...scope, groupId, link })
                      .pipe(Effect.orElseSucceed(() => undefined))
                  : undefined;
              const summary =
                saved === undefined
                  ? {}
                  : {
                      summary: {
                        sourceRevision: saved.sourceRevision,
                        summaryRevision: saved.summaryRevision,
                        text: saved.text,
                      },
                    };
              if (
                source.kind === "project" &&
                source.environmentId === here &&
                source.projectId === thread.projectId &&
                Option.isSome(project)
              ) {
                const contentVersion = yield* projectDocumentVersion(
                  thread.worktreePath ?? project.value.workspaceRoot,
                  source.path,
                ).pipe(Effect.mapError(unavailable));
                return {
                  ...key,
                  ...(contentVersion !== undefined && { contentVersion, ...summary }),
                };
              }

              if (
                carryExternalCopies &&
                !needsPrivateSummary(key.metadata) &&
                externalDocuments !== undefined &&
                source.kind === "external-reference" &&
                source.environmentId === here &&
                source.projectId === thread.projectId
              ) {
                const copy = yield* externalDocuments
                  .exportSnapshot({
                    access: "authorized-workspace",
                    source,
                    groupId,
                    linkId: id,
                    readAccess: sourceExternalAccess(thread).pipe(
                      Effect.orElseSucceed(() => undefined),
                    ),
                  })
                  .pipe(Effect.orElseSucceed(() => undefined));
                if (copy !== undefined) {
                  return {
                    ...key,
                    contentVersion: copy.revision.slice("sha256:".length),
                    externalCopy: { ...copy, projectId: source.projectId },
                  };
                }
              }
              if (source.kind === "external-reference" && !needsPrivateSummary(key.metadata))
                return { groupId, linkId: id, revision };
              if (!sameThread) return key;
              const artifact = workspace.artifacts.find((entry) => entry.id === source.id);
              const latest = artifact?.versions.at(-1);
              if (latest?.format !== "markdown") return key;
              const bytes = new TextEncoder().encode(`${latest.version}:${latest.content}`);
              const hash = yield* digest
                .digest(Digest.sha256, bytes)
                .pipe(Effect.mapError(unavailable));
              return { ...key, ...summary, contentVersion: Hex.encode(hash) };
            }),
          );
    const groups = carryGroups
      ? yield* sourceGroups(yield* environment.getEnvironmentId, thread.id)
      : [];
    if (groups.length > THREAD_HANDOFF_DOCUMENTS_MAX) {
      return yield* refused("This thread has too many associated goals and arcs to transfer.");
    }
    const carried: ThreadHandoffRecords = {
      ...(groups.length > 0 && {
        groups: groups.map(({ sourceChecks, sourceCheckSnapshots, ...group }) => ({
          ...group,
          ...(carryCheckSnapshots && sourceChecks?.length && { sourceChecks }),
          ...(carryCheckSnapshots && sourceCheckSnapshots?.length && { sourceCheckSnapshots }),
        })),
      }),
      ...(documents !== undefined && { documents }),
      questions: workspace.questions,
      checklist: {
        items: workspace.items,
        summaryNotes: workspace.summaryNotes,
        ...(workspace.brief === undefined ? {} : { brief: workspace.brief }),
        childPreamble: workspace.childPreamble,
        // Older workspaces numbered tasks without keeping the counter.
        ...(lastTaskRef > 0 && { lastTaskRef }),
      },
      artifacts: workspace.artifacts,
      notes: note.text,
      pullRequests: threadPullRequestsOf(thread)
        .filter((link) => link.source !== "stack-dismissed")
        .map((link) => ({
          host: link.host,
          repository: link.repository,
          number: link.number,
          url: link.url,
          ...(link.repositoryWebUrl !== undefined && { repositoryWebUrl: link.repositoryWebUrl }),
          source: link.source,
        })),
    };
    const records = withoutMessageRefs(carried, new Map(groups.map(({ id }) => [id, id])));
    const json = new TextEncoder().encode(
      yield* encodeRecords(records).pipe(Effect.mapError(unavailable)),
    );
    if (json.byteLength > RECORDS_MAX_BYTES) {
      return yield* refused(
        `This thread's questions, checklist, artifacts and notes hold more than ${RECORDS_MAX_BYTES / (1024 * 1024)} MiB, too much to hand off.`,
      );
    }
    const hash = yield* digest.digest(Digest.sha256, json).pipe(Effect.mapError(unavailable));
    return { json, sha256: Hex.encode(hash), documents };
  });

  /** The thread's records packed in this call's scope, read after any stop so they are its last. */
  const packRecords = Effect.fn("ThreadHandoff.packRecords")(function* (
    thread: OrchestrationV2AppThread,
    documentLinks?: Effect.Success<ReturnType<typeof sourceDocuments>>,
    carryGroups = false,
    readProjectDocuments = false,
    carrySummaries = false,
    carryExternalCopies = false,
    carryCheckSnapshots = false,
  ) {
    const { json, sha256, documents } = yield* recordsJson(
      thread,
      documentLinks,
      carryGroups,
      readProjectDocuments,
      carrySummaries,
      carryExternalCopies,
      carryCheckSnapshots,
    );
    const packed = yield* blobs.pack(Stream.succeed(json)).pipe(Effect.mapError(unavailable));
    return { packed, sha256, documents };
  });

  /** Uploads one packed blob of the conversation through the link the destination issued. */
  const sendBlob = Effect.fn("ThreadHandoff.sendBlob")(function* (
    link: (typeof ThreadHandoffAcceptance.Type)["history"],
    packed: HandoffBlobs.PackedBlob,
    peerUrl: string,
    label: string,
    what: string,
  ) {
    if (link === undefined) return yield* refused(`${label} did not offer to take ${what}.`);
    yield* upload(peerUrl, link.relativeUrl, packed.path, label);
    return { blobId: link.blobId, sizeBytes: packed.sizeBytes, sha256: packed.sha256 };
  });

  /** Uploads the conversation's messages and the thread's records. */
  const sendConversation = Effect.fn("ThreadHandoff.sendConversation")(function* (
    answer: typeof ThreadHandoffAcceptance.Type,
    packed: {
      readonly history: HandoffBlobs.PackedBlob;
      readonly records: HandoffBlobs.PackedBlob;
    },
    peerUrl: string,
    label: string,
  ) {
    return {
      historyBlob: yield* sendBlob(
        answer.history,
        packed.history,
        peerUrl,
        label,
        "the conversation",
      ),
      recordsBlob: yield* sendBlob(
        answer.records,
        packed.records,
        peerUrl,
        label,
        "this thread's records",
      ),
    };
  });

  const outsideWritesOf = (projection: OrchestrationV2ThreadProjection) =>
    EvidenceTransfer.threadOutsideWrites({
      items: projection.visibleTurnItems,
      home,
      ownEnvironments: ownEnvironments(projection.thread),
    });

  /**
   * The other Xwing environments the thread worked in, captured here: those with unpushed or
   * uncommitted work travel, and the rest, with any whose work cannot travel, are listed.
   */
  const collectSiblings = Effect.fn("ThreadHandoff.collectSiblings")(function* (
    detected: ReadonlyArray<string>,
  ) {
    const listedHere: Array<string> = [];
    const live: Array<{
      readonly environment: XwingEnvironmentPull.CollectedEnvironment;
      readonly repositories: ReadonlyArray<
        XwingEnvironmentPull.CollectedRepository & {
          readonly repositoryKey: string;
          readonly captured: NonNullable<XwingEnvironmentPull.CollectedRepository["captured"]>;
        }
      >;
    }> = [];
    const seen = new Set<string>();
    for (const id of detected) {
      const environment = yield* pulls.collect({
        environmentsRoot: path.join(home, ".xwing", "envs"),
        folder: id,
      });
      if (environment === null) {
        listedHere.push(id);
        continue;
      }
      if (seen.has(environment.xwingEnvironmentId)) continue;
      seen.add(environment.xwingEnvironmentId);
      const carried = environment.repositories.flatMap((repository) =>
        repository.captured?.live === true && repository.repositoryKey !== null
          ? [
              {
                ...repository,
                repositoryKey: repository.repositoryKey,
                captured: repository.captured,
              },
            ]
          : [],
      );
      if (carried.length > THREAD_HANDOFF_SIBLING_REPOSITORIES_MAX) {
        return yield* refused(
          `Xwing environment ${id} holds unpushed or uncommitted work in ${carried.length} repositories, more than the ${THREAD_HANDOFF_SIBLING_REPOSITORIES_MAX} one handoff carries. Push or finish the work in some of them, then try again.`,
        );
      }
      if (
        carried.length === 0 ||
        environment.repositories.some((repository) => repository.problem !== undefined)
      ) {
        listedHere.push(id);
      }
      if (carried.length > 0) live.push({ environment, repositories: carried });
    }
    if (live.length > THREAD_HANDOFF_SIBLINGS_MAX) {
      return yield* refused(
        `This thread worked in ${live.length} other Xwing environments with unpushed or uncommitted work, more than the ${THREAD_HANDOFF_SIBLINGS_MAX} one handoff carries. Push or finish the work in some of them, then try again.`,
      );
    }
    return { listed: listedHere, live };
  });

  /**
   * Resolves the thread's own Xwing environment folder under `~/.xwing/envs/` and its canonical
   * session ID when the thread runs inside an Xwing environment.
   */
  const resolveOwnEnvironment = Effect.fn("ThreadHandoff.resolveOwnEnvironment")(function* (
    thread: OrchestrationV2AppThread,
    checkout: string,
  ) {
    const realHome = yield* fileSystem.realPath(home).pipe(Effect.orElseSucceed(() => home));
    const envsRoot = path.join(realHome, ".xwing", "envs");
    const checkoutEnvRoot = xwingEnvRootFromPath(checkout);
    const fromCheckout = checkoutEnvRoot === null ? undefined : path.basename(checkoutEnvRoot);
    const fromNumber =
      thread.developmentEnvironment?.number != null
        ? String(thread.developmentEnvironment.number)
        : undefined;
    const candidateRef = fromCheckout ?? fromNumber;
    let envRef: string | undefined;
    let envRoot: string | undefined;
    if (candidateRef !== undefined && /^[A-Za-z0-9_-]+$/.test(candidateRef)) {
      const candidatePath = path.join(envsRoot, candidateRef);
      const realCandidate = yield* fileSystem
        .realPath(candidatePath)
        .pipe(Effect.orElseSucceed(() => null));
      if (realCandidate !== null && realCandidate.startsWith(`${envsRoot}${path.sep}`)) {
        envRef = candidateRef;
        envRoot = realCandidate;
      }
    }
    const resolvedSessionId =
      envRef === undefined
        ? null
        : yield* evidence.resolveEnvSessionId(envRef).pipe(Effect.orElseSucceed(() => null));
    const sourceXwingEnvironmentId =
      resolvedSessionId ?? thread.developmentEnvironment?.xwingEnvironmentId;
    return { envRef, envRoot, sourceXwingEnvironmentId };
  });

  /**
   * Captures the checkout, evidence and `.scratch/`, and uploads them and the conversation's
   * packed messages compressed through links the destination issues. Returns the descriptor the
   * handoff carries, and the conversation's blob. The bundle stays in this call's scope.
   */
  const sendWorkspace = Effect.fn("ThreadHandoff.sendWorkspace")(function* (
    plan: Effect.Success<ReturnType<typeof planWorkspace>>,
    projection: OrchestrationV2ThreadProjection,
    ask: (
      request: typeof ThreadHandoffWorkspaceRequest.Type,
    ) => Effect.Effect<typeof ThreadHandoffAcceptance.Type, OrchestratorMcpFailure>,
    label: string,
    candidate: NativeCandidate | null,
    peerUrl: string,
    sendPreparedConversation: (
      answer: typeof ThreadHandoffAcceptance.Type,
    ) => Effect.Effect<
      Effect.Success<ReturnType<typeof sendConversation>>,
      OrchestratorMcpFailure,
      Scope.Scope
    >,
  ) {
    const { thread } = projection;
    const captured = yield* transfer
      .capture({ cwd: plan.checkout, remote: plan.remote, sourceThreadId: thread.id })
      .pipe(Effect.mapError(fromCaptureError));
    const outside = outsideWritesOf(projection);
    const ownEnv = yield* resolveOwnEnvironment(thread, plan.checkout);
    const siblings = yield* collectSiblings(outside.otherEnvironments);
    const carriedSiblingEvidenceFolders = new Set(
      siblings.live.flatMap(({ environment }) =>
        environment.evidence === undefined
          ? []
          : [
              `xwing/envs/${environment.xwingEnvironmentId}`,
              `xwing/env-link/${environment.xwingEnvironmentId}`,
              ...(environment.number === undefined ? [] : [`xwing/env-link/${environment.number}`]),
            ],
      ),
    );
    const evidenceFolders = [
      ...new Set([
        ...outside.evidenceFolders.filter((folder) => !carriedSiblingEvidenceFolders.has(folder)),
        ...(ownEnv.envRef === undefined ? [] : [`xwing/env-link/${ownEnv.envRef}`]),
        ...(ownEnv.sourceXwingEnvironmentId === undefined
          ? []
          : [`xwing/envs/${ownEnv.sourceXwingEnvironmentId}`]),
      ]),
    ];
    const packed = yield* evidence
      .pack(evidenceFolders)
      .pipe(
        Effect.mapError(() =>
          refused("This thread's evidence folders could not be read for the handoff."),
        ),
      );
    if (packed.skipped.length > 0) {
      yield* Effect.logInfo("thread-handoff.evidence-skipped", {
        threadId: thread.id,
        skipped: EvidenceTransfer.listedPaths(packed.skipped),
      });
    }
    const packedScratch =
      ownEnv.envRoot === undefined
        ? ({
            path: null,
            files: 0,
            filtered: [],
            skipped: [],
          } satisfies EvidenceTransfer.PackedEvidence)
        : yield* evidence
            .packScratch(ownEnv.envRoot)
            .pipe(
              Effect.mapError(() =>
                refused("This thread's scratch folder could not be read for the handoff."),
              ),
            );
    if (packedScratch.skipped.length > 0) {
      yield* Effect.logInfo("thread-handoff.scratch-skipped", {
        threadId: thread.id,
        skipped: EvidenceTransfer.listedPaths(packedScratch.skipped),
      });
    }
    const files = yield* Effect.forEach(
      [captured.bundlePath, ...(packed.path === null ? [] : [packed.path])],
      packFile,
    );
    const packedScratchBlob =
      packedScratch.path === null ? null : yield* packFile(packedScratch.path);
    const siblingFiles = siblings.live.flatMap(({ repositories }) =>
      repositories.map((repository) => repository.captured.packed),
    );
    const siblingExtraFiles = siblings.live.flatMap(({ environment }) => [
      ...(environment.evidence === undefined ? [] : [environment.evidence.packed]),
      ...(environment.scratch === undefined ? [] : [environment.scratch.packed]),
    ]);
    const collected =
      candidate === null ? null : yield* collectNativeSession(candidate, projection, plan.checkout);
    const native = collected === null || "skipped" in collected ? null : collected;
    let nativeProblem = collected !== null && "skipped" in collected ? collected.skipped : null;
    const nativeFiles =
      native === null ? [] : yield* Effect.forEach(native.files, (file) => packFile(file.path));
    const answer = yield* ask({
      blobs: files.map(({ sizeBytes, sha256 }) => ({ sizeBytes, sha256 })),
      ...(packedScratchBlob !== null && {
        scratch: { sizeBytes: packedScratchBlob.sizeBytes, sha256: packedScratchBlob.sha256 },
      }),
      ...(native !== null && {
        nativeSession: {
          driver: ProviderDriverKind.make(native.driver),
          files: nativeFiles.map(({ sizeBytes, sha256 }) => ({ sizeBytes, sha256 })),
        },
      }),
      ...(siblingFiles.length > 0 && {
        siblings: siblingFiles.map(({ sizeBytes, sha256 }) => ({ sizeBytes, sha256 })),
      }),
      ...(siblingExtraFiles.length > 0 && {
        siblingExtras: siblingExtraFiles.map(({ sizeBytes, sha256 }) => ({ sizeBytes, sha256 })),
      }),
    });
    if (answer.workspace === undefined) {
      return yield* conversationOnly(`${label} runs an older version that cannot receive files.`);
    }
    if ("refused" in answer.workspace) return yield* conversationOnly(answer.workspace.refused);
    const { uploads } = answer.workspace;
    if (uploads.length !== files.length) {
      return yield* refused(`${label} answered with the wrong number of upload links.`);
    }
    for (const [index, file] of files.entries()) {
      yield* upload(peerUrl, uploads[index]!.relativeUrl, file.path, label);
    }
    // Before the session's and siblings' files, which may fail without failing the handoff.
    const conversation = yield* sendPreparedConversation(answer);
    let sentScratch: ThreadHandoffWorkspace["scratch"] | undefined;
    let scratchStayProblem: string | null = null;
    if (packedScratchBlob !== null) {
      const scratchAnswer = answer.workspace.scratch;
      if (scratchAnswer !== undefined && "upload" in scratchAnswer) {
        yield* upload(peerUrl, scratchAnswer.upload.relativeUrl, packedScratchBlob.path, label);
        sentScratch = {
          archive: {
            blobId: scratchAnswer.upload.blobId,
            sizeBytes: packedScratchBlob.sizeBytes,
            sha256: packedScratchBlob.sha256,
          },
          filtered: EvidenceTransfer.listedPaths(packedScratch.filtered),
        };
      } else {
        scratchStayProblem =
          scratchAnswer !== undefined && "refused" in scratchAnswer
            ? `The scratch folder stayed here: ${peerText(scratchAnswer.refused)}`
            : `The scratch folder stayed here because ${label} runs an older version that does not import .scratch/.`;
        yield* Effect.logInfo("thread-handoff.scratch-stays", {
          threadId: thread.id,
          reason: scratchStayProblem,
        });
      }
    }
    // Sibling environments travel whole or not at all; any that do not are listed instead.
    const siblingUploads = answer.workspace.siblings;
    const siblingExtraUploads = answer.workspace.siblingExtras;
    let siblingProblem: string | null = null;
    let sentSiblings: Array<ThreadHandoffSibling> = [];
    if (siblingFiles.length > 0) {
      if (siblingUploads === undefined || "refused" in siblingUploads) {
        siblingProblem =
          siblingUploads === undefined
            ? `${label} did not offer to take them.`
            : siblingUploads.refused;
      } else if (siblingUploads.uploads.length !== siblingFiles.length) {
        siblingProblem = `${label} answered with the wrong number of upload links.`;
      } else {
        const sent = yield* Effect.forEach(siblingFiles, (file, index) =>
          upload(peerUrl, siblingUploads.uploads[index]!.relativeUrl, file.path, label),
        ).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!sent) siblingProblem = "their files could not be sent.";
        let extrasSent = false;
        if (
          sent &&
          siblingExtraFiles.length > 0 &&
          siblingExtraUploads !== undefined &&
          "uploads" in siblingExtraUploads &&
          siblingExtraUploads.uploads.length === siblingExtraFiles.length
        ) {
          extrasSent = yield* Effect.forEach(siblingExtraFiles, (file, index) =>
            upload(peerUrl, siblingExtraUploads.uploads[index]!.relativeUrl, file.path, label),
          ).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        }
        let index = 0;
        let extraIndex = 0;
        sentSiblings = siblings.live.map(({ environment, repositories }) => {
          const siblingEvidence =
            environment.evidence === undefined
              ? undefined
              : extrasSent && siblingExtraUploads !== undefined && "uploads" in siblingExtraUploads
                ? {
                    archive: {
                      blobId: siblingExtraUploads.uploads[extraIndex]!.blobId,
                      sizeBytes: siblingExtraFiles[extraIndex]!.sizeBytes,
                      sha256: siblingExtraFiles[extraIndex++]!.sha256,
                    },
                    filtered: environment.evidence.filtered,
                  }
                : (extraIndex++, undefined);
          const siblingScratch =
            environment.scratch === undefined
              ? undefined
              : extrasSent && siblingExtraUploads !== undefined && "uploads" in siblingExtraUploads
                ? {
                    archive: {
                      blobId: siblingExtraUploads.uploads[extraIndex]!.blobId,
                      sizeBytes: siblingExtraFiles[extraIndex]!.sizeBytes,
                      sha256: siblingExtraFiles[extraIndex++]!.sha256,
                    },
                    filtered: environment.scratch.filtered,
                  }
                : (extraIndex++, undefined);
          return {
            xwingEnvironmentId: environment.xwingEnvironmentId,
            ...(environment.number !== undefined && { number: environment.number }),
            name: environment.name,
            repositories: repositories.map((repository) => {
              const upload = siblingUploads.uploads[index]!;
              const file = siblingFiles[index++]!;
              return {
                name: repository.name,
                repositoryKey: repository.repositoryKey,
                tip: repository.captured.tip,
                branch: repository.captured.branch,
                snapshot: repository.captured.snapshot,
                bundle: { blobId: upload.blobId, sizeBytes: file.sizeBytes, sha256: file.sha256 },
              };
            }),
            ...(siblingEvidence !== undefined && { evidence: siblingEvidence }),
            ...(siblingScratch !== undefined && { scratch: siblingScratch }),
          };
        });
      }
    }
    const listedEnvironments =
      siblingProblem === null
        ? siblings.listed
        : [
            ...siblings.listed,
            ...siblings.live.map(({ environment }) =>
              String(environment.number ?? environment.xwingEnvironmentId),
            ),
          ];
    if (siblingProblem !== null) {
      sentSiblings = [];
      siblingProblem = `${label} did not take the work of this thread's other Xwing environments: ${peerText(siblingProblem)} This thread stays here with it.`;
      yield* Effect.logInfo("thread-handoff.siblings-stay", {
        threadId: thread.id,
        reason: siblingProblem,
      });
    }
    const blobOf = (index: number) => ({
      blobId: uploads[index]!.blobId,
      sizeBytes: files[index]!.sizeBytes,
      sha256: files[index]!.sha256,
    });
    // The destination may decline the session, and a session that does not arrive whole stays
    // here; either way the destination continues from text.
    const nativeUploads = answer.workspace.nativeSession;
    let nativeSession: ThreadHandoffNativeSession | undefined;
    if (native !== null && nativeUploads !== undefined && "uploads" in nativeUploads) {
      const sent =
        nativeUploads.uploads.length === nativeFiles.length &&
        (yield* Effect.forEach(nativeFiles, (file, index) =>
          upload(peerUrl, nativeUploads.uploads[index]!.relativeUrl, file.path, label),
        ).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      if (!sent) nativeProblem = "its files could not be sent.";
    }
    if (
      native !== null &&
      nativeProblem === null &&
      nativeUploads !== undefined &&
      "uploads" in nativeUploads
    ) {
      nativeSession = {
        driver: ProviderDriverKind.make(native.driver),
        providerInstanceId: native.providerInstanceId,
        nativeId: native.nativeId,
        model: native.model,
        files: native.files.map((file, index) => ({
          role: file.role,
          ...(file.name !== undefined && { name: file.name }),
          blob: {
            blobId: nativeUploads.uploads[index]!.blobId,
            sizeBytes: nativeFiles[index]!.sizeBytes,
            sha256: nativeFiles[index]!.sha256,
          },
        })),
      };
    } else if (native !== null && nativeProblem === null) {
      nativeProblem =
        nativeUploads !== undefined && "refused" in nativeUploads
          ? peerText(nativeUploads.refused)
          : `${label} did not offer to take it.`;
    }
    if (nativeProblem !== null) {
      yield* Effect.logInfo("thread-handoff.native-session-stays", {
        threadId: thread.id,
        reason: nativeProblem,
      });
    }
    // The primary checkout's default branch is shared, so the destination names a new one.
    const branch =
      thread.worktreePath === null && captured.branch === captured.defaultBranch
        ? null
        : captured.branch;
    const workspace = {
      bundle: blobOf(0),
      tip: captured.tip,
      branch,
      snapshot: captured.snapshot,
      ...(ownEnv.sourceXwingEnvironmentId !== undefined && {
        sourceXwingEnvironmentId: ownEnv.sourceXwingEnvironmentId,
      }),
      ...(packed.path !== null && {
        evidence: {
          archive: blobOf(1),
          filtered: EvidenceTransfer.listedPaths(packed.filtered),
        },
      }),
      ...(packed.skipped.length > 0 && {
        skippedEvidenceFolders: EvidenceTransfer.listedPaths(packed.skipped),
      }),
      ...(sentScratch !== undefined && { scratch: sentScratch }),
      ...(packedScratch.skipped.length > 0 && {
        skippedScratchFolders: EvidenceTransfer.listedPaths(packedScratch.skipped),
      }),
      ...(listedEnvironments.length > 0 && {
        otherEnvironments: [...new Set(listedEnvironments)].sort().slice(0, 50),
      }),
      ...(sentSiblings.length > 0 && { siblings: sentSiblings }),
      ...(nativeSession !== undefined && { nativeSession }),
    } satisfies ThreadHandoffWorkspace;
    return {
      workspace,
      native: candidate === null ? null : { driver: candidate.driver, problem: nativeProblem },
      siblingProblem,
      scratchStayProblem,
      ...conversation,
    };
  });

  const move = Effect.fn("ThreadHandoff.move")(function* (
    input: TransferDestination,
    filesystemRead = false,
  ) {
    if (input.contextCarry?.mode === "recent" && input.contextCarry.tokens < 4_000) {
      return yield* refused("Carry at least 4,000 recent tokens.");
    }
    return yield* locks.withLock(
      input.threadId,
      Effect.scoped(
        Effect.gen(function* () {
          const here = yield* environment.getEnvironmentId;
          if (!(yield* links.enabled) || input.destination === here) {
            return yield* refused("Choose another linked environment.");
          }
          const link = yield* links.get(input.destination).pipe(Effect.mapError(unavailable));
          if (Option.isNone(link) || link.value.access === "read-only") {
            return yield* refused("The destination needs a link with write access.");
          }
          const label = link.value.label;
          yield* threads.ensureLegacyTranscript(input.threadId).pipe(Effect.mapError(unavailable));
          const byteFloor = yield* orchestrator
            .getTranscriptByteFloor(input.threadId, TOOL_OUTPUT_MAX_BYTES)
            .pipe(Effect.mapError(unavailable));
          if (byteFloor > TOOL_OUTPUT_MAX_BYTES) return yield* refused(TOO_MUCH_TOOL_OUTPUT);
          const resolved = yield* links
            .resolve(input.destination)
            .pipe(Effect.mapError((error) => refused(error.message)));
          // Non-whole carries leave the native session on the source so the destination uses the chosen mode.
          const skipNativeSession =
            input.nativeSession === "skip" ||
            (input.contextCarry !== undefined && input.contextCarry.mode !== "whole");
          const forwardedContextCarry: OrchestrationV2ContextCarry | undefined =
            resolved.capabilities.contextCarryMoves !== true
              ? undefined
              : input.contextCarry === undefined
                ? { mode: "whole" }
                : input.contextCarry.mode === "summary" &&
                    resolved.capabilities.contextCarrySummary !== true
                  ? { mode: "whole" }
                  : input.contextCarry;
          // A destination without handoff blobs takes the conversation inline, under smaller caps.
          const inline = resolved.capabilities.threadHandoffWorkspace !== true;
          const historyFor = {
            environmentId: input.destination,
            inline,
            keepsSenders: resolved.capabilities.threadHandoffSenders === true,
          };
          let { snapshotSequence, projection } = yield* snapshotOf(input.threadId);
          // The destination would start the thread without the mark, and so with writing tools.
          if (projection.thread.looksOnly !== undefined) {
            return yield* refused("This thread may only look, so it stays on this machine.");
          }
          // Another computer knows no profiles, so the thread would land in the first one there.
          if (projection.thread.homeProfileId !== undefined) {
            const name = yield* firstProfileName(sql).pipe(Effect.mapError(unavailable));
            return yield* refused(
              `Only in ${name} for now: threads of other profiles stay on this machine.`,
            );
          }
          const documentLinks = yield* sourceDocuments(here, input.threadId);
          const carryGroups = !inline && resolved.capabilities.threadHandoffDocuments === true;
          const carryCheckSnapshots =
            carryGroups && resolved.capabilities.threadHandoffCheckSnapshots === true;
          const checksOmitted =
            !carryCheckSnapshots &&
            (yield* sourceGroups(here, input.threadId)).some(
              ({ sourceChecks, sourceCheckSnapshots }) =>
                Boolean(sourceChecks?.length || sourceCheckSnapshots?.length),
            );
          const omitDocuments = input.workspace === "skip";
          const documentCount = documentLinks.length;
          const carriedDocumentLinks =
            omitDocuments ||
            inline ||
            resolved.capabilities.threadHandoffDocuments !== true ||
            documentCount === 0 ||
            documentCount > THREAD_HANDOFF_DOCUMENTS_MAX
              ? undefined
              : documentLinks;
          let projectId: ProjectId | undefined;
          let stopped = false;
          const active =
            projection.thread.deletedAt === null && projection.thread.archivedAt === null;
          // Decided before anything stops, so a thread whose files cannot travel is left running.
          const workspacePlan =
            input.workspace === "skip" || !active
              ? null
              : yield* planWorkspace(projection.thread, link.value, resolved);
          const stoppable =
            input.stopFirst === true &&
            active &&
            !isChildThread(projection.thread) &&
            threadWorkInFlight(projection);
          const readProjectDocuments =
            filesystemRead && workspacePlan !== null && link.value.access === "full-access";
          const carrySummaries =
            readProjectDocuments && resolved.capabilities.threadHandoffDocumentSummaries === true;
          const carryExternalCopies =
            readProjectDocuments && resolved.capabilities.threadHandoffExternalCopies === true;
          const preflightDocuments =
            stoppable && carriedDocumentLinks !== undefined
              ? (yield* recordsJson(
                  projection.thread,
                  carriedDocumentLinks,
                  false,
                  readProjectDocuments,
                  carrySummaries,
                  carryExternalCopies,
                )).documents
              : undefined;
          if (
            stoppable &&
            !omitDocuments &&
            documentCount > 0 &&
            (preflightDocuments === undefined ||
              preflightDocuments.some(
                ({ metadata, contentVersion, summary }) =>
                  contentVersion === undefined ||
                  (needsPrivateSummary(metadata) && summary === undefined),
              ))
          ) {
            return yield* conversationOnly(
              "The attached documents cannot be verified on the destination. This thread is still running.",
            );
          }
          // Stop holds a queued follow-up, and the guard below would then refuse it.
          if (stoppable && threadHasHeldQueuedRun(projection)) {
            return yield* queuedWork();
          }
          if (stoppable || workspacePlan !== null) {
            // Confirm the destination would take it first, so a refused handoff stops nothing.
            const { history } = yield* describeHistory(
              historyMessages(projection, here, historyFor),
              inline,
            );
            projectId = yield* destinationProject(
              input,
              projection.thread,
              history,
              here,
              forwardedContextCarry,
            );
            const { conversation, ...receiver } = receiverCall({
              destination: input.destination,
              here,
              projectId,
              thread: projection.thread,
              history,
              ...(forwardedContextCarry !== undefined && { contextCarry: forwardedContextCarry }),
            });
            const acceptance = yield* peer
              .call({
                ...receiver,
                tool: "weave_thread_handoff_check",
                arguments: {
                  ...conversation,
                  ...(workspacePlan !== null && { workspace: { blobs: [] } }),
                },
                success: ThreadHandoffAcceptance,
              })
              .pipe(
                Effect.mapError((failure) =>
                  stoppable
                    ? refused(
                        `The other machine did not accept this thread, so it was not stopped. ${failure.message}`,
                      )
                    : failure,
                ),
              );
            if (workspacePlan !== null) {
              if (acceptance.workspace === undefined) {
                return yield* conversationOnly(
                  `${label} runs an older version that cannot receive files.`,
                );
              }
              if ("refused" in acceptance.workspace) {
                return yield* conversationOnly(acceptance.workspace.refused);
              }
            }
            if (stoppable && workspacePlan !== null) {
              // Counted before the stop, so a thread past the limits is refused still running.
              yield* Effect.scoped(collectSiblings(outsideWritesOf(projection).otherEnvironments));
            }
            if (stoppable) {
              if (
                !omitDocuments &&
                !Equal.equals(yield* sourceDocuments(here, input.threadId), documentLinks)
              ) {
                return yield* conversationOnly(
                  "The attached documents changed during the destination check. This thread is still running.",
                );
              }
              if (preflightDocuments !== undefined && (carrySummaries || carryExternalCopies)) {
                const current = yield* recordsJson(
                  projection.thread,
                  carriedDocumentLinks,
                  false,
                  readProjectDocuments,
                  carrySummaries,
                  carryExternalCopies,
                );
                if (!NodeUtil.isDeepStrictEqual(current.documents, preflightDocuments))
                  return yield* conversationOnly(
                    "The attached documents changed during the destination check. This thread is still running.",
                  );
              }
              ({ snapshotSequence, projection } = yield* stopForHandoff(
                projection,
                snapshotSequence,
              ));
              stopped = true;
            }
          }
          // Chosen from the snapshot the archive is guarded by. A live process may still write
          // to the session, so the session goes only when none is running.
          let candidate =
            workspacePlan === null || skipNativeSession || !active
              ? null
              : nativeCandidate(projection, workspacePlan.nativeDrivers);
          let nativeSkipped: { readonly driver: string; readonly problem: string } | null = null;
          if (candidate !== null && "skipped" in candidate) {
            nativeSkipped = { driver: candidate.driver, problem: candidate.skipped };
            candidate = null;
          } else if (
            candidate !== null &&
            candidate.providerSessionId !== null &&
            (yield* sessions.isRunning(candidate.providerSessionId))
          ) {
            const closed = yield* closeIdleSession(input.threadId, candidate.providerSessionId);
            if (closed === null) {
              nativeSkipped = { driver: candidate.driver, problem: SESSION_STILL_OPEN };
              candidate = null;
            } else {
              ({ snapshotSequence, projection } = closed);
            }
          }
          const chosenFrom = projection;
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

          const messages = historyMessages(projection, here, historyFor);
          const { json, history } = yield* describeHistory(messages, inline).pipe(
            Effect.mapError((error) => (stopped ? afterStop(error) : error)),
          );
          projectId ??= yield* destinationProject(
            input,
            thread,
            history,
            here,
            forwardedContextCarry,
          );
          const { conversation, ...receiver } = receiverCall({
            destination: input.destination,
            here,
            projectId,
            thread,
            history,
            ...(forwardedContextCarry !== undefined && { contextCarry: forwardedContextCarry }),
          });
          // The messages and records travel as blobs, so their size never rides in a tool call.
          let packedRecords = inline
            ? null
            : yield* packRecords(
                thread,
                carriedDocumentLinks,
                carryGroups,
                readProjectDocuments,
                carrySummaries,
                carryExternalCopies,
                carryCheckSnapshots,
              ).pipe(Effect.mapError((error) => (stopped ? afterStop(error) : error)));
          let packedConversation =
            packedRecords === null
              ? null
              : {
                  history: yield* blobs
                    .pack(Stream.succeed(json))
                    .pipe(Effect.mapError(unavailable)),
                  records: packedRecords.packed,
                };
          const ask = (
            workspace?: typeof ThreadHandoffWorkspaceRequest.Type,
            uploads: "conversation" | "records-only" = "conversation",
          ) =>
            peer.call({
              ...receiver,
              tool: "weave_thread_handoff_check",
              arguments: {
                ...conversation,
                ...(packedConversation !== null && {
                  ...(uploads === "conversation" && {
                    history: {
                      sizeBytes: packedConversation.history.sizeBytes,
                      sha256: packedConversation.history.sha256,
                    },
                  }),
                  records: {
                    sizeBytes: packedConversation.records.sizeBytes,
                    sha256: packedConversation.records.sha256,
                  },
                }),
                ...(workspace !== undefined && { workspace }),
              },
              success: ThreadHandoffAcceptance,
            });
          const sendPreparedConversation = Effect.fn("ThreadHandoff.sendPreparedConversation")(
            function* (answer: typeof ThreadHandoffAcceptance.Type) {
              if (packedConversation === null || packedRecords === null)
                return yield* unavailable();
              if (!packedRecords.documents?.some(({ externalCopy }) => externalCopy !== undefined))
                return yield* sendConversation(answer, packedConversation, resolved.url, label);
              const historyBlob = yield* sendBlob(
                answer.history,
                packedConversation.history,
                resolved.url,
                label,
                "the conversation",
              );
              const refresh = (externalCopies: boolean) =>
                recordsJson(
                  thread,
                  carriedDocumentLinks,
                  carryGroups,
                  readProjectDocuments,
                  carrySummaries,
                  externalCopies,
                  carryCheckSnapshots,
                );
              const offer = Effect.fn("ThreadHandoff.offerRefreshedRecords")(function* (
                current: Effect.Success<ReturnType<typeof recordsJson>>,
              ) {
                const packed = yield* blobs
                  .pack(Stream.succeed(current.json))
                  .pipe(Effect.mapError(unavailable));
                packedRecords = { packed, sha256: current.sha256, documents: current.documents };
                if (packedConversation === null) return yield* unavailable();
                packedConversation = { ...packedConversation, records: packed };
                return yield* ask(undefined, "records-only");
              });
              const current = yield* refresh(carryExternalCopies);
              if (current.sha256 !== packedRecords.sha256) {
                answer = yield* offer(current);
                if (
                  current.documents?.some(({ externalCopy }) => externalCopy !== undefined) &&
                  (yield* refresh(carryExternalCopies)).sha256 !== current.sha256
                )
                  answer = yield* offer(yield* refresh(false));
              }
              if (packedConversation === null) return yield* unavailable();
              const recordsBlob = yield* sendBlob(
                answer.records,
                packedConversation.records,
                resolved.url,
                label,
                "this thread's records",
              );
              return { historyBlob, recordsBlob };
            },
          );
          const sending =
            workspacePlan === null || packedConversation === null
              ? null
              : yield* sendWorkspace(
                  workspacePlan,
                  projection,
                  ask,
                  label,
                  candidate,
                  resolved.url,
                  sendPreparedConversation,
                ).pipe(Effect.mapError((error) => (stopped ? afterStop(error) : error)));
          let sent = sending?.workspace ?? null;
          let native =
            sending?.native ?? (nativeSkipped === null || sent === null ? null : nativeSkipped);
          // The files were read after the choice; a turn or process since then makes them stale.
          if (sent?.nativeSession !== undefined && candidate !== null && workspacePlan !== null) {
            const latest = yield* snapshotOf(input.threadId);
            const moved =
              !sameNativeState(chosenFrom, latest.projection, workspacePlan.nativeDrivers) ||
              (candidate.providerSessionId !== null &&
                (yield* sessions.isRunning(candidate.providerSessionId)));
            if (moved) {
              const { nativeSession: _stale, ...withoutSession } = sent;
              sent = withoutSession;
              native = {
                driver: candidate.driver,
                problem: "the session changed while its files were being sent.",
              };
            }
          }
          const prepared = packedConversation;
          const sentConversation =
            prepared === null
              ? null
              : sending !== null
                ? sending
                : yield* ask().pipe(
                    Effect.flatMap((answer) =>
                      sendConversation(answer, prepared, resolved.url, label),
                    ),
                    Effect.mapError((error) => (stopped ? afterStop(error) : error)),
                  );
          const landed = yield* peer
            .call({
              ...receiver,
              ...(sentConversation !== null
                ? {
                    tool: "weave_thread_handoff_receive",
                    arguments: {
                      ...conversation,
                      history: sentConversation.historyBlob,
                      records: sentConversation.recordsBlob,
                      ...(sent !== null && { workspace: sent }),
                    },
                  }
                : {
                    tool: "weave_thread_transfer",
                    arguments: {
                      action: "handoff",
                      projectId: conversation.projectId,
                      conversation: { title: thread.title, messages },
                    },
                  }),
              success: ThreadTransferTarget,
            })
            .pipe(Effect.mapError((error) => (stopped ? afterStop(error) : error)));
          // Only records the destination saved from exactly what was sent let this thread go.
          const recordsProblem =
            packedRecords === null || landed.records?.sha256 === packedRecords.sha256
              ? null
              : `${label} did not confirm it holds this thread's question cards, checklist and other records as they are here, so this thread stays here.`;
          // Workspace and note writes do not move the thread's sequence, which guards the archive,
          // so the records are read again: an edit made while they travelled stays here.
          const sentDigest = packedRecords?.sha256;
          const changedSince =
            sentDigest === undefined
              ? false
              : yield* recordsJson(
                  thread,
                  carriedDocumentLinks,
                  carryGroups,
                  readProjectDocuments,
                  carrySummaries,
                  carryExternalCopies,
                  carryCheckSnapshots,
                ).pipe(
                  Effect.map(({ sha256 }) => sha256 !== sentDigest),
                  Effect.orElseSucceed(() => true),
                );
          const documentsChanged = yield* sourceDocuments(here, input.threadId).pipe(
            Effect.map((current) => !Equal.equals(current, documentLinks)),
            Effect.orElseSucceed(() => true),
          );
          const documentsCovered =
            packedRecords?.documents !== undefined &&
            coversHandoffDocuments(packedRecords.documents, packedRecords.sha256, landed.records);
          const documentsProblem = documentsChanged
            ? "This thread's document attachments changed during the handoff, so it stays here."
            : !omitDocuments && documentCount > 0 && !documentsCovered
              ? `${label} did not confirm it holds ${counted(documentCount, "attached document")}, so this thread stays here.`
              : null;
          const problem =
            documentsProblem ??
            (sent === null ? null : uncovered(sent, landed, label)) ??
            sending?.siblingProblem ??
            recordsProblem ??
            (changedSince
              ? `This thread's question cards, checklist, documents, artifacts or notes changed while they were sent, so this thread stays here. Continue it on ${label} again to send the latest.`
              : null);
          const target = {
            environmentId: input.destination,
            threadId: landed.targetThreadId,
            title: thread.title,
            environmentLabel: label,
          };
          const archived =
            problem !== null
              ? null
              : yield* threads
                  .dispatch({
                    type: "thread.archive",
                    commandId: CommandId.make(
                      `thread-handoff:${thread.id}:${snapshotSequence}:${input.destination}:${landed.targetThreadId}`,
                    ),
                    threadId: thread.id,
                    handoff: { snapshotSequence, target },
                  })
                  .pipe(Effect.result);
          // An earlier attempt may have bound the session there, which then is what moved.
          const nativeOutcome =
            landed.nativeSession != null
              ? landed.nativeSession
              : native === null
                ? undefined
                : sent?.nativeSession === undefined
                  ? null
                  : (landed.nativeSession ?? null);
          const skippedEvidenceNotice =
            sent?.skippedEvidenceFolders === undefined || sent.skippedEvidenceFolders.length === 0
              ? null
              : `${counted(listedCount(sent.skippedEvidenceFolders), "evidence folder")} could not be carried in full and stayed here: ${listedCapped(sent.skippedEvidenceFolders)}.`;
          const skippedScratchNotice =
            sent?.skippedScratchFolders === undefined || sent.skippedScratchFolders.length === 0
              ? null
              : `${counted(listedCount(sent.skippedScratchFolders), "scratch path")} could not be carried in full and stayed here: ${listedCapped(sent.skippedScratchFolders)}.`;
          const extraNotices = [
            native?.problem != null && nativeOutcome === null
              ? `The ${driverLabel(native.driver)} session stayed here: ${native.problem} ${label} continues from the conversation.`
              : null,
            sending?.scratchStayProblem ?? null,
            skippedEvidenceNotice,
            skippedScratchNotice,
          ].filter((part) => part !== null);
          let receipt = landed.records;
          if (receipt !== undefined && receipt.sha256 !== packedRecords?.sha256) {
            const { documents: _unverifiedDocuments, ...ordinaryReceipt } = receipt;
            receipt = ordinaryReceipt;
          }
          const transferNotice =
            (problem !== null &&
            receipt?.documents?.some(
              ({ outcome, metadata }) => outcome === "missing" && needsPrivateSummary(metadata),
            )
              ? `${problem} Private document summaries were not imported.`
              : problem) ??
            (sent === null
              ? "Only the conversation moved. This thread's files stay on this machine."
              : extraNotices.length > 0
                ? extraNotices.join(" ")
                : null);
          const documentNotice =
            omitDocuments && documentCount > 0
              ? `${transferNotice ?? ""} The conversation-only handoff omitted ${counted(documentCount, "attached document")}.`.trim()
              : transferNotice;
          const notice = checksOmitted
            ? `${documentNotice ?? ""} Source check evidence stayed here.`.trim()
            : documentNotice;
          return {
            sequence: archived?._tag === "Success" ? archived.success.sequence : snapshotSequence,
            targetThreadId: target.threadId,
            continuation: {
              environmentId: target.environmentId,
              threadId: target.threadId,
              sourceArchived: archived?._tag === "Success",
              environmentLabel: target.environmentLabel,
              workspace: sent === null ? null : (landed.workspace ?? null),
              ...(landed.evidence !== undefined && { evidence: landed.evidence }),
              ...(landed.scratch !== undefined && { scratch: landed.scratch }),
              ...(receipt !== undefined && { records: receipt }),
              ...(landed.siblings !== undefined && { siblings: landed.siblings }),
              ...(nativeOutcome !== undefined && { nativeSession: nativeOutcome }),
              ...(notice !== null && { notice }),
            },
          };
        }),
      ),
    );
  });

  /** The thread an incoming conversation imports as, once its shape is acceptable. */
  const incomingThreadId = Effect.fn("ThreadHandoff.incomingThreadId")(function* (
    input: AdmittedConversation,
    source: OrchestrationV2LinkedSender,
  ) {
    if (source.environmentId === (yield* environment.getEnvironmentId)) {
      return yield* refused("The source must be another environment.");
    }
    if (input.contextCarry?.mode === "recent" && input.contextCarry.tokens < 4_000) {
      return yield* refused("Carry at least 4,000 recent tokens.");
    }
    if (input.history.messageCount > HISTORY_MAX_MESSAGES) return yield* refused(TOO_LARGE);
    const hash = yield* digest
      .digest(Digest.sha256, importIdentity(input, source))
      .pipe(Effect.mapError(unavailable));
    return ThreadId.make(`thread:handoff:${Hex.encode(hash)}`);
  });

  /** An incoming conversation as admission sees it, naming inline messages as a blob would. */
  const admissionOf = Effect.fn("ThreadHandoff.admissionOf")(function* (
    input: IncomingConversation,
  ) {
    const { projectId, title, modelSelection } = input;
    const runtimeMode = "runtimeMode" in input ? input.runtimeMode : undefined;
    const contextCarry = "contextCarry" in input ? input.contextCarry : undefined;
    const named = {
      projectId,
      title,
      ...(modelSelection !== undefined && { modelSelection }),
      ...(runtimeMode !== undefined && { runtimeMode }),
      ...(contextCarry !== undefined && { contextCarry }),
    };
    if (!("messages" in input)) return { ...named, history: input.history };
    if (!hasValidTimestamps(input.messages)) {
      return yield* refused("Each imported message needs a valid timestamp.");
    }
    const { history } = yield* describeHistory(input.messages, true);
    return { ...named, history };
  });

  /**
   * The messages of an incoming conversation: inline, or read from its staged blob, which must be
   * exactly what the source named before anything is imported.
   */
  const incomingMessages = Effect.fn("ThreadHandoff.incomingMessages")(function* (
    input: IncomingConversation,
  ) {
    if ("messages" in input) return input.messages;
    const notIntact = () =>
      refused("The conversation did not arrive intact, so nothing was imported.");
    const file = yield* takeBlob(input.historyBlob, "conversation", HISTORY_MAX_BYTES);
    const json = yield* fileSystem.readFile(file).pipe(Effect.mapError(unavailable));
    const hash = yield* digest.digest(Digest.sha256, json).pipe(Effect.mapError(unavailable));
    if (Hex.encode(hash) !== input.history.sha256) return yield* notIntact();
    // Counted before decoding, so a crafted array never becomes more objects than it declares.
    const limit = Math.min(input.history.messageCount, HISTORY_MAX_MESSAGES);
    if (arrayRecordsPast(json, limit)) {
      return yield* refused(
        "The conversation holds more messages than it declared, so nothing was imported.",
      );
    }
    const messages = yield* decodeMessages(new TextDecoder().decode(json)).pipe(
      Effect.mapError(notIntact),
    );
    if (messages.length !== input.history.messageCount) return yield* notIntact();
    if (!hasValidTimestamps(messages)) {
      return yield* refused("Each imported message needs a valid timestamp.");
    }
    return messages;
  });

  /** The records an incoming conversation carries, checked whole before anything is imported. */
  const incomingRecords = Effect.fn("ThreadHandoff.incomingRecords")(function* (
    input: IncomingConversation,
    origin: OrchestrationV2LinkOrigin,
    sourceEnvironmentId: EnvironmentId,
    threadId: ThreadId,
    pairedEnvironment: EnvironmentId | undefined,
    externalSender: EnvironmentId | undefined,
  ) {
    if (!("recordsBlob" in input) || input.recordsBlob === undefined) return null;
    const file = yield* takeBlob(input.recordsBlob, "thread's records", RECORDS_MAX_BYTES, {
      owner: origin.sessionId,
      targetThread: threadId,
    });
    const bytes = yield* fileSystem.readFile(file).pipe(Effect.mapError(unavailable));
    const sha256 = Hex.encode(
      yield* digest.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable)),
    );
    const json = new TextDecoder().decode(bytes);
    const records = yield* decodeRecords(json).pipe(
      Effect.mapError(() =>
        refused("The thread's records did not arrive intact, so nothing was imported."),
      ),
    );
    const documents = records.documents ?? [];
    for (const { externalCopy, metadata, contentVersion } of documents) {
      if (externalCopy === undefined) continue;
      const source = metadata?.source;
      if (
        externalSender === undefined ||
        source?.kind !== "external-reference" ||
        needsPrivateSummary(metadata) ||
        source.id !== externalCopy.originalId ||
        externalCopy.namespace !==
          externalDocumentNamespace({
            ...source,
            environmentId: externalSender,
            projectId: externalCopy.projectId,
          }) ||
        contentVersion !== externalCopy.revision.slice("sha256:".length) ||
        !validExternalDocumentSnapshot(externalCopy)
      )
        return yield* refused(
          "The transferred work contains an invalid or unauthorized external copy.",
        );
    }
    const documentKeys = new Set(
      documents.map(({ groupId, linkId }) => JSON.stringify([groupId, linkId])),
    );
    if (documentKeys.size !== documents.length)
      return yield* refused("The transferred work contains duplicate document links.");
    const groups = new Map(records.groups?.map((group) => [group.id, group]));
    if (records.groups !== undefined && groups.size !== records.groups.length) {
      return yield* refused("The transferred work contains duplicate goals or arcs.");
    }
    const associated = new Set<GroupId>();
    for (const group of groups.values()) {
      if (
        group.kind !== "goal" &&
        (group.sourceChecks?.length || group.sourceCheckSnapshots?.length)
      )
        return yield* refused("Only a goal can carry check evidence.");
      if (!group.member) continue;
      const seen = new Set<GroupId>();
      for (let current: typeof group | undefined = group; current !== undefined;) {
        if (seen.has(current.id))
          return yield* refused("The transferred work has a circular parent link.");
        if (current.kind === "group")
          return yield* refused("The handoff can only carry goals and arcs.");
        seen.add(current.id);
        associated.add(current.id);
        current = current.parentId === null ? undefined : groups.get(current.parentId);
      }
    }
    if (associated.size !== groups.size) {
      return yield* refused("The handoff includes work unrelated to the transferred thread.");
    }
    const problem = ThreadWorkspace.carriedRecordsProblem(
      carriedWorkspace(withoutMessageRefs(records)),
    );
    if (problem !== null) {
      return yield* refused(
        `The thread's records are not well formed, so nothing was imported: ${peerText(problem)}`,
      );
    }
    const label = origin.label.trim() || sourceEnvironmentId;
    const namesUser = mayNameUser(origin, sourceEnvironmentId, pairedEnvironment);
    return {
      records: namesUser ? records : withUnconfirmedUser(records, label),
      namesUser,
      sha256,
      source: { environmentId: sourceEnvironmentId, label },
    } satisfies IncomingRecords;
  });

  const deriveGroupIds = Effect.fn("ThreadHandoff.deriveGroupIds")(function* (
    threadId: ThreadId,
    incoming: IncomingRecords,
  ) {
    const commandId = CommandId.make(`thread-handoff:${threadId}:groups`);
    const importedGroupId = Effect.fn("ThreadHandoff.importedGroupId")(function* (
      sourceId: string,
    ) {
      const bytes = new TextEncoder().encode(
        yield* encodeGroupIdentity([commandId, incoming.sha256, sourceId]).pipe(
          Effect.mapError(unavailable),
        ),
      );
      const hash = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
      return GroupId.make(
        `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
      );
    });
    const groupIds = new Map<GroupId, GroupId>();
    for (const group of incoming.records.groups ?? [])
      groupIds.set(group.id, yield* importedGroupId(group.id));
    const fallback = yield* importedGroupId("fallback");
    return { commandId, groupIds, fallback };
  });

  const importGroupRecords = Effect.fn("ThreadHandoff.importGroupRecords")(function* (
    threadId: ThreadId,
    projectId: ProjectId,
    incoming: IncomingRecords,
    { commandId, groupIds, fallback }: Effect.Success<ReturnType<typeof deriveGroupIds>>,
    checkout: string | undefined,
    externalSender: EnvironmentId | undefined,
    workspace: "pending" | "persisted",
  ) {
    const carried = incoming.records;
    const groups = carried.groups ?? [];
    const thread = { environmentId: yield* environment.getEnvironmentId, threadId };
    const homeProject = { environmentId: thread.environmentId, projectId };
    const actor = { kind: "system" } as const;
    const now = DateTime.formatIso(yield* DateTime.now);
    const [previous] = yield* sql<{ request_digest: string }>`
      SELECT request_digest FROM orchestration_group_events WHERE command_id = ${commandId}
    `;
    if (previous !== undefined && previous.request_digest !== incoming.sha256)
      return yield* unavailable();
    const projection =
      previous === undefined ? undefined : yield* readGroupProjection(sql, thread, true);
    const supportsSummaries =
      checkout !== undefined &&
      carried.documents?.some(({ summary }) => summary !== undefined) &&
      (yield* environment.getDescriptor).capabilities.threadHandoffDocumentSummaries === true;
    const supportsExternalCopies =
      checkout !== undefined &&
      path.isAbsolute(checkout) &&
      !isNetworkPath(checkout) &&
      externalSender !== undefined &&
      externalDocuments !== undefined &&
      privateDocuments !== undefined &&
      carried.documents?.some(({ externalCopy }) => externalCopy !== undefined) &&
      (yield* environment.getDescriptor).capabilities.threadHandoffExternalCopies === true;
    const destinationThread =
      (supportsSummaries && privateDocuments !== undefined) || supportsExternalCopies
        ? (yield* snapshotOf(threadId)).projection.thread
        : undefined;
    const scope =
      destinationThread !== undefined && checkout !== undefined
        ? yield* summaryScope(destinationThread, checkout)
        : undefined;
    const externalAccess =
      supportsExternalCopies &&
      scope?.runtimeMode === "full-access" &&
      destinationThread?.runtimeMode === "full-access" &&
      !(yield* (
        managedFolders?.isScratchProject(destinationThread.projectId, checkout) ??
          Effect.succeed(false)
      ))
        ? externalDocumentReadAccess(
            (yield* instances.getInstance(destinationThread.modelSelection.instanceId))?.driverKind,
            yield* HostProcess.Platform,
            scope.sandboxPolicy,
            scope.runtimeMode,
          )
        : undefined;
    const importedDocuments = new Map<GroupId, NonNullable<Group["documentLinks"]>[number][]>();
    const reboundDocuments = yield* Effect.forEach(
      carried.documents ?? [],
      Effect.fn("ThreadHandoff.rebindDocument")(function* (entry) {
        const { summary: _summary, externalCopy, ...requirement } = entry;
        const metadata = requirement.metadata;
        const missing =
          metadata?.source.kind === "external-reference"
            ? {
                groupId: entry.groupId,
                linkId: entry.linkId,
                revision: entry.revision,
                outcome: "missing" as const,
              }
            : { ...requirement, outcome: "missing" as const };
        if (metadata === undefined || entry.contentVersion === undefined) return { missing };
        const source = metadata.source;
        let rebound: NonNullable<Group["documentLinks"]>[number]["source"];
        let version: string | undefined;
        let pendingMarkdown: { version: number; content: string; format: "markdown" } | undefined;
        if (source.kind === "artifact") {
          const revision = carried.artifacts.find(({ id }) => id === source.id)?.versions.at(-1);
          if (revision?.format !== "markdown") return { missing };
          const bytes = new TextEncoder().encode(`${revision.version}:${revision.content}`);
          version = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
          rebound = { ...source, thread };
          if (workspace === "pending")
            pendingMarkdown = {
              version: revision.version,
              content: revision.content,
              format: "markdown",
            };
        } else if (source.kind === "project" && checkout !== undefined) {
          version = yield* projectDocumentVersion(checkout, source.path);
          rebound = { ...source, ...homeProject };
        } else if (
          source.kind === "external-reference" &&
          externalCopy !== undefined &&
          externalAccess?.kind === "full"
        ) {
          version = externalCopy.revision.slice("sha256:".length);
          rebound = { ...source, ...homeProject };
        } else {
          return { missing };
        }
        if (version !== entry.contentVersion) return { missing };
        const groupId = groupIds.get(entry.groupId) ?? fallback;
        const links = importedDocuments.get(groupId) ?? [];
        if (
          links.length >= MAX_GROUP_DOCUMENT_LINKS ||
          links.some(({ id }) => id === entry.linkId)
        ) {
          return { missing };
        }
        const link = {
          ...(incoming.namesUser ? metadata : withoutUsersChoice(metadata)),
          id: entry.linkId,
          revision: entry.revision,
          source: rebound,
        };
        links.push(link);
        importedDocuments.set(groupId, links);
        return { missing, target: { groupId, link, pendingMarkdown } };
      }),
    );
    const groupRecords: Group[] = [];
    const memberships: GroupMembership[] = [];
    const add = Effect.fn("ThreadHandoff.addImportedGroup")(function* (
      group: Group,
      member: boolean,
    ) {
      const links = importedDocuments.get(group.id);
      groupRecords.push({
        ...group,
        ...(links !== undefined && {
          documentLinks: links,
          documentLinkRevision: Math.max(...links.map(({ revision }) => revision)),
        }),
      });
      if (member)
        memberships.push({
          id: GroupMembershipId.make(yield* random.uuidV4()),
          groupId: group.id,
          thread,
          relation: "member",
          order: 0,
          addedBy: actor,
          createdAt: now,
          updatedAt: now,
        });
    });
    const common = {
      homeProject,
      leadThread: null,
      briefRef: null,
      trackerLinks: [],
      createdAt: now,
      updatedAt: now,
    };
    const needsFallback =
      importedDocuments.has(fallback) ||
      groups.some(
        ({ kind, parentId }) => kind === "goal" && (parentId === null || !groupIds.has(parentId)),
      );
    if (needsFallback)
      yield* add(
        {
          ...common,
          id: fallback,
          name: "Transferred thread",
          parentId: null,
          kind: "initiative",
          order: 0,
          notes: "",
          notesEditedAt: null,
          status: "active",
          statusChangedAt: now,
        },
        importedDocuments.has(fallback),
      );
    for (const group of groups) {
      const parent = group.parentId === null ? undefined : groupIds.get(group.parentId);
      const [firstCheck, ...remainingChecks] = group.sourceChecks ?? [];
      // A peer can attest only to its own report. Name the immediate sender of older claims.
      const sourceCheckSnapshots: SourceCheckSnapshot[] = (group.sourceCheckSnapshots ?? []).map(
        (snapshot) => ({ ...snapshot, relayedBy: incoming.source }),
      );
      if (firstCheck !== undefined) {
        sourceCheckSnapshots.push({
          sourceEnvironmentId: incoming.source.environmentId,
          sourceLabel: incoming.source.label,
          sourceGoalId: group.id,
          capturedAt: now,
          checks: [firstCheck, ...remainingChecks],
        });
      }
      yield* add(
        {
          ...common,
          id: groupIds.get(group.id)!,
          name: group.name,
          parentId: group.kind === "goal" ? (parent ?? fallback) : null,
          kind: group.kind,
          order: groupRecords.length,
          ...(group.purpose === undefined ? {} : { purpose: group.purpose }),
          ...(group.kind === "goal" && group.planCleared
            ? { plan: { at: now, phases: [], cleared: true } }
            : {}),
          notes: group.notes,
          notesEditedAt: group.notes === "" ? null : now,
          status: group.status,
          statusChangedAt: group.status === null ? null : now,
          ...(group.statusReason !== undefined && { statusReason: group.statusReason }),
          ...(group.kind === "goal" &&
            sourceCheckSnapshots.length > 0 && {
              sourceCheckSnapshots: sourceCheckSnapshots.slice(-MAX_SOURCE_CHECK_SNAPSHOTS),
            }),
          ...(group.kind === "goal" &&
            group.decisions.length > 0 && {
              decisions: group.decisions.map((decision) => ({ ...decision, recordedBy: actor })),
            }),
        },
        group.member,
      );
    }
    const conflicts = (existing: readonly Group[]) => {
      const ids = new Set(existing.map(({ id }) => id));
      return groupRecords.some(({ id }) => ids.has(id));
    };
    if (previous === undefined && groupRecords.length > 0) {
      const before = yield* readGroupProjection(sql);
      if (conflicts(before.groups)) return yield* unavailable();
    }
    const draft = { sequence: 0, groups: groupRecords, memberships };
    const eligible = persistedLinks(projection ?? draft, thread);
    const documents = yield* Effect.forEach(
      reboundDocuments,
      Effect.fn("ThreadHandoff.confirmDocument")(function* ({ missing, target }, index) {
        if (target === undefined) return missing;
        const { groupId, link, pendingMarkdown } = target;
        const observed = eligible.find(
          (candidate) => candidate.groupId === groupId && candidate.id === link.id,
        );
        if (
          observed === undefined ||
          observed.revision !== link.revision ||
          !NodeUtil.isDeepStrictEqual(observed.source, link.source) ||
          observed.choice !== link.choice ||
          observed.userChoice !== link.userChoice ||
          observed.userPinned !== link.userPinned
        )
          return missing;
        const {
          externalCopy: _copy,
          summary: _summary,
          ...requirement
        } = carried.documents![index]!;
        if (link.source.kind === "external-reference") {
          if ((observed.attachmentRevision ?? observed.revision) !== link.revision) return missing;
          const copy = carried.documents?.[index]?.externalCopy;
          if (copy === undefined || externalDocuments === undefined) return missing;
          const installed = yield* externalDocuments
            .importSnapshot({
              access: "authorized-workspace",
              scope: {
                thread,
                source: link.source,
                groupId,
                linkId: link.id,
                attachmentRevision: link.revision,
              },
              snapshot: copy,
            })
            .pipe(Effect.orElseSucceed(() => "unavailable" as const));
          if (installed !== "copy") return missing;
        }
        if (!needsPrivateSummary(requirement.metadata))
          return { ...requirement, outcome: "installed" as const };
        const summary = carried.documents?.[index]?.summary;
        if (
          !supportsSummaries ||
          summary === undefined ||
          privateDocuments === undefined ||
          scope === undefined
        )
          return missing;
        const saved = yield* privateDocuments
          .handoffSummary({
            ...scope,
            groupId,
            link: observed,
            incoming: summary,
            create: previous === undefined,
            ...(pendingMarkdown !== undefined && { pendingMarkdown }),
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (saved === undefined) return missing;
        return {
          ...requirement,
          summaryVersion: {
            sourceRevision: saved.sourceRevision,
            summaryRevision: saved.summaryRevision,
          },
          outcome: "installed" as const,
        };
      }),
    );
    if (previous === undefined && groupRecords.length > 0) {
      const failedExternalLinks = new Set<NonNullable<Group["documentLinks"]>[number]>(
        reboundDocuments.flatMap(({ target }, index) =>
          target?.link.source.kind === "external-reference" &&
          documents[index]?.outcome === "missing"
            ? [target.link]
            : [],
        ),
      );
      const savedGroups = groupRecords.map((group) => {
        const { documentLinks, documentLinkRevision: _revision, ...rest } = group;
        const links = documentLinks?.filter((link) => !failedExternalLinks.has(link));
        return links === undefined || links.length === 0
          ? rest
          : {
              ...rest,
              documentLinks: links,
              documentLinkRevision: Math.max(...links.map(({ revision }) => revision)),
            };
      });
      yield* sink.commitGroupChange(
        Effect.gen(function* () {
          const [saved] = yield* sql<{ sequence: number }>`
            SELECT sequence FROM orchestration_group_events WHERE command_id = ${commandId}
          `;
          if (saved !== undefined) return yield* unavailable();
          const before = yield* readGroupProjection(sql);
          if (conflicts(before.groups)) return yield* unavailable();
          const sequence = yield* recordGroupChange(sql, {
            type: "groups.imported",
            command: { id: commandId, requestDigest: incoming.sha256 },
            before,
            after: {
              groups: [...before.groups, ...savedGroups],
              memberships: [...before.memberships, ...memberships],
            },
            now,
            actor,
          });
          return { sequence, committed: true };
        }),
      );
    }
    return {
      ...(carried.groups !== undefined && { groups: groups.length }),
      ...(carried.documents !== undefined && { documents }),
    };
  });

  /**
   * Gives a thread its carried records through each store's own create path, and answers for
   * what the thread holds: the receipt of the records it accepted first, whatever digest they
   * had, or null when its stores hold other data than these records. A store that already holds
   * exactly these records, as an earlier delivery cut short left them, counts as saved.
   */
  const importRecords = Effect.fn("ThreadHandoff.importRecords")(function* (
    threadId: ThreadId,
    projectId: ProjectId,
    incoming: IncomingRecords,
    checkout?: string,
    externalSender?: EnvironmentId,
  ) {
    const failed = () =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "The thread's records could not be saved on the destination. Try again.",
      });
    const accepted = yield* records.readRecords(threadId).pipe(Effect.mapError(failed));
    if (
      accepted !== null &&
      (accepted.sha256 !== incoming.sha256 || incoming.records.documents === undefined)
    )
      return accepted;
    const ids = yield* deriveGroupIds(threadId, incoming).pipe(Effect.mapError(failed));
    const saveGroups = importGroupRecords(
      threadId,
      projectId,
      incoming,
      ids,
      checkout,
      externalSender,
      "persisted",
    ).pipe(Effect.mapError(failed));
    if (accepted !== null) return { ...accepted, ...(yield* saveGroups) };
    const carried = withoutMessageRefs(incoming.records, ids.groupIds);
    // Scoped cards need their groups committed before publication. While adopt holds the
    // workspace permit, summaries must use the verified artifact about to be published.
    const saveScopedGroups = carried.questions.some(
      ({ targetGroupId }) => targetGroupId !== undefined,
    )
      ? yield* Effect.cached(
          importGroupRecords(
            threadId,
            projectId,
            incoming,
            ids,
            checkout,
            externalSender,
            "pending",
          ).pipe(Effect.mapError(failed)),
        )
      : undefined;
    const notOurs = (store: string) =>
      Effect.logWarning("thread-handoff.records-not-saved", { threadId, store }).pipe(
        Effect.as(null),
      );
    const adopted = yield* workspaces
      .adopt({
        threadId,
        records: carriedWorkspace(carried),
        ...(saveScopedGroups !== undefined && { beforeWrite: Effect.asVoid(saveScopedGroups) }),
      })
      .pipe(Effect.mapError(failed));
    if (adopted === "different") return yield* notOurs("workspace");
    if (carried.notes.trim() !== "") {
      const note = yield* notes.get({ threadId }).pipe(Effect.mapError(failed));
      if (note.revision === null) {
        yield* notes
          .save({ threadId, expectedRevision: null, text: carried.notes, includeThreadId: true })
          .pipe(Effect.mapError(failed));
      } else if (note.text !== carried.notes) {
        return yield* notOurs("notes");
      }
    }
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    const linked = shell === null ? [] : threadPullRequestsOf(shell);
    let dropped = 0;
    for (const pullRequest of carried.pullRequests) {
      // The URL is what a person opens, so it must name the pull request the link claims.
      const target = yield* resolveTarget({ url: pullRequest.url }, undefined).pipe(Effect.option);
      if (Option.isNone(target) || !threadPullRequestKeysEqual(target.value, pullRequest)) {
        dropped++;
        continue;
      }
      if (linked.some((link) => threadPullRequestKeysEqual(link, target.value))) continue;
      yield* threads
        .dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(
            `thread-handoff:${threadId}:pull-request:${target.value.host}/${target.value.repository}#${target.value.number}`,
          ),
          threadId,
          host: target.value.host,
          repository: target.value.repository,
          number: target.value.number,
          url: target.value.url,
          source: pullRequest.source,
          ...(pullRequest.repositoryWebUrl !== undefined && {
            repositoryWebUrl: pullRequest.repositoryWebUrl,
          }),
        })
        .pipe(Effect.mapError(failed));
    }
    const receipt: ThreadHandoffRecordsReceipt = {
      ...recordsReceiptOf(carried, incoming.sha256),
      ...(yield* adopted === "adopted" && saveScopedGroups !== undefined
        ? saveScopedGroups
        : saveGroups),
      pullRequests: carried.pullRequests.length - dropped,
      ...(dropped > 0 && { droppedPullRequests: dropped }),
    };
    yield* records.writeRecords(threadId, receipt).pipe(Effect.mapError(failed));
    return receipt;
  });

  /** Whether this link already imported the conversation, or the model a new import uses. */
  const admit = Effect.fn("ThreadHandoff.admit")(function* (
    input: AdmittedConversation,
    threadId: ThreadId,
    origin: OrchestrationV2LinkOrigin,
    linkRuntimeMode: RuntimeMode,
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
    const currentSettings = yield* arrivingSettings;
    const resolved = resolveProjectSettings(currentSettings, input.projectId, project.value);
    // The source's mode, never broader than a new thread here gets or the link allows.
    const runtimeMode = [resolved.settings.defaultRuntimeMode, linkRuntimeMode].reduce(
      (narrowest, mode) => (runtimeModeRank(mode) < runtimeModeRank(narrowest) ? mode : narrowest),
      input.runtimeMode ?? "approval-required",
    );
    const stored = resolved.overrides.defaultModelSelection ?? null;
    // A default the project turned off stays a candidate so the refusal can say so; a hidden
    // model is skipped, as new threads skip it.
    const projectDefault =
      resolved.sources.defaultModelSelection === "project"
        ? resolved.settings.defaultModelSelection
        : stored !== null &&
            !resolveProjectProviderInstanceEnabled(
              currentSettings,
              input.projectId,
              stored.instanceId,
            )
          ? stored
          : null;
    const providers = yield* registry.getProviders;
    // The thread keeps its own provider and model; the defaults stand in only when it cannot.
    const candidates = [
      {
        name: "the thread's provider",
        selection: input.modelSelection,
        none: "the source did not say which provider the thread used",
      },
      {
        name: "the project's default",
        selection: projectDefault,
        none:
          stored === null
            ? "the project has no default"
            : `the project's default, ${stored.model}, is a hidden model`,
      },
      {
        name: "this machine's default",
        selection: currentSettings.defaultModelSelection,
        none: "this machine has no default",
      },
    ];
    const reasons: string[] = [];
    for (const { name, selection, none } of candidates) {
      if (selection == null) {
        reasons.push(none);
        continue;
      }
      const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
      const reason = unusableHere(provider, currentSettings, input.projectId, runtimeMode);
      if (reason === null) {
        return {
          imported: false,
          selection: { instanceId: selection.instanceId, model: selection.model },
          runtimeMode,
        } as const;
      }
      reasons.push(`${name}, ${provider?.displayName ?? selection.instanceId}, ${reason}`);
    }
    return yield* refused(
      `No provider here can continue this thread: ${reasons.join("; ")}. Set an available default provider for the destination project.`,
    );
  });

  /**
   * The instance a carried session of `driver` runs on here: the source's instance id when it
   * exists here and is usable, else the project's default when it is that driver, else the first
   * usable instance of that driver.
   */
  const nativeSessionInstance = Effect.fn("ThreadHandoff.nativeSessionInstance")(function* (
    driver: string,
    sourceInstanceId: ProviderInstanceId,
    projectId: ProjectId,
    projectDefault: ProviderInstanceId,
    runtimeMode: RuntimeMode,
  ) {
    const currentSettings = yield* arrivingSettings;
    const usable = (yield* registry.getProviders).filter(
      (provider) =>
        provider.driver === driver && usableHere(provider, currentSettings, projectId, runtimeMode),
    );
    return (
      usable.find((provider) => provider.instanceId === sourceInstanceId) ??
      usable.find((provider) => provider.instanceId === projectDefault) ??
      usable[0] ??
      null
    );
  });

  /** Where this machine would check out a handed-off workspace, or why it would not take one. */
  const workspaceTarget = Effect.fn("ThreadHandoff.workspaceTarget")(function* (
    projectId: ProjectId,
    origin: OrchestrationV2LinkOrigin,
  ) {
    if (origin.access !== "full-access") {
      return { refused: "The destination takes files only over a link paired with full access." };
    }
    if ((yield* readWorktreeProvider(settings)) !== "xwing") {
      return {
        refused:
          "The destination does not use Xwing environments, so it cannot check out the files.",
      };
    }
    const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* refused("The destination project is unavailable.");
    const repositoryPath = project.value.workspaceRoot;
    const identity = yield* repositoryIdentities.resolve(repositoryPath);
    if (identity === null) {
      return {
        refused: "The project on the destination has no Git remote to rebuild the files on.",
      };
    }
    const git = yield* transfer.requireImportableGit(repositoryPath).pipe(Effect.result);
    if (git._tag === "Failure") {
      return {
        refused:
          git.failure._tag === "WorkspaceImportError"
            ? git.failure.message
            : "The destination could not run Git to check its version.",
      };
    }
    return { repositoryPath, remote: repositoryGroupingRemoteOf(identity) };
  });

  /** This machine's one project for `repository`, if it has one. */
  const projectFor = Effect.fn("ThreadHandoff.projectFor")(function* (
    repository: RepositoryIdentity,
  ) {
    const matches = yield* listMatchingLinkedProjects(repository, (cursor) =>
      projects.listPage({ cursor, limit: 100 }).pipe(Effect.mapError(unavailable)),
    );
    if (matches.length > 1) return yield* refused(SEVERAL_PROJECTS);
    return matches[0]?.id;
  });

  /**
   * Clones `url` beside `checkout` and moves it there only once it is complete and is a checkout
   * of `repository`, so `checkout` never holds a partial or wrong clone, and nothing already
   * there is replaced. The temporary folder goes either way.
   */
  const cloneInto = Effect.fn("ThreadHandoff.cloneInto")(function* (input: {
    readonly checkout: string;
    readonly url: string;
    readonly repository: RepositoryIdentity;
    readonly label: string;
  }) {
    const { checkout, label } = input;
    const temporary = path.join(
      path.dirname(checkout),
      `.${path.basename(checkout)}.weave-handoff-${yield* random.uuidV4()}`,
    );
    yield* Effect.gen(function* () {
      yield* repositories
        .cloneRepository(
          { remoteUrl: input.url, destinationPath: temporary },
          { timeoutMs: CLONE_TIMEOUT_MS },
        )
        .pipe(
          Effect.mapError((error) =>
            refused(`The other machine could not clone ${label} into ${checkout}: ${error.detail}`),
          ),
        );
      const cloned = yield* repositoryIdentities.resolve(temporary);
      if (
        cloned === null ||
        repositoryGroupingKeyOf(cloned) !== repositoryGroupingKeyOf(input.repository)
      ) {
        return yield* refused(
          `The other machine cloned this repository's origin, but it is not ${label}, so it removed the clone.`,
        );
      }
      if (yield* fileSystem.exists(checkout).pipe(Effect.mapError(unavailable))) {
        return yield* refused(
          `${checkout} appeared on the other machine while it cloned, so it was left as it is. Try again.`,
        );
      }
      yield* fileSystem.rename(temporary, checkout).pipe(Effect.mapError(unavailable));
    }).pipe(
      Effect.ensuring(
        fileSystem.remove(temporary, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
    );
  });

  /**
   * This machine's project for `repository`: the one it has, else its checkout in the folder for
   * new projects, registered, else a clone of the repository's origin there. A folder there that
   * holds anything else is refused and left as it is.
   */
  const localProject = Effect.fn("ThreadHandoff.localProject")(function* (
    repository: RepositoryIdentity,
    origin: OrchestrationV2LinkOrigin,
  ) {
    const found = yield* projectFor(repository);
    if (found !== undefined) return found;
    // Adding a project lets the link write a folder and run Git with this machine's credentials.
    if (origin.access !== "full-access") {
      return yield* refused(`${ADD_PROJECT} It adds one itself only over a full-access link.`);
    }
    // The folder and title come from the address it would clone, so they name that repository.
    const url = repository.origin?.remoteUrl ?? repository.locator.remoteUrl;
    const name = repositoryNameOf(url);
    if (name === undefined || !CHECKOUT_NAME.test(name)) return yield* refused(ADD_PROJECT);
    const label = peerText(repository.displayName ?? repository.canonicalKey);
    const { addProjectBaseDirectory } = yield* settings.getSettings.pipe(
      Effect.mapError(unavailable),
    );
    const checkout = path.resolve(
      expandHomePath(addProjectBaseDirectory || DEFAULT_CHECKOUT_FOLDER, home),
      name,
    );
    // One handoff at a time prepares a folder; the next finds what the first added.
    return yield* checkoutLocks.withLock(
      checkout,
      Effect.gen(function* () {
        const added = yield* projectFor(repository);
        if (added !== undefined) return added;
        if (yield* fileSystem.exists(checkout).pipe(Effect.mapError(unavailable))) {
          const there = yield* repositoryIdentities.resolve(checkout);
          if (
            there === null ||
            repositoryGroupingKeyOf(there) !== repositoryGroupingKeyOf(repository)
          ) {
            return yield* refused(
              `${checkout} on the other machine is not a checkout of ${label}, so it was left as it is. Move it, or add the project there yourself, then try again.`,
            );
          }
          // The resolver walks up to the Git root, so a folder inside a checkout still matches.
          if (!(yield* transfer.isCompleteCheckout(checkout))) {
            return yield* refused(
              `${checkout} on the other machine is not a finished checkout of its own, such as a folder inside another checkout or an interrupted clone, so it was left as it is. Finish or move it, then try again.`,
            );
          }
        } else if (!CLONEABLE_URL.test(url)) {
          return yield* refused(
            `${ADD_PROJECT} It clones only https and ssh addresses, and this repository's origin is neither.`,
          );
        } else {
          yield* cloneInto({ checkout, url, repository, label });
        }
        // A clone stays when registering fails, so a retry registers it without cloning again.
        const id = yield* random.uuidV4();
        const project = yield* projects
          .create({
            commandId: CommandId.make(`thread-handoff-project:${id}`),
            projectId: ProjectId.make(id),
            title: name,
            workspaceRoot: checkout,
          })
          .pipe(
            Effect.mapError((error) =>
              refused(`The other machine could not add ${checkout} as a project: ${error.message}`),
            ),
          );
        return project.id;
      }),
    );
  });

  const check = Effect.fn("ThreadHandoff.check")(function* (
    checked: CheckedConversation,
    source: OrchestrationV2LinkedSender,
    origin: OrchestrationV2LinkOrigin,
    workspace?: typeof ThreadHandoffWorkspaceRequest.Type,
    linkRuntimeMode: RuntimeMode = "approval-required",
  ) {
    const projectId =
      "repository" in checked ? yield* localProject(checked.repository, origin) : checked.projectId;
    const input = {
      title: checked.title,
      history: checked.history,
      ...(checked.modelSelection === undefined ? {} : { modelSelection: checked.modelSelection }),
      ...(checked.runtimeMode === undefined ? {} : { runtimeMode: checked.runtimeMode }),
      projectId,
    };
    // The source learns which project it found or added, and names it from then on.
    const named = "repository" in checked ? { projectId } : {};
    const threadId = yield* incomingThreadId(input, source);
    const admitted = yield* admit(input, threadId, origin, linkRuntimeMode);
    const issue = (blob: typeof ThreadHandoffBlobRequest.Type, targetThread?: ThreadId) =>
      blobs
        .issueUpload({
          ...blob,
          owner: origin.sessionId,
          ...(targetThread !== undefined && { targetThread }),
        })
        .pipe(
          Effect.map(({ blobId, relativeUrl }) => ({ blobId, relativeUrl })),
          Effect.mapError((error) => refused(error.message)),
        );
    // Issued only once the rest is accepted, so a refusal leaves no upload reserved.
    const historyLink = Effect.gen(function* () {
      return {
        ...(checked.historyUpload !== undefined && {
          history: yield* issue(checked.historyUpload),
        }),
        ...(checked.recordsUpload !== undefined && {
          records: yield* issue(checked.recordsUpload, threadId),
        }),
      };
    });
    if (workspace === undefined) {
      return { accepted: true, ...named, ...(yield* historyLink) } as const;
    }
    const target = yield* workspaceTarget(input.projectId, origin);
    if ("refused" in target) {
      return { accepted: true, ...named, workspace: { refused: target.refused } } as const;
    }
    // Refused here, before the source stops anything or uploads its files.
    if (
      admitted.imported &&
      (yield* records.read(threadId).pipe(Effect.mapError(unavailable))) === null
    ) {
      return yield* conversationOnlyImported();
    }
    // The conversation's own blobs are reserved first, so optional ones never crowd them out.
    const conversationLinks = yield* historyLink;
    const uploads = yield* Effect.forEach(workspace.blobs, (blob) => issue(blob));
    // The session and sibling environments are optional, so links they cannot have, such as
    // over the link's quota, refuse only them.
    const optionalLinks = (requests: ReadonlyArray<typeof ThreadHandoffBlobRequest.Type>) =>
      Effect.forEach(requests, (blob) => issue(blob)).pipe(
        Effect.map((issued) => ({ uploads: issued })),
        Effect.catch((error) => Effect.succeed({ refused: error.message })),
      );
    const scratch =
      workspace.scratch === undefined
        ? undefined
        : yield* issue(workspace.scratch).pipe(
            Effect.map((issued) => ({ upload: issued })),
            Effect.catch((error) => Effect.succeed({ refused: error.message })),
          );
    const nativeRefusal =
      workspace.nativeSession === undefined ? null : nativeSessionRefusal(workspace.nativeSession);
    const nativeSession =
      workspace.nativeSession === undefined
        ? undefined
        : nativeRefusal !== null
          ? { refused: nativeRefusal }
          : yield* optionalLinks(workspace.nativeSession.files);
    const siblings =
      workspace.siblings === undefined || workspace.siblings.length === 0
        ? undefined
        : yield* optionalLinks(workspace.siblings);
    const siblingExtras =
      workspace.siblingExtras === undefined || workspace.siblingExtras.length === 0
        ? undefined
        : yield* optionalLinks(workspace.siblingExtras);
    return {
      accepted: true,
      ...named,
      ...conversationLinks,
      workspace: {
        uploads,
        ...(scratch !== undefined && { scratch }),
        ...(nativeSession !== undefined && { nativeSession }),
        ...(siblings !== undefined && { siblings }),
        ...(siblingExtras !== undefined && { siblingExtras }),
      },
    } as const;
  });

  const takeBlob = (
    blob: ThreadHandoffBlob,
    what: string,
    maxBytes: number,
    binding?: { readonly owner: string; readonly targetThread: ThreadId },
  ) =>
    blobs
      .take(blob, maxBytes, binding)
      .pipe(
        Effect.mapError((error) =>
          refused(`The ${what} did not arrive intact, so nothing was imported. ${error.message}`),
        ),
      );

  /** Checks the evidence archive without writing it; a bad archive refuses the whole handoff. */
  const stageEvidence = Effect.fn("ThreadHandoff.stageEvidence")(function* (
    workspace: ThreadHandoffWorkspace,
  ) {
    if (workspace.evidence === undefined) return undefined;
    const archive = yield* takeBlob(
      workspace.evidence.archive,
      "evidence archive",
      EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_BYTES,
    );
    return yield* evidence
      .stage(archive)
      .pipe(
        Effect.mapError((error) =>
          refused(
            error._tag === "EvidenceArchiveError"
              ? error.message
              : "The evidence folders could not be checked on the destination, so nothing was imported.",
          ),
        ),
      );
  });

  /** Checks the scratch archive without writing it; a bad archive refuses the whole handoff. */
  const stageScratch = Effect.fn("ThreadHandoff.stageScratch")(function* (
    workspace: ThreadHandoffWorkspace,
  ) {
    if (workspace.scratch === undefined) return undefined;
    const archive = yield* takeBlob(
      workspace.scratch.archive,
      "scratch archive",
      EvidenceTransfer.EVIDENCE_ARCHIVE_MAX_BYTES,
    );
    return yield* evidence
      .stageScratch(archive)
      .pipe(
        Effect.mapError((error) =>
          refused(
            error._tag === "EvidenceArchiveError"
              ? error.message
              : "The scratch folder could not be checked on the destination, so nothing was imported.",
          ),
        ),
      );
  });

  /** Writes staged evidence (remapping owned env IDs when provided); a failure partway is reported. */
  const publishEvidence = Effect.fn("ThreadHandoff.publishEvidence")(function* (
    workspace: ThreadHandoffWorkspace,
    staged: EvidenceTransfer.StagedEvidence | undefined,
    envIdRemap: ReadonlyMap<string, string>,
    destEnvId: string | undefined,
  ) {
    if (staged === undefined || workspace.evidence === undefined) {
      return { receipt: undefined, problem: null, envEvidenceRemapped: false };
    }
    const effective =
      envIdRemap.size === 0
        ? staged
        : yield* evidence.stage(staged.archivePath, { envIdRemap }).pipe(Effect.result);
    if ("_tag" in effective && effective._tag === "Failure") {
      return {
        receipt: undefined,
        problem:
          "Copying the evidence folders stopped partway. Files copied before that are complete, and no existing file was replaced.",
        envEvidenceRemapped: false,
      };
    }
    const targetStaged = "_tag" in effective ? effective.success : effective;
    const envEvidenceRemapped =
      destEnvId !== undefined &&
      workspace.sourceXwingEnvironmentId !== undefined &&
      envIdRemap.get(workspace.sourceXwingEnvironmentId) === destEnvId &&
      (targetStaged.entries.some(
        (entry) => entry.segments[0] === "envs" && entry.segments[1] === destEnvId,
      ) ||
        targetStaged.skipped.some((entry) => entry.startsWith(`envs/${destEnvId}/`)));
    const published = yield* evidence.publish(targetStaged).pipe(Effect.result);
    if (published._tag === "Failure") {
      return {
        receipt: undefined,
        problem:
          "Copying the evidence folders stopped partway. Files copied before that are complete, and no existing file was replaced.",
        envEvidenceRemapped: false,
      };
    }
    return {
      receipt: {
        merged: published.success.merged,
        skipped: EvidenceTransfer.listedPaths(published.success.skipped),
        filtered: EvidenceTransfer.listedPaths([
          ...workspace.evidence.filtered,
          ...targetStaged.filtered,
        ]),
      } satisfies ThreadHandoffEvidenceReceipt,
      problem: null,
      envEvidenceRemapped,
    };
  });

  /** Writes staged `.scratch/` into `<destEnvRoot>/.scratch/`; a failure partway is reported. */
  const publishScratch = Effect.fn("ThreadHandoff.publishScratch")(function* (
    workspace: ThreadHandoffWorkspace,
    staged: EvidenceTransfer.StagedEvidence | undefined,
    destEnvRoot: string | null,
  ) {
    if (staged === undefined || workspace.scratch === undefined) {
      return { receipt: undefined, problem: null };
    }
    if (destEnvRoot === null) {
      return {
        receipt: undefined,
        problem:
          "The destination Xwing environment folder could not be found, so the scratch folder was not copied.",
      };
    }
    const targetStaged = yield* evidence
      .stageScratch(staged.archivePath, destEnvRoot)
      .pipe(Effect.result);
    if (targetStaged._tag === "Failure") {
      return {
        receipt: undefined,
        problem:
          "Copying the scratch folder stopped partway. Files copied before that are complete, and no existing file was replaced.",
      };
    }
    const published = yield* evidence.publishScratch(targetStaged.success).pipe(Effect.result);
    if (published._tag === "Failure") {
      return {
        receipt: undefined,
        problem:
          "Copying the scratch folder stopped partway. Files copied before that are complete, and no existing file was replaced.",
      };
    }
    return {
      receipt: {
        merged: published.success.merged,
        skipped: EvidenceTransfer.listedPaths(published.success.skipped),
        filtered: EvidenceTransfer.listedPaths([
          ...workspace.scratch.filtered,
          ...targetStaged.success.filtered,
        ]),
      } satisfies ThreadHandoffScratchReceipt,
      problem: null,
    };
  });

  /**
   * Restores a carried provider session for the thread bound at `worktreePath`, and points the
   * thread's next turn at it. Any failure leaves the thread on its conversation text, with why.
   */
  const importNativeSession = Effect.fn("ThreadHandoff.importNativeSession")(function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly worktreePath: string;
    readonly nativeSession: ThreadHandoffNativeSession;
  }) {
    const { threadId, nativeSession } = input;
    const driver = nativeSession.driver;
    const label = driverLabel(driver);
    const notRestored = (why: string) =>
      Effect.logWarning("thread-handoff.native-session-not-restored", {
        threadId,
        driver,
        why,
      }).pipe(
        Effect.as({
          receipt: null,
          problem: `The ${label} session could not be restored here: ${peerText(why)} This thread continues from the conversation.`,
        }),
      );
    const attempt = Effect.gen(function* () {
      if (!NativeSessionTransfer.isNativeSessionDriver(driver)) {
        return yield* notRestored("this machine does not import it.");
      }
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      if (shell === null) return yield* notRestored("the thread is gone.");
      const instance = yield* nativeSessionInstance(
        driver,
        nativeSession.providerInstanceId,
        input.projectId,
        shell.modelSelection.instanceId,
        shell.runtimeMode,
      );
      if (instance === null) return yield* notRestored(`no usable ${label} provider is set up.`);
      const providerThreadId = idAllocator.derive.providerThread({
        driver,
        providerInstanceId: instance.instanceId,
        nativeThreadId: nativeSession.nativeId,
      });
      // An earlier attempt bound the session and lost its answer: the binding is the receipt.
      const { projection: current } = yield* snapshotOf(threadId);
      const active = current.providerThreads.find(
        (candidate) => candidate.id === current.thread.activeProviderThreadId,
      );
      if (
        active?.id === providerThreadId &&
        active.nativeThreadRef?.nativeId === nativeSession.nativeId &&
        active.nativeMetadata?.importedHistory === true
      ) {
        return { receipt: { driver: active.driver }, problem: null };
      }
      const sessionsHome = yield* sessionHome(instance.instanceId);
      if (sessionsHome === undefined) {
        return yield* notRestored(`the ${label} provider's folder is unknown here.`);
      }
      // Each file may use what the earlier ones left of the session's budget, so a session past
      // it stops while decompressing.
      let budget = NativeSessionTransfer.NATIVE_SESSION_MAX_BYTES;
      const files = yield* Effect.forEach(nativeSession.files, (file) =>
        Effect.gen(function* () {
          const staged = yield* blobs.take(
            file.blob,
            Math.min(NativeSessionTransfer.NATIVE_SESSION_FILE_MAX_BYTES, budget),
          );
          budget -= Number((yield* fileSystem.stat(staged)).size);
          return {
            role: file.role,
            ...(file.name !== undefined && { name: file.name }),
            path: staged,
          };
        }),
      ).pipe(Effect.result);
      if (files._tag === "Failure") {
        return yield* notRestored(
          files.failure._tag === "HandoffBlobError" && files.failure.reason === "too-large"
            ? "its files are larger than this machine takes."
            : "its files did not arrive intact.",
        );
      }
      const installed = yield* natives
        .install({
          driver,
          home: sessionsHome,
          nativeId: nativeSession.nativeId,
          worktreePath: input.worktreePath,
          files: files.success,
        })
        .pipe(Effect.result);
      if (installed._tag === "Failure") return yield* notRestored(installed.failure.message);
      const now = yield* DateTime.now;
      const restoredCwd = input.worktreePath?.trim() || undefined;
      const providerThread = {
        ...importedProviderThread({
          id: providerThreadId,
          appThreadId: threadId,
          driver: instance.driver,
          providerInstanceId: instance.instanceId,
          nativeThreadId: nativeSession.nativeId,
          createdAt: now,
          updatedAt: now,
        }),
        nativeMetadata: {
          importedHistory: true as const,
          ...(restoredCwd === undefined ? {} : { restoredCwd }),
        },
      };
      // Thread commands write whole thread rows, so the re-read and the write hold their lock.
      const bound = yield* threadCommands
        .withLock(
          threadId,
          Effect.gen(function* () {
            const { projection } = yield* snapshotOf(threadId);
            if (projection.runs.length > 0) return "started" as const;
            const { pendingContextCarry: _clearedCarry, ...threadWithoutPendingCarry } =
              projection.thread;
            const committed = yield* sink
              .write({
                unlessNativeThreadOwned: providerThread,
                events: [
                  {
                    id: EventId.make(`thread-handoff:${threadId}:native-session`),
                    type: "provider-thread.updated",
                    threadId,
                    driver: providerThread.driver,
                    providerInstanceId: instance.instanceId,
                    occurredAt: now,
                    payload: providerThread,
                  },
                  {
                    id: EventId.make(`thread-handoff:${threadId}:native-session:thread`),
                    type: "thread.metadata-updated",
                    threadId,
                    providerInstanceId: instance.instanceId,
                    occurredAt: now,
                    payload: {
                      ...threadWithoutPendingCarry,
                      providerInstanceId: instance.instanceId,
                      modelSelection: {
                        instanceId: instance.instanceId,
                        model: nativeSession.model,
                      },
                      activeProviderThreadId: providerThread.id,
                    },
                  },
                ],
              })
              .pipe(Effect.mapError(unavailable));
            return committed.length === 0 ? ("owned" as const) : ("bound" as const);
          }),
        )
        .pipe(
          // Files no thread points at would block a later import of the same session.
          Effect.tap((outcome) =>
            outcome === "bound" ? Effect.void : natives.uninstall(installed.success),
          ),
          Effect.tapError(() => natives.uninstall(installed.success)),
        );
      if (bound === "started") return yield* notRestored("a turn started here first.");
      if (bound === "owned") return yield* notRestored("another thread here already uses it.");
      return { receipt: { driver: providerThread.driver }, problem: null };
    });
    return yield* attempt.pipe(Effect.catch(() => notRestored("it could not be saved.")));
  });

  const createThread = Effect.fn("ThreadHandoff.createThread")(function* (input: {
    readonly conversation: AdmittedConversation;
    readonly threadId: ThreadId;
    readonly selection: Selection;
    readonly runtimeMode: RuntimeMode;
    readonly messages: HandoffMessages;
    readonly source: OrchestrationV2LinkedSender;
    readonly origin: OrchestrationV2LinkOrigin;
    readonly interactionMode: ProviderInteractionMode;
    readonly pairedEnvironment: EnvironmentId | undefined;
    readonly branch: string | null;
  }) {
    const { conversation, threadId, selection, origin } = input;
    const now = yield* DateTime.now;
    // The source names itself; only the environment it paired as may say who wrote what.
    const namesSenders = input.pairedEnvironment === input.source.environmentId;
    // Only such a link may also say that one of the threads here wrote something.
    const speaksForUser = mayNameUser(origin, input.source.environmentId, input.pairedEnvironment);
    const here = yield* environment.getEnvironmentId;
    const threadsHere = new Set(
      yield* Effect.filter(
        new Set(
          input.messages.flatMap(({ origin: sender }) =>
            speaksForUser &&
            (sender?.kind === "thread" || sender?.kind === "subagent") &&
            sender.environmentId === here
              ? [sender.threadId]
              : [],
          ),
        ),
        (id) =>
          threads.getThreadShell(id).pipe(
            Effect.mapError(unavailable),
            Effect.map((shell) => shell !== null),
          ),
      ),
    );
    const thread: OrchestrationV2AppThread = {
      id: threadId,
      projectId: conversation.projectId,
      title: conversation.title,
      providerInstanceId: selection.instanceId,
      modelSelection: { instanceId: selection.instanceId, model: selection.model },
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      branch: input.branch,
      worktreePath: null,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: null,
      historyOrigin: "v1_import",
      ...(conversation.contextCarry === undefined
        ? {}
        : { pendingContextCarry: conversation.contextCarry }),
      linkOrigin: origin,
      continuedFrom: { ...input.source, title: conversation.title, environmentLabel: origin.label },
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
            importedMessageEvents({
              prefix: IMPORT_PREFIX,
              threadId,
              index,
              message: {
                ...message,
                origin: ownOrigin(
                  namesSenders && (speaksForUser || !claimsTrust(message.origin))
                    ? message.origin
                    : undefined,
                  // A thread that moved away and back can hold messages of threads here.
                  (claimed, sender) =>
                    claimed === here && threadsHere.has(sender) ? here : input.source.environmentId,
                ),
              },
            }),
          ),
        ],
      })
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "EventSinkThreadIdConflictError" ||
          cause._tag === "EventSinkProjectDeletedError"
            ? refused(cause.message)
            : unavailable(),
        ),
      );
  });

  /** Shows a notice on the thread; a later notice for the same thread replaces it. */
  const writeNotice = Effect.fn("ThreadHandoff.writeNotice")(function* (
    threadId: ThreadId,
    ordinal: number,
    notice: { readonly message: string; readonly level: "info" | "warning" },
  ) {
    const now = yield* DateTime.now;
    const sequence = yield* sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable));
    yield* sink
      .write({
        events: [
          {
            id: EventId.make(`thread-handoff:${threadId}:notice:${sequence}`),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`thread-handoff:notice:${threadId}`),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "Continued from another machine",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message: notice.message,
              level: notice.level,
            },
          },
        ],
      })
      .pipe(Effect.mapError(unavailable));
  });

  /**
   * Imports the workspace and checks it out on a new thread, or carries on from an earlier
   * attempt. The import record decides which: a changed payload may import again only while
   * nothing is bound and nothing is published; after that only the same payload goes on, and a
   * complete import with the same payload replays its outcome.
   */
  const receiveWithWorkspace = Effect.fn("ThreadHandoff.receiveWithWorkspace")(function* (input: {
    readonly conversation: AdmittedConversation;
    readonly threadId: ThreadId;
    /** What a new thread starts with, or null when this link already imported it. */
    readonly created: {
      readonly selection: Selection;
      readonly runtimeMode: RuntimeMode;
      readonly messages: HandoffMessages;
    } | null;
    readonly source: OrchestrationV2LinkedSender;
    readonly origin: OrchestrationV2LinkOrigin;
    readonly interactionMode: ProviderInteractionMode;
    readonly pairedEnvironment: EnvironmentId | undefined;
    readonly workspace: ThreadHandoffWorkspace;
    readonly externalSender?: EnvironmentId;
    readonly target: { readonly repositoryPath: string; readonly remote: string };
    /** The thread's carried records, or null when none were sent. */
    readonly records: IncomingRecords | null;
  }) {
    const { conversation, threadId, workspace, target, origin } = input;
    const sentNative = workspace.nativeSession;
    // The sender names itself; only this machine's own link to that name is trusted in a call.
    const linkBack =
      (workspace.otherEnvironments ?? []).length === 0
        ? null
        : yield* links.get(input.source.environmentId).pipe(
            Effect.map((link) => Option.getOrNull(link)?.environmentId ?? null),
            Effect.orElseSucceed(() => null),
          );
    const payload: HandoffImportRecords.HandoffPayload = {
      tip: workspace.tip,
      branch: workspace.branch,
      snapshot: workspace.snapshot,
      evidenceSha256: workspace.evidence?.archive.sha256 ?? null,
      scratchSha256: workspace.scratch?.archive.sha256 ?? null,
      nativeSessionSha256:
        sentNative === undefined
          ? null
          : Hex.encode(
              yield* digest
                .digest(Digest.sha256, nativeSessionIdentity(sentNative))
                .pipe(Effect.mapError(unavailable)),
            ),
      sessionId: origin.sessionId,
    };
    const record = yield* records.read(threadId).pipe(Effect.mapError(unavailable));
    const samePayload =
      record !== null &&
      record.payload.tip === payload.tip &&
      record.payload.branch === payload.branch &&
      record.payload.snapshot === payload.snapshot &&
      record.payload.evidenceSha256 === payload.evidenceSha256 &&
      record.payload.scratchSha256 === payload.scratchSha256 &&
      // The session is optional: a retry that could not send it again still asks for the rest.
      (record.payload.nativeSessionSha256 === payload.nativeSessionSha256 ||
        payload.nativeSessionSha256 === null) &&
      record.payload.sessionId === payload.sessionId;
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    const modeHere = input.created?.runtimeMode ?? shell?.runtimeMode;
    const launchKey = CommandId.make(`thread-handoff:${threadId}:workspace`);
    const launchHash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(launchKey))
      .pipe(Effect.mapError(unavailable));
    // The name Xwing gives the environment this launch creates ends with this marker.
    const launchMarker = `[weave ${Hex.encode(launchHash).slice(0, 8)}]`;
    const changedFiles = () =>
      refused(
        "The destination already has this conversation with earlier files bound or copied there. The files changed here since, so this thread stays here. Fork it to continue with the newer files.",
      );
    if (record === null && input.created === null) return yield* conversationOnlyImported();
    if (record !== null && (record.stage !== "imported" || shell?.worktreePath != null)) {
      if (!samePayload) return yield* changedFiles();
    }
    const noticeOrdinal = conversation.history.messageCount + 1;
    /**
     * What the receipt says of an import: its checkout, evidence, records and sibling
     * environments, and the session, where one an earlier attempt bound counts, sent or not.
     */
    let recordsReceipt: ThreadHandoffRecordsReceipt | null = null;
    /** Imports the carried records once the thread exists; their own record makes it once. */
    const withRecords = Effect.fn("ThreadHandoff.withRecords")(function* (checkout?: string) {
      if (input.records === null) return;
      const current =
        checkout === undefined
          ? null
          : yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      recordsReceipt = yield* importRecords(
        threadId,
        conversation.projectId,
        input.records,
        current?.worktreePath === checkout ? checkout : undefined,
        input.externalSender,
      );
    });
    const receiptOf = (next: HandoffImportRecords.HandoffImportRecord) => ({
      ...(next.receipt !== undefined && { workspace: next.receipt }),
      ...(next.evidence !== undefined && { evidence: next.evidence }),
      ...(next.scratch !== undefined && { scratch: next.scratch }),
      ...(recordsReceipt !== null && { records: recordsReceipt }),
      ...(next.siblings !== undefined && {
        siblings: next.siblings.map((entry) => entry.result),
      }),
      ...(sentNative === undefined && next.nativeSession === undefined
        ? {}
        : { nativeSession: next.nativeSession?.receipt ?? null }),
    });
    /**
     * Rebuilds the sibling environments sent, each in a new Xwing environment, once the thread's
     * own checkout is bound. Their outcome is recorded, so a retry never rebuilds them again.
     */
    const withSiblings = Effect.fn("ThreadHandoff.withSiblings")(function* (
      bound: HandoffImportRecords.HandoffImportRecord,
    ) {
      const sent = workspace.siblings ?? [];
      if (sent.length === 0) return bound;
      const saved = bound.siblings ?? [];
      if (
        sent.every((sibling) =>
          saved.some(
            (entry) => entry.key === siblingKey(sibling) && landedWholeFor(sibling, entry.result),
          ),
        )
      ) {
        return bound;
      }
      const landed = yield* Effect.forEach(sent, (sibling) => {
        const key = siblingKey(sibling);
        const earlier = saved.find((entry) => entry.key === key);
        // A rebuild cut short resumes in the environment it recorded.
        return earlier !== undefined && landedWholeFor(sibling, earlier.result)
          ? Effect.succeed(earlier)
          : pulls
              .land({
                source: input.source.environmentId,
                label: origin.label,
                sibling,
                bundleOf: (blob) =>
                  takeBlob(
                    blob,
                    "sibling environment's bundle",
                    WorkspaceTransfer.WORKSPACE_BUNDLE_MAX_BYTES,
                  ),
              })
              .pipe(Effect.map((result) => ({ key, result })));
      });
      const next = { ...bound, siblings: landed };
      yield* records.write(threadId, next).pipe(Effect.mapError(unavailable));
      return next;
    });
    /** Restores the sent provider session once the checkout is bound, once per import. */
    const withNativeSession = Effect.fn("ThreadHandoff.withNativeSession")(function* (
      bound: HandoffImportRecords.HandoffImportRecord,
    ) {
      const worktreePath = bound.receipt?.worktreePath;
      if (sentNative === undefined || bound.nativeSession !== undefined || worktreePath == null) {
        return bound;
      }
      const outcome = yield* importNativeSession({
        threadId,
        projectId: conversation.projectId,
        worktreePath,
        nativeSession: sentNative,
      });
      const next = { ...bound, nativeSession: outcome };
      yield* records.write(threadId, next).pipe(Effect.mapError(unavailable));
      return next;
    });
    const finish = Effect.fn("ThreadHandoff.finishImport")(function* (
      next: HandoffImportRecords.HandoffImportRecord,
    ) {
      // A clean retry replaces an earlier warning instead of leaving it up.
      const notice =
        next.notice ??
        (record?.notice != null && next.receipt?.worktreePath != null
          ? {
              message: `The files arrived and are checked out at ${next.receipt.worktreePath}.`,
              level: "info" as const,
            }
          : null);
      yield* records.write(threadId, { ...next, notice }).pipe(Effect.mapError(unavailable));
      if (notice !== null) yield* writeNotice(threadId, noticeOrdinal, notice);
      return receiptOf(next);
    });
    const environmentRootOf = (
      next: Pick<HandoffImportRecords.HandoffImportRecord, "environmentRootPath" | "receipt">,
    ) =>
      next.environmentRootPath ??
      xwingEnvRootFromPath(next.receipt?.worktreePath) ??
      (next.receipt?.worktreePath != null ? path.dirname(next.receipt.worktreePath) : null);

    const buildEnvIdRemap = (
      next: Pick<HandoffImportRecords.HandoffImportRecord, "receipt" | "siblings">,
    ) => {
      const remap = new Map<string, string>();
      if (
        workspace.sourceXwingEnvironmentId !== undefined &&
        next.receipt?.xwingEnvironmentId !== undefined
      ) {
        remap.set(workspace.sourceXwingEnvironmentId, next.receipt.xwingEnvironmentId);
      }
      for (const entry of next.siblings ?? []) {
        const destId = entry.result.environment?.xwingEnvironmentId;
        if (destId !== undefined) remap.set(entry.result.source.xwingEnvironmentId, destId);
      }
      return remap;
    };

    const noticeFor = (
      next: Pick<
        HandoffImportRecords.HandoffImportRecord,
        "plan" | "receipt" | "environmentRootPath" | "nativeSession" | "siblings"
      >,
      evidenceReceipt: ThreadHandoffEvidenceReceipt | undefined,
      evidenceProblem: string | null,
      envEvidencePath: string | null,
      scratchReceipt: ThreadHandoffScratchReceipt | undefined,
      scratchProblem: string | null,
    ) =>
      workspaceNotice({
        sourceLabel: origin.label,
        sourceEnvironmentId: linkBack,
        repositoryPath: target.repositoryPath,
        receipt: next.receipt!,
        environmentRootPath: environmentRootOf(next),
        plan: next.plan,
        evidence: evidenceReceipt,
        envEvidencePath,
        evidenceProblem,
        skippedEvidenceFolders: workspace.skippedEvidenceFolders ?? [],
        scratch: scratchReceipt,
        scratchProblem,
        skippedScratchFolders: workspace.skippedScratchFolders ?? [],
        records: recordsReceipt ?? undefined,
        siblings: (next.siblings ?? []).map((entry) => entry.result),
        otherEnvironments: workspace.otherEnvironments ?? [],
        nativeRestored: next.nativeSession?.receipt?.driver ?? null,
        nativeProblem: next.nativeSession?.problem ?? null,
        runtimeMode:
          conversation.runtimeMode === undefined || modeHere === undefined
            ? null
            : { here: modeHere, source: conversation.runtimeMode },
      });

    /** Publishes evidence and `.scratch/` into a bound import, and completes it when both land. */
    const publishBoundFiles = Effect.fn("ThreadHandoff.publishBoundFiles")(function* (
      bound: HandoffImportRecords.HandoffImportRecord,
      stagedEvidenceArg: EvidenceTransfer.StagedEvidence | undefined,
      stagedScratchArg: EvidenceTransfer.StagedEvidence | undefined,
    ) {
      const destEnvRoot = environmentRootOf(bound);
      const destEnvId = bound.receipt?.xwingEnvironmentId;
      const envIdRemap = buildEnvIdRemap(bound);
      const publishedEvidence =
        bound.evidence !== undefined
          ? { receipt: bound.evidence, problem: null, envEvidenceRemapped: false }
          : yield* publishEvidence(workspace, stagedEvidenceArg, envIdRemap, destEnvId);
      const publishedScratch =
        bound.scratch !== undefined
          ? { receipt: bound.scratch, problem: null }
          : yield* publishScratch(workspace, stagedScratchArg, destEnvRoot);
      const envEvidencePath = publishedEvidence.envEvidenceRemapped
        ? destEnvRoot !== null
          ? path.join(destEnvRoot, ".evidence")
          : destEnvId !== undefined
            ? path.join(home, ".xwing", "evidence", "envs", destEnvId)
            : null
        : null;
      const notice = noticeFor(
        bound,
        publishedEvidence.receipt,
        publishedEvidence.problem,
        envEvidencePath,
        publishedScratch.receipt,
        publishedScratch.problem,
      );
      const next: HandoffImportRecords.HandoffImportRecord = {
        ...bound,
        stage:
          publishedEvidence.problem === null && publishedScratch.problem === null
            ? "complete"
            : "bound",
        ...(publishedEvidence.receipt !== undefined && { evidence: publishedEvidence.receipt }),
        ...(publishedScratch.receipt !== undefined && { scratch: publishedScratch.receipt }),
        notice,
      };
      return yield* finish(next);
    });

    /** Publishes the evidence and scratch of a bound import, and records it complete when they land. */
    const publishBound = Effect.fn("ThreadHandoff.publishBound")(function* (
      boundCheckout: HandoffImportRecords.HandoffImportRecord,
    ) {
      yield* withRecords(boundCheckout.receipt?.worktreePath ?? undefined);
      const bound = yield* withSiblings(yield* withNativeSession(boundCheckout));
      const staged = bound.evidence !== undefined ? undefined : yield* stageEvidence(workspace);
      const stagedScratch =
        bound.scratch !== undefined ? undefined : yield* stageScratch(workspace);
      return yield* publishBoundFiles(bound, staged, stagedScratch);
    });

    if (record !== null && samePayload && record.stage === "complete") {
      // A lost answer: replay what the first attempt applied.
      yield* withRecords(record.receipt?.worktreePath ?? undefined);
      const finished = yield* withSiblings(record);
      if (finished !== record) {
        return yield* finish({
          ...finished,
          notice: noticeFor(finished, finished.evidence, null, null, finished.scratch, null),
        });
      }
      if (record.notice !== null) yield* writeNotice(threadId, noticeOrdinal, record.notice);
      return receiptOf(record);
    }
    if (record !== null && samePayload && record.stage === "bound") {
      // The checkout is bound; only its evidence and/or scratch are left to publish.
      return yield* publishBound(record);
    }
    if (shell?.worktreePath != null) {
      // An attempt bound a checkout and stopped before recording it. Only the binding this
      // import's own launch made is taken over: its Xwing environment carries the launch's
      // marker, and its checkout is the one bound. Any other checkout never had these files.
      if (record === null || !samePayload) return yield* changedFiles();
      const environment = shell.developmentEnvironment;
      if (
        shell.branch !== record.plan.branch ||
        environment == null ||
        environment.releasedAt !== undefined ||
        !environment.name.endsWith(record.plan.environmentMarker) ||
        environment.checkoutPath !== shell.worktreePath
      ) {
        return yield* refused(
          "The destination thread is bound to a checkout this handoff did not make, so its files were not restored there. This thread stays here.",
        );
      }
      // The environment's name is set before the edits are restored, so the checkout's own
      // content decides: clean at the planned commit takes the edits now, and the edits already
      // there count; anything else is not what was sent.
      const notTheseFiles = () =>
        refused(
          "The destination checkout does not hold this thread's files, and it has other changes, so this thread stays here.",
        );
      const content = yield* transfer
        .inspectCheckout({
          worktreePath: shell.worktreePath,
          commit: record.plan.commit,
          snapshot: record.plan.restoreSnapshot,
        })
        .pipe(Effect.mapError(notTheseFiles));
      if (content === "other" || (content === "snapshot" && record.plan.restoreSnapshot === null)) {
        return yield* notTheseFiles();
      }
      if (content === "clean" && record.plan.restoreSnapshot !== null) {
        yield* transfer
          .restoreSnapshot({
            worktreePath: shell.worktreePath,
            snapshot: record.plan.restoreSnapshot,
          })
          .pipe(Effect.mapError(notTheseFiles));
      }
      const receipt: ThreadHandoffWorkspaceReceipt = {
        branch: shell.branch,
        worktreePath: shell.worktreePath,
        ...(shell.developmentEnvironment && {
          xwingEnvironmentId: shell.developmentEnvironment.xwingEnvironmentId,
        }),
        ...(record.plan.renamedFrom !== null && { renamedFrom: record.plan.renamedFrom }),
      };
      const recoveredRoot =
        xwingEnvRootFromPath(shell.worktreePath) ?? path.dirname(shell.worktreePath);
      const bound = {
        ...record,
        stage: "bound" as const,
        receipt,
        environmentRootPath: recoveredRoot,
      };
      yield* records.write(threadId, bound).pipe(Effect.mapError(unavailable));
      return yield* publishBound(bound);
    }

    // Nothing is bound or published, so this payload imports, replacing any earlier one.
    const bundle = yield* takeBlob(
      workspace.bundle,
      "workspace bundle",
      WorkspaceTransfer.WORKSPACE_BUNDLE_MAX_BYTES,
    );
    const plan = yield* transfer
      .import({
        repositoryPath: target.repositoryPath,
        remote: target.remote,
        threadId,
        bundlePath: bundle,
        workspace: { tip: payload.tip, branch: payload.branch, snapshot: payload.snapshot },
        peerLabel: origin.label,
        unnamedBranch: `${WORKTREE_BRANCH_PREFIX}/${sanitizeBranchFragment(conversation.title).slice(0, 40)}-${Hex.encode(launchHash).slice(0, 8)}`,
      })
      .pipe(
        Effect.mapError((error) =>
          refused(
            error._tag === "WorkspaceImportError"
              ? error.message
              : "The workspace could not be imported on the destination.",
          ),
        ),
      );
    // A bad evidence or scratch archive refuses the handoff before anything is created.
    const staged = yield* stageEvidence(workspace);
    const stagedScratch = yield* stageScratch(workspace);
    const imported: HandoffImportRecords.HandoffImportRecord = {
      version: 1,
      payload,
      plan: {
        branch: plan.checkout.branch,
        commit: plan.commit,
        restoreSnapshot: plan.restoreSnapshot,
        renamedFrom: plan.renamedFrom,
        environmentMarker: launchMarker,
      },
      stage: "imported",
      notice: record?.notice ?? null,
    };
    // The record owns everything written from here on, so a retry finds it.
    yield* records.write(threadId, imported).pipe(Effect.mapError(unavailable));
    if (input.created !== null) {
      yield* createThread({ ...input, ...input.created, branch: plan.checkout.branch });
    }
    const launched = yield* worktrees
      .launchIntoXwingEnvironment({
        threadId,
        projectId: conversation.projectId,
        title: conversation.title,
        launchKey,
        branch: plan.checkout.branch,
        baseCommit: plan.commit,
        expectedXwingEnvironmentId: null,
        ...(plan.restoreSnapshot !== null && { restoreSnapshot: plan.restoreSnapshot }),
        binding: {},
      })
      .pipe(Effect.result);
    const renamed = plan.renamedFrom === null ? {} : { renamedFrom: plan.renamedFrom };
    if (launched._tag === "Failure") {
      if (
        !input.records?.records.documents?.some(
          ({ metadata }) => metadata?.source.kind === "project",
        )
      )
        yield* withRecords();
      // Nothing bound, so no evidence is published and a later payload may still import.
      const failed = {
        ...imported,
        receipt: {
          branch: plan.checkout.branch,
          worktreePath: null,
          ...renamed,
          problem: launched.failure.message,
        },
      };
      return yield* finish({
        ...failed,
        notice: noticeFor(failed, undefined, null, null, undefined, null),
      });
    }
    const launchedRoot =
      launched.success.environmentRootPath ??
      xwingEnvRootFromPath(launched.success.worktreePath) ??
      path.dirname(launched.success.worktreePath);
    const checkout: HandoffImportRecords.HandoffImportRecord = {
      ...imported,
      stage: "bound",
      receipt: {
        branch: launched.success.branch,
        worktreePath: launched.success.worktreePath,
        xwingEnvironmentId: launched.success.xwingEnvironmentId,
        ...renamed,
      },
      environmentRootPath: launchedRoot,
    };
    yield* records.write(threadId, checkout).pipe(Effect.mapError(unavailable));
    yield* withRecords(launched.success.worktreePath);
    const bound = yield* withSiblings(yield* withNativeSession(checkout));
    return yield* publishBoundFiles(bound, staged, stagedScratch);
  });

  const receive = Effect.fn("ThreadHandoff.receive")(function* (
    input: IncomingConversation,
    source: OrchestrationV2LinkedSender,
    origin: OrchestrationV2LinkOrigin,
    interactionMode: ProviderInteractionMode,
    workspace?: ThreadHandoffWorkspace,
    linkRuntimeMode: RuntimeMode = "approval-required",
    pairedEnvironment?: EnvironmentId,
  ) {
    const conversation = yield* admissionOf(input);
    const threadId = yield* incomingThreadId(conversation, source);
    return yield* locks.withLock(
      threadId,
      Effect.scoped(
        Effect.gen(function* () {
          const admitted = yield* admit(conversation, threadId, origin, linkRuntimeMode);
          const target =
            workspace === undefined ? null : yield* workspaceTarget(input.projectId, origin);
          if (target !== null && "refused" in target) return yield* refused(target.refused);
          // Read before anything is written, so messages or records that did not arrive whole
          // import nothing.
          const created = admitted.imported
            ? null
            : {
                selection: admitted.selection,
                runtimeMode: admitted.runtimeMode,
                messages: yield* incomingMessages(input),
              };
          const externalSender =
            workspace !== undefined &&
            target !== null &&
            origin.access === "full-access" &&
            pairedEnvironment === source.environmentId
              ? pairedEnvironment
              : undefined;
          const carried = yield* incomingRecords(
            input,
            origin,
            source.environmentId,
            threadId,
            pairedEnvironment,
            externalSender,
          );
          const latest = sink.latestSequence({ threadId }).pipe(Effect.mapError(unavailable));
          const common = {
            conversation,
            threadId,
            source,
            origin,
            interactionMode,
            pairedEnvironment,
          };
          if (workspace === undefined || target === null) {
            if (created !== null) yield* createThread({ ...common, ...created, branch: null });
            const imported =
              carried === null
                ? null
                : yield* importRecords(threadId, conversation.projectId, carried);
            if (carried !== null && imported === null) {
              yield* Effect.logWarning("thread-handoff.records-not-acknowledged", { threadId });
            }
            const missingDocuments = missingDocumentsLine(imported ?? undefined);
            if (missingDocuments !== null) {
              yield* writeNotice(threadId, conversation.history.messageCount + 1, {
                message: missingDocuments,
                level: "warning",
              });
            }
            return {
              targetThreadId: threadId,
              sequence: yield* latest,
              ...(imported !== null && { records: imported }),
            };
          }
          const applied = yield* receiveWithWorkspace({
            ...common,
            created,
            workspace,
            ...(externalSender !== undefined && { externalSender }),
            target,
            records: carried,
          });
          return { targetThreadId: threadId, sequence: yield* latest, ...applied };
        }),
      ),
    );
  });

  return ThreadHandoff.of({ move, receive, check });
});

export const layer = Layer.effect(ThreadHandoff, make);
