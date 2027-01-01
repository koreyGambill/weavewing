// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import {
  type GroupId,
  type ThreadQuestionTargetUpdate,
  ThreadWorkspace as WireWorkspace,
  ThreadWorkspaceError,
  ThreadId,
  CommandId,
  MessageId,
  ComposerContextId,
  parseArtifactQuestions,
  artifactAnswerFits,
  artifactQuestionIsConsistent,
  THREAD_QUESTION_COMMENTS_ARTIFACT_ID,
  THREAD_QUESTIONS_ARTIFACT_ID,
  threadQuestionAnswerable,
  threadQuestionTitle,
  DESIGN_ASK_MAX_OPTIONS,
  DESIGN_ASK_MAX_TILE_OPTIONS,
  DESIGN_GRID_MAX_DRAWING_LENGTH,
  DESIGN_GRID_MAX_DRAWINGS_LENGTH,
  DESIGN_GRID_MAX_TEMPLATE_LENGTH,
  DESIGN_GRID_TEMPLATE_SLOT,
  designGridSvg,
  questionWaitingItems,
  taskWaitingItems,
  isDelegatedAppThread,
  TrackedAnswerText,
  TrackedAnswerMore,
  TrackedAsk,
  type RunId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadStreamItem,
  type TrackedAnswer,
  type TrackedAnswerWaitingRow,
  type TrackedAnswersPage,
  type TrackedAnswersReadInput,
  type ThreadUserTurnAges,
  type ThreadUserTurnAgesInput,
  type ThreadTrackMessageInput,
  type ThreadUpdateAskInput,
  type ArtifactAnswerContextRecord,
  type WaitingItemSummary,
  type ThreadQuestion,
  type ThreadQuestionAskInput,
  type ThreadDesignAskInput,
  type ThreadQuestionDraftInput,
  type ThreadQuestionListInput,
  type ThreadQuestionUpdateInput,
  THREAD_QUESTION_LIST_LIMIT,
  type ThreadArtifactAnswerInput,
  type ThreadArtifactSubmitInput,
  listItemNeedsHandoff,
  type ListItem,
  LIST_FILED_TASKS_LIMIT,
  LIST_MAX_DEPTH,
  type ThreadWorkspaceGetInput,
  type ThreadListUpdateInput,
  type ThreadBriefUpdateInput,
  type ThreadBrief,
  type ThreadListRewriteInput,
  type ThreadListReadInput,
  type ThreadListEntry,
  type ThreadArtifactWriteInput,
  type ThreadArtifactReadInput,
  type ThreadArtifactVersion,
  type ThreadFlag,
  THREAD_FLAG_COPY_MAX_LENGTH,
  type ThreadFlagSourceInput,
  type ThreadFlagSourceResult,
  type ThreadUpdateFlagInput,
  ThreadFlagReason,
  threadFlagWaitingRows,
  type ThreadFlagWaitingRow,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type TicketData,
} from "@weave/contracts";
import { flagIdFromToolItem, sentMessageFromToolItem } from "@weave/shared/toolOutput";
import { writeFileStringAtomically } from "@weave/shared/atomicWrite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { makeReads } from "../profiles/declaredReads.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  ProjectionStoreV2,
  type ProjectionRunOutline,
} from "../orchestration-v2/ProjectionStore.ts";
import * as QuestionTargets from "../orchestration-v2/groups/QuestionTargets.ts";
import {
  changeUserTask,
  removedOpenTasks,
  resolveListItemId,
  TASK_FILED_AS_QUESTION,
  TASK_LEAVES_ONLY_CLOSED,
  type ListActor,
} from "./userTasks.ts";
import * as TicketTracker from "../ticketTracker/TicketTracker.ts";
import { LegacyWorkspace, migrateWorkspace, cleanMigratedDetails } from "./workspaceMigration.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  formatComposerContextHref,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
  trackedAskContextForMessage,
} from "@weave/shared/composerContextReferences";
import { migrateAnnotations } from "./ThreadMarks.ts";
import { attachmentBelongsToThread } from "@weave/shared/attachmentIds";
import { parseAttachmentFileExtension } from "../attachmentStore.ts";
import {
  citedDiscussNotes,
  questionDeliveries,
  questionDiscussions,
  questionSentNotes,
  type DiscussNote,
  runsOfMessages,
  runsWithProviderTurn,
  type QuestionDiscussion,
} from "./questionDelivery.ts";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import {
  dueSnoozedQuestionIds,
  hasTurnSnooze,
  nextTimedWakeMs,
  snoozeOf,
  withoutSnooze,
  wokenQuestion,
} from "./questionSnooze.ts";
import {
  addTrackedAsk,
  appendTrackedAnswer,
  invalidAsk,
  missingAsk,
  rollBackTrackedAsk,
  updateTrackedAsk,
} from "./trackedAsks.ts";
import {
  addFlag,
  missingFlag,
  missingFlagSource,
  quoteAnchor,
  repeatedFlag,
  rollBackFlags,
  StoredThreadFlag,
  updateFlag,
  withoutCopy,
} from "./threadFlags.ts";

// The workspace as its file holds it. Only stored flags carry a passage's copy; the wire schema
// has no such field, so encoding any response leaves the copies out.
const Workspace = Schema.Struct({
  ...WireWorkspace.fields,
  flags: Schema.optional(Schema.Array(StoredThreadFlag)),
});
type Workspace = typeof Workspace.Type;

interface WaitingWork {
  readonly questions: ReadonlyArray<ThreadQuestion>;
  readonly tasks: ReadonlyArray<ListItem>;
  readonly asks?: ReadonlyArray<TrackedAsk>;
}

const waitingWorkFrom = (workspace: Workspace) => ({
  questions: workspace.questions,
  tasks: workspace.items.filter(isUserTask),
  asks: workspace.asks ?? [],
});

/** The name of a thread's file in the `thread-workspaces` folder. */
export const threadWorkspaceFile = (id: string) =>
  `${NodeCrypto.createHash("sha256").update(id).digest("hex")}.json`;

export class ThreadWorkspace extends Context.Service<
  ThreadWorkspace,
  {
    readonly get: (
      input: ThreadWorkspaceGetInput,
    ) => Effect.Effect<WireWorkspace, ThreadWorkspaceError>;
    readonly updateBrief: (
      input: ThreadBriefUpdateInput,
      caller: ListCaller,
    ) => Effect.Effect<ThreadBrief, ThreadWorkspaceError>;
    readonly readBrief: (
      threadId: ThreadId,
    ) => Effect.Effect<NonNullable<Workspace["brief"]> | null, ThreadWorkspaceError>;
    /**
     * Gives a thread whose workspace was never written the questions, checklist and artifacts
     * another machine carried for it, keeping their ids, so Q-numbers and task refs continue.
     * `same` means the workspace already holds exactly these records, as an earlier delivery left
     * them; `different` means it holds anything else, which is left as it is.
     */
    readonly adopt: <E = never>(input: {
      readonly threadId: ThreadId;
      readonly records: CarriedRecords;
      readonly beforeWrite?: Effect.Effect<void, E>;
    }) => Effect.Effect<"adopted" | "same" | "different", ThreadWorkspaceError | E>;
    readonly trackMessage: (
      input: ThreadTrackMessageInput,
    ) => Effect.Effect<TrackedAsk, ThreadWorkspaceError>;
    readonly updateAsk: (
      input: ThreadUpdateAskInput,
    ) => Effect.Effect<TrackedAsk, ThreadWorkspaceError>;
    readonly asksRead: (
      input: TrackedAnswersReadInput,
    ) => Effect.Effect<TrackedAnswersPage, ThreadWorkspaceError>;
    /**
     * How many prompts the user typed in each thread after each of its times, such as when a
     * question was asked. A thread that is gone, or a time that does not parse, reads as null.
     */
    readonly userTurnAges: (
      input: ThreadUserTurnAgesInput,
    ) => Effect.Effect<ThreadUserTurnAges, ThreadWorkspaceError>;
    readonly answerAsk: (input: {
      readonly threadId: ThreadId;
      readonly id: string;
      readonly text: string;
      readonly more?: string;
      readonly runId?: RunId | null;
    }) => Effect.Effect<TrackedAnswer, ThreadWorkspaceError>;
    /**
     * Flags a passage for the user from an agent's turn in its own thread: one it writes now, or
     * an assistant message already in the thread, whole or one exact passage of it. A repeat
     * returns the flag already made, with `created` false.
     */
    readonly flag: (
      input: FlagWrite,
    ) => Effect.Effect<
      { readonly flag: ThreadFlag; readonly created: boolean },
      ThreadWorkspaceError
    >;
    /** The user's Got it, its undo, dismissal and restore. Nothing reaches the agent. */
    readonly updateFlag: (
      input: ThreadUpdateFlagInput,
    ) => Effect.Effect<ThreadFlag, ThreadWorkspaceError>;
    /** Where a flag's passage is now; `not_found` once it is gone or changed past matching. */
    readonly flagSource: (
      input: ThreadFlagSourceInput,
    ) => Effect.Effect<ThreadFlagSourceResult, ThreadWorkspaceError>;
    readonly previewTrackedMessages: (
      threadId: ThreadId,
      messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
    ) => Effect.Effect<
      {
        readonly workspaceRevision: number;
        readonly asks: ReadonlyArray<TrackedAsk>;
        readonly waitingWork: WaitingWork;
        readonly brief: NonNullable<Workspace["brief"]> | null;
      },
      ThreadWorkspaceError
    >;
    readonly recordTrackedMessages: (
      threadId: ThreadId,
      messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
      delivered: boolean,
      editing?: boolean,
    ) => Effect.Effect<ReadonlyArray<TrackedAsk>, ThreadWorkspaceError>;
    readonly requeueTrackedMessage: (
      threadId: ThreadId,
      messageId: MessageId,
    ) => Effect.Effect<void, ThreadWorkspaceError>;
    readonly listRead: (
      input: ThreadListReadInput,
    ) => Effect.Effect<ReadonlyArray<ThreadListEntry>, ThreadWorkspaceError>;
    /**
     * The agent closes a user task only from the user's message in its own thread's turn, which
     * the service reads itself; see `userTasks.ts`. Returns what the write changed and filed.
     */
    readonly update: (
      input: ThreadListUpdateInput,
      caller: ListCaller,
    ) => Effect.Effect<ListWrite, ThreadWorkspaceError>;
    readonly rewrite: (
      input: ThreadListRewriteInput,
      caller: ListCaller,
    ) => Effect.Effect<ListWrite, ThreadWorkspaceError>;
    readonly artifactWrite: (
      input: ThreadArtifactWriteInput,
    ) => Effect.Effect<Workspace, ThreadWorkspaceError>;
    readonly artifactAnswer: (
      input: ThreadArtifactAnswerInput,
    ) => Effect.Effect<Workspace, ThreadWorkspaceError>;
    readonly artifactSubmit: (
      input: ThreadArtifactSubmitInput,
    ) => Effect.Effect<Workspace, ThreadWorkspaceError>;
    readonly artifactRead: (
      input: ThreadArtifactReadInput,
      options?: { readonly readOnly: true },
    ) => Effect.Effect<ThreadArtifactVersion, ThreadWorkspaceError>;
    /** Adds questions without blocking the asking turn; ids continue Q1, Q2, ... per thread. */
    readonly questionAsk: (
      input: ThreadQuestionAskInput,
    ) => Effect.Effect<Workspace, ThreadWorkspaceError>;
    /**
     * Adds one visual question per choice in one write. Each mock must already be an attachment
     * of this thread. Question ids continue Q1, Q2, ...
     */
    readonly designAsk: (input: DesignAskWrite) => Effect.Effect<
      {
        readonly workspace: Workspace;
        readonly questionIds: ReadonlyArray<string>;
      },
      ThreadWorkspaceError
    >;
    /** Only the agent records an answer here; the user's answers ride their own messages. */
    readonly questionUpdate: (
      input: ThreadQuestionUpdateInput & { readonly correctionText?: string },
      by: "user" | "agent",
    ) => Effect.Effect<
      Workspace & {
        readonly correction?: {
          readonly id: string;
          readonly replaced: string;
          readonly sourceHasAttachments?: true;
        };
      },
      ThreadWorkspaceError
    >;
    readonly questionDraft: (
      input: ThreadQuestionDraftInput,
    ) => Effect.Effect<Workspace, ThreadWorkspaceError>;
    /**
     * Reopens the thread's snoozed questions whose time has come or whose turns have completed,
     * so they wait on the user again. Returns the ids it reopened.
     */
    readonly wakeSnoozedQuestions: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<string>, ThreadWorkspaceError>;
    /**
     * When each stored thread's earliest timed snooze is due, in epoch ms, for threads that hold
     * one. Unreadable workspaces are skipped.
     */
    readonly timedSnoozeWakes: Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly atMs: number }>,
      ThreadWorkspaceError
    >;
    /** When one thread's earliest timed snooze is due, in epoch ms, or null for none. */
    readonly timedSnoozeWake: (
      threadId: ThreadId,
    ) => Effect.Effect<number | null, ThreadWorkspaceError>;
    /**
     * The thread's open and deferred questions, or every question with `all`, newest last and
     * at most `THREAD_QUESTION_LIST_LIMIT` of them; `more` counts the older ones left out.
     */
    readonly questionList: (
      input: ThreadQuestionListInput,
    ) => Effect.Effect<
      { readonly questions: ReadonlyArray<ThreadQuestion>; readonly more: number },
      ThreadWorkspaceError
    >;
    /**
     * The saved brief and every question, as `questionList` with `all` lists them, from one read
     * that writes nothing: no format migration, repair or answer delivery is saved.
     */
    readonly readSaved: (threadId: ThreadId) => Effect.Effect<
      {
        readonly brief: ThreadBrief | null;
        readonly questions: ReadonlyArray<ThreadQuestion>;
        readonly more: number;
      },
      ThreadWorkspaceError
    >;
    /** One of the thread's questions as it stands, answers delivered so far included. */
    readonly questionGet: (input: {
      readonly threadId: ThreadId;
      readonly id: string;
    }) => Effect.Effect<ThreadQuestion | undefined, ThreadWorkspaceError>;
    /**
     * Marks the waiting questions and open user tasks a user's message took into chat through
     * their cards' Discuss, so they show as discussing until the user changes them again.
     */
    /**
     * Marks the questions and tasks an accepted user message discusses, and takes each note its
     * Discuss references carried off the question's draft while the draft still holds that note,
     * keeping the choice. A draft the user changed since the send keeps what it holds.
     */
    readonly markDiscussed: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly questionIds: ReadonlyArray<string>;
      readonly taskIds: ReadonlyArray<string>;
      readonly notes?: ReadonlyArray<DiscussNote>;
    }) => Effect.Effect<void, ThreadWorkspaceError>;
    /** The notes the Discuss references of a queued run's message carry, as its text cites them. */
    readonly queuedRunDiscussNotes: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<ReadonlyArray<DiscussNote>, ThreadWorkspaceError>;
    /**
     * Puts notes back on questions whose drafts are empty, as when a queued edit drops the Discuss
     * reference that carried them. A draft the user wrote since keeps what it holds.
     */
    readonly restoreDiscussNotes: (
      threadId: ThreadId,
      notes: ReadonlyArray<DiscussNote>,
    ) => Effect.Effect<void, ThreadWorkspaceError>;
    /**
     * The thread's questions and user tasks as waiting items: every waiting one, plus questions
     * the user withdrew. Repairs answer delivery first and numbers tasks that have no ref yet.
     */
    readonly waitingItems: (threadId: ThreadId) => Effect.Effect<
      {
        readonly items: ReadonlyArray<WaitingItemSummary>;
        readonly answers?: ReadonlyArray<TrackedAnswerWaitingRow>;
        readonly answersRevision?: number;
        readonly flags?: ReadonlyArray<ThreadFlagWaitingRow>;
      },
      ThreadWorkspaceError
    >;
    readonly withTrackedAnswers: <E, R>(
      threadId: ThreadId,
      stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
    ) => Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>;
    /** The thread's questions and user tasks, for the lines ahead of an agent's turn. */
    readonly waitingWork: (threadId: ThreadId) => Effect.Effect<WaitingWork, ThreadWorkspaceError>;
    /** Threads whose workspace file holds questions or tasks for the user, archived included. */
    readonly waitingThreads: Effect.Effect<ReadonlyArray<ThreadId>, ThreadWorkspaceError>;
    /** Each thread whose workspace file was written, as it is written. */
    readonly changes: Stream.Stream<ThreadId>;
    /**
     * Follows user messages and runs, so a question whose answer a message carries leaves the
     * count when the message is accepted, returns if the message is cancelled or edited, and
     * closes once its turn starts. Runs until interrupted.
     */
    readonly followQuestionDeliveries: Effect.Effect<void>;
    readonly artifactList: (
      input: ThreadWorkspaceGetInput,
      options?: { readonly readOnly: true },
    ) => Effect.Effect<
      ReadonlyArray<{
        id: string;
        title: string;
        format: "markdown" | "html";
        version: number;
        createdAt: string;
        unansweredQuestions: number;
      }>,
      ThreadWorkspaceError
    >;
  }
>()("weave/threadWorkspace/ThreadWorkspace") {}

/** A flag an agent asks for: a passage it writes now, or a message already in its thread. */
export interface FlagWrite {
  readonly threadId: ThreadId;
  readonly reason: string;
  readonly targetGroupId?: GroupId | undefined;
  readonly source:
    | { readonly kind: "passage"; readonly text: string }
    | {
        readonly kind: "message";
        /** Absent, the one finished assistant message in the thread that contains `quote`. */
        readonly messageId?: MessageId | undefined;
        readonly quote?: string | undefined;
      };
}

const isThreadFlagReason = Schema.is(ThreadFlagReason);

const withoutCopies = <W extends Pick<Workspace, "flags">>(workspace: W): W =>
  workspace.flags === undefined
    ? workspace
    : { ...workspace, flags: workspace.flags.map(withoutCopy) };

/** Visual questions to store, their mocks already published as attachments of the thread. */
export type DesignAskWrite = Omit<ThreadDesignAskInput, "css" | "choices"> & {
  readonly choices: ReadonlyArray<
    Omit<ThreadDesignAskInput["choices"][number], "options"> & {
      readonly options: ReadonlyArray<
        Omit<ThreadDesignAskInput["choices"][number]["options"][number], "mock"> & {
          readonly mockAttachmentId?: string;
          readonly drawing?: string;
        }
      >;
    }
  >;
};

/** Why a design choice's options cannot be stored, or null when they can. */
export function designChoiceProblem(choice: {
  readonly prompt: string;
  readonly multiSelect?: boolean | undefined;
  readonly grid?: boolean | undefined;
  readonly template?: string | undefined;
  readonly options: ReadonlyArray<{
    readonly id: string;
    readonly recommended?: boolean | undefined;
    readonly cost?: string | undefined;
    readonly why?: string | undefined;
    readonly marks?: ReadonlyArray<string> | undefined;
    readonly mock?: string | undefined;
    readonly drawing?: string | undefined;
  }>;
}): string | null {
  const title = threadQuestionTitle(choice.prompt);
  if (
    !artifactQuestionIsConsistent({
      options: choice.options,
      recommendedOptionIds: choice.options.flatMap((option) =>
        option.recommended === true ? [option.id] : [],
      ),
      multiSelect: choice.multiSelect ?? false,
    })
  )
    return `Option ids of "${title}" must be unique, with at most one recommended unless multiSelect.`;
  if (choice.grid !== true) {
    if (choice.template !== undefined)
      return `"${title}" has a template, which only a grid question uses.`;
    return choice.options.length > DESIGN_ASK_MAX_TILE_OPTIONS
      ? `"${title}" has ${choice.options.length} options; a question that is not a grid takes at most ${DESIGN_ASK_MAX_TILE_OPTIONS}. Set grid for one pick among many small items, or ask separate decisions as separate questions.`
      : null;
  }
  if (choice.options.length > DESIGN_ASK_MAX_OPTIONS)
    return `"${title}" has ${choice.options.length} options; a grid question takes at most ${DESIGN_ASK_MAX_OPTIONS}.`;
  if (choice.template !== undefined && choice.template.length > DESIGN_GRID_MAX_TEMPLATE_LENGTH)
    return `The template of "${title}" is over ${DESIGN_GRID_MAX_TEMPLATE_LENGTH} characters.`;
  if (choice.template !== undefined && !choice.template.includes(DESIGN_GRID_TEMPLATE_SLOT))
    return `The template of "${title}" must contain ${DESIGN_GRID_TEMPLATE_SLOT}.`;
  let total = 0;
  for (const option of choice.options) {
    if (option.cost !== undefined || option.why !== undefined || option.marks !== undefined)
      return `Grid option "${option.id}" of "${title}" has cost, why or marks; a grid tile shows only its picture and title.`;
    const drawing = option.drawing ?? option.mock;
    if (drawing === undefined) return `Grid option "${option.id}" of "${title}" needs a mock.`;
    if (drawing.length > DESIGN_GRID_MAX_DRAWING_LENGTH)
      return `The mock of grid option "${option.id}" of "${title}" is over ${DESIGN_GRID_MAX_DRAWING_LENGTH} characters.`;
    if (!/^\s*<svg[\s>]/i.test(designGridSvg(choice.template, drawing)))
      return `The mock of grid option "${option.id}" of "${title}" must be an <svg>, alone or through the template.`;
    total += drawing.length;
  }
  return total > DESIGN_GRID_MAX_DRAWINGS_LENGTH
    ? `The mocks of "${title}" total over ${DESIGN_GRID_MAX_DRAWINGS_LENGTH} characters; use a template so each mock holds only what differs.`
    : null;
}

/** Who writes the list: the user, or an agent calling from the thread whose turn it is. */
export type ListCaller =
  | { readonly by: "user" }
  | { readonly by: "agent"; readonly threadId: ThreadId | undefined };

/** The task rules' actor, with the agent's own thread for reading its turn's messages. */
type WriteActor =
  | Extract<ListActor, { readonly by: "user" }>
  | (Extract<ListActor, { readonly by: "agent" }> & { readonly threadId: ThreadId | undefined });

const withoutRelaySource = ({ settledFromMessageId: _, ...task }: ListItem): ListItem => task;

/** A list write's result: the saved list, the items it wrote and the user tasks it filed. */
export interface ListWrite {
  readonly workspace: Workspace;
  readonly changedIds: ReadonlyArray<string>;
  /** Refs of the items this write made the user's tasks, by creating them or handing them over. */
  readonly filedTasks: ReadonlyArray<string>;
}

export const emptyWorkspace = (threadId: ThreadId): Workspace => ({
  threadId,
  revision: 0,
  items: [],
  artifacts: [],
  questions: [],
  summaryNotes: "",
  childPreamble: "",
  updatedAt: null,
});
const invalid = (message: string) => new ThreadWorkspaceError({ code: "invalid", message });

/** Why a list's items cannot be stored beside these artifacts, or null when they can. */
function listStructureProblem(workspace: Pick<Workspace, "items" | "artifacts">): string | null {
  const { items, artifacts } = workspace;
  if (new Set(items.map((item) => item.id)).size !== items.length)
    return "Item IDs must be unique.";
  for (const item of items) {
    if (!item.text.trim() || /[\r\n]/.test(item.text))
      return "Item text must be one nonempty line.";
    const ancestors = new Set([item.id]);
    let parentId = item.parentId;
    while (parentId !== null) {
      if (ancestors.has(parentId)) return "List items cannot form a cycle.";
      ancestors.add(parentId);
      if (ancestors.size > LIST_MAX_DEPTH)
        return "List items support only root, child, and grandchild levels.";
      const parent = items.find((entry) => entry.id === parentId);
      if (!parent) return "Parent item does not exist.";
      parentId = parent.parentId;
    }
    if (
      item.links.some(
        (link) =>
          link.type === "artifact" && !artifacts.some((artifact) => artifact.id === link.target),
      )
    )
      return "Artifact link does not exist in this thread.";
  }
  return null;
}

/** The records another machine carried for a thread, as `adopt` takes them. */
export type CarriedRecords = Pick<
  Workspace,
  "questions" | "items" | "artifacts" | "brief" | "summaryNotes" | "childPreamble" | "lastTaskRef"
>;

/**
 * Why carried records cannot be stored as this machine would have written them, or null when
 * they can: questions numbered Q1, Q2, ... in order, so the next ask's id follows every one, with
 * choices that fit; a well-formed list whose task refs the next task's ref follows; and artifacts
 * whose versions count up from 1.
 */
export function carriedRecordsProblem(records: CarriedRecords): string | null {
  for (const [index, question] of records.questions.entries()) {
    if (question.id !== `Q${index + 1}`)
      return `Question ${index + 1} is not numbered Q${index + 1}.`;
    if (!artifactQuestionIsConsistent(question))
      return `The options of ${question.id} do not match its recommendations.`;
    if (question.answer !== null && !artifactAnswerFits(question, question.answer.chosenOptionIds))
      return `The answer to ${question.id} is not among its options.`;
  }
  const listProblem = listStructureProblem(records);
  if (listProblem !== null) return listProblem;
  // Task refs name tasks as ids do, so each is canonical, unique and below the next one given.
  const refs = records.items.flatMap((item) => (item.ref === undefined ? [] : [item.ref]));
  if (refs.some((ref) => !/^T[1-9]\d*$/.test(ref)) || new Set(refs).size !== refs.length)
    return "Task refs must be unique and numbered T1, T2, ...";
  if (records.items.some((item) => /^T\d+$/.test(item.id)))
    return "Item IDs must not read as task refs.";
  if (refs.some((ref) => Number(ref.slice(1)) > (records.lastTaskRef ?? 0)))
    return "The task counter must count every task ref.";
  if (new Set(records.artifacts.map((artifact) => artifact.id)).size !== records.artifacts.length)
    return "Artifact IDs must be unique.";
  for (const artifact of records.artifacts) {
    for (const [index, version] of artifact.versions.entries()) {
      if (version.version !== index + 1)
        return `The versions of artifact ${artifact.id} do not count up from 1.`;
      for (const [questionId, answer] of Object.entries(version.answers)) {
        const question = version.questions.find((entry) => entry.id === questionId);
        if (question === undefined || !artifactAnswerFits(question, answer.chosenOptionIds))
          return `An answer in artifact ${artifact.id} is not among its questions' options.`;
      }
    }
  }
  return null;
}
const isTrackedAnswerText = Schema.is(TrackedAnswerText);
const isTrackedAnswerMore = Schema.is(TrackedAnswerMore);
const isWorkspaceError = Schema.is(ThreadWorkspaceError);
const TOO_MANY_FILED = `File at most ${LIST_FILED_TASKS_LIMIT} tasks for the user in one list write; split the rest into another call.`;
/** How many items a write makes the user's tasks, by creating them or handing them over. */
const filedCount = (
  before: Workspace,
  items: ReadonlyArray<ListItem>,
  changedIds: ReadonlySet<string>,
) =>
  items.filter(
    (item) =>
      changedIds.has(item.id) &&
      item.owner === "you" &&
      before.items.find((entry) => entry.id === item.id)?.owner !== "you",
  ).length;
/** Whether each ticket a list write has looked up is closed, and the workspace it read before. */
interface CheckedTickets {
  readonly closed: ReadonlyMap<string, boolean | null>;
  readonly before?: Workspace;
}
/** A list write reached tickets it has not looked up yet; nothing was saved. */
class TicketsUnchecked extends Schema.TaggedError<TicketsUnchecked>()("TicketsUnchecked", {
  keys: Schema.Array(Schema.String),
  before: WireWorkspace,
}) {}
/**
 * The revision a list write must find. A draft or brief saved while its tickets were looked up
 * moved the revision but not the list, so it does not refuse the write.
 */
const expectedAfterChecks = (
  { before }: CheckedTickets,
  current: Workspace,
  expectedRevision: number,
) =>
  before !== undefined &&
  before.summaryNotes === current.summaryNotes &&
  before.childPreamble === current.childPreamble &&
  NodeUtil.isDeepStrictEqual(before.items, current.items)
    ? current.revision
    : expectedRevision;
/** What a write changed, and the items it made the user's tasks, from the saved list. */
const listWrite = (
  before: Workspace,
  workspace: Workspace,
  changedIds: ReadonlySet<string>,
): ListWrite => ({
  workspace,
  changedIds: [...changedIds],
  filedTasks: workspace.items.flatMap((item) =>
    changedIds.has(item.id) &&
    item.owner === "you" &&
    item.ref !== undefined &&
    before.items.find((entry) => entry.id === item.id)?.owner !== "you"
      ? [item.ref]
      : [],
  ),
});
const missingQuestion = (id: string) =>
  new ThreadWorkspaceError({ code: "not_found", message: `${id} does not exist in this thread.` });

/** The first words of a question, for the thread list and an agent's turn context. */
const isWaiting = (
  question: ThreadQuestion,
): question is ThreadQuestion & { readonly state: "open" | "deferred" } =>
  question.state === "open" || question.state === "deferred";
const isUserTask = (item: ListItem) => item.owner === "you";
const DAY_MS = 86_400_000;
/** Every task question's answers, ahead of any the agent adds; the note carries the rest. */
const TASK_OPTIONS = [
  { id: "done", label: "Done" },
  { id: "done-but", label: "Done, but…", description: "Say what is different in the note." },
  { id: "wont-do", label: "Won't do", description: "Say why in the note." },
];
/**
 * Numbers the user's tasks T1, T2, ... in list order after the highest number ever given out,
 * and records that number; the same workspace when nothing changes.
 */
const withTaskRefs = <W extends Pick<Workspace, "items" | "lastTaskRef">>(workspace: W): W => {
  const highest = Math.max(
    workspace.lastTaskRef ?? 0,
    ...workspace.items.map((item) => Number(/^T(\d+)$/.exec(item.ref ?? "")?.[1] ?? 0)),
  );
  const unnumbered = workspace.items.some((item) => isUserTask(item) && item.ref === undefined);
  if (!unnumbered && highest === (workspace.lastTaskRef ?? 0)) return workspace;
  let next = highest;
  const items = workspace.items.map((item) =>
    isUserTask(item) && item.ref === undefined ? { ...item, ref: `T${++next}` } : item,
  );
  return { ...workspace, items, lastTaskRef: next };
};
const storage = (cause: unknown) =>
  new ThreadWorkspaceError({
    code: "storage",
    message: "Could not read or save the thread list.",
    cause,
  });
const Envelope = Schema.Struct({ formatVersion: Schema.Literal(3), workspace: Workspace });
const decode = Schema.decodeEffect(Schema.fromJsonString(Envelope));
const decodeStoredAsks = Schema.decodeUnknownEffect(Schema.Array(TrackedAsk));
const encode = Schema.encodeEffect(Schema.fromJsonString(Envelope));
const OldEnvelope = Schema.Struct({
  formatVersion: Schema.Literals([1, 2]),
  workspace: LegacyWorkspace,
});

const decodeOld = Schema.decodeEffect(Schema.fromJsonString(OldEnvelope));
const encodeSnapshot = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStoreV2;
  const tracker = yield* TicketTracker.TicketTracker;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const targets = yield* Effect.serviceOption(QuestionTargets.QuestionTargets);
  // One message whether the group is missing, closed, elsewhere or not a goal or initiative, so a
  // caller learns nothing about groups it could not tag.
  const requireTarget = (groupId: GroupId) =>
    Option.match(targets, {
      onNone: () => Effect.fail(invalid("Arcs and goals are unavailable here.")),
      onSome: (service) =>
        service
          .require(groupId)
          .pipe(
            Effect.mapError((error) =>
              error.reason === "storage"
                ? storage(error)
                : invalid(`${groupId} is not an open arc or goal in this environment.`),
            ),
          ),
    });
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const lock = yield* Semaphore.make(1);
  const written = yield* PubSub.unbounded<ThreadId>();
  const directory = path.join(config.stateDir, "thread-workspaces");
  const filePath = (id: string) => path.join(directory, threadWorkspaceFile(id));
  const requireThread = Effect.fn("ThreadWorkspace.requireThread")(function* (threadId: ThreadId) {
    const records = yield* orchestrator
      .getThreadRecords(threadId, [])
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadWorkspaceError({ code: "not_found", message: "Thread unavailable.", cause }),
        ),
      );
    if (records.thread.deletedAt !== null)
      return yield* new ThreadWorkspaceError({ code: "not_found", message: "Thread was deleted." });
    return records.thread;
  });
  const write = Effect.fn("ThreadWorkspace.write")(function* (workspace: Workspace) {
    const contents = yield* encode({ formatVersion: 3, workspace });
    yield* writeFileStringAtomically({ filePath: filePath(workspace.threadId), contents }).pipe(
      Effect.provide(services),
    );
    yield* PubSub.publish(written, workspace.threadId);
    return workspace;
  }, Effect.mapError(storage));
  const submittedAnswers = Effect.fn("ThreadWorkspace.submittedAnswers")(function* (
    workspace: Workspace,
  ) {
    if (
      !workspace.artifacts.some((a) =>
        a.versions.some((v) =>
          Object.values(v.answers).some((answer) => answer.submittedAt === null),
        ),
      )
    )
      return workspace;
    const records = yield* orchestrator
      .getThreadRecords(workspace.threadId, ["messages"], { messageRoles: ["user"] })
      .pipe(Effect.mapError(storage));
    return {
      ...workspace,
      artifacts: workspace.artifacts.map((artifact) => ({
        ...artifact,
        versions: artifact.versions.map((version) => ({
          ...version,
          answers: Object.fromEntries(
            Object.entries(version.answers).map(([id, answer]) => {
              const question = version.questions.find((q) => q.id === id);
              if (answer.submittedAt || !question) return [id, answer];
              const choice = question.options
                .filter((o) => answer.chosenOptionIds.includes(o.id))
                .map((o) => o.label)
                .join(", ");
              const message = records.messages.findLast(
                (m) =>
                  m.role === "user" &&
                  !m.streaming &&
                  m.origin?.kind === "user" &&
                  m.context?.records.some(
                    (r) =>
                      r.kind === "artifact-answer" &&
                      "artifactId" in r &&
                      r.artifactId === artifact.id &&
                      r.artifactVersion === version.version &&
                      r.questionId === id &&
                      r.answerRevision === (answer.draftRevision ?? 0) &&
                      r.question === question.prompt &&
                      r.choice === choice &&
                      r.note === answer.notes,
                  ),
              );
              return [
                id,
                message
                  ? { ...answer, submittedAt: DateTime.formatIso(message.createdAt) }
                  : answer,
              ];
            }),
          ),
        })),
      })),
    };
  });
  // A sent comment takes the note it carried once its turn starts; a chosen option stays a draft.
  // An answer carrying the same draft wins: its note is what the agent was sent.
  const discussedAs = (
    question: ThreadQuestion,
    discussion: QuestionDiscussion | undefined,
    answerSent: boolean,
  ): ThreadQuestion => {
    const { discussedInMessageId: previous, ...rest } = question;
    if (discussion === undefined) return previous === undefined ? question : rest;
    const clearNote = discussion.clearNote && !answerSent && question.answer !== null;
    if (previous === discussion.messageId && !clearNote) return question;
    return {
      ...rest,
      discussedInMessageId: discussion.messageId,
      answer: clearNote && question.answer ? { ...question.answer, notes: "" } : question.answer,
    };
  };
  // Answers ride ordinary user messages, so where each one went is read from the thread itself, and
  // written without a new revision. A draft save reads too, so only a full read looks for messages
  // carrying unsent drafts. All travel as a message's context, and no message about a question is
  // older than it; a day's margin allows for a clock that was set back.
  const threadRecords = Effect.fn("ThreadWorkspace.threadRecords")(function* (
    threadId: ThreadId,
    questions: ReadonlyArray<ThreadQuestion>,
  ) {
    const asked = Math.min(...questions.map((question) => Date.parse(question.createdAt)));
    const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"], {
      messageRoles: ["user"],
      messagesWithContextOnly: true,
      ...(Number.isFinite(asked)
        ? { messagesSince: DateTime.formatIso(DateTime.makeUnsafe(asked - DAY_MS)) }
        : {}),
    });
    const runs = yield* orchestrator.getRunOutlines(threadId);
    const { attempts } = yield* orchestrator.getThreadRecords(threadId, ["attempts"], {
      attemptRunIds: runsOfMessages(messages, runs),
    });
    const { providerTurns } = yield* orchestrator.getThreadRecords(threadId, ["providerTurns"], {
      providerTurnAttemptIds: attempts.map((attempt) => attempt.id),
    });
    return { messages, runs, accepted: runsWithProviderTurn(attempts, providerTurns) };
  }, Effect.mapError(storage));
  const deliverAnswers = Effect.fn("ThreadWorkspace.deliverAnswers")(function* (
    workspace: Workspace,
    scan: "drafts" | "sent",
    /** The thread's records when the caller already read them. */
    loaded?: Effect.Success<ReturnType<typeof threadRecords>>,
    mode: "write_repairs" | "read_only" = "write_repairs",
  ) {
    if (
      !workspace.questions.some(
        (question) =>
          threadQuestionAnswerable(question) &&
          (question.sentInMessageId !== undefined ||
            question.discussedInMessageId !== undefined ||
            (scan === "drafts" &&
              question.answer !== null &&
              (question.answer.chosenOptionIds.length > 0 || question.answer.notes.trim()))),
      )
    )
      return workspace;
    const records =
      loaded ??
      (yield* threadRecords(
        workspace.threadId,
        workspace.questions.filter(threadQuestionAnswerable),
      ));
    const { accepted } = records;
    const deliveries = questionDeliveries(
      workspace.questions,
      records.messages,
      records.runs,
      accepted,
    );
    const discussions = questionDiscussions(
      workspace.questions,
      records.messages,
      records.runs,
      accepted,
    );
    const now = DateTime.formatIso(yield* DateTime.now);
    let changed = false;
    const questions = workspace.questions.map((waiting): ThreadQuestion => {
      if (!threadQuestionAnswerable(waiting)) return waiting;
      const question = discussedAs(
        waiting,
        discussions.get(waiting.id),
        deliveries.has(waiting.id),
      );
      if (question !== waiting) changed = true;
      const delivery = deliveries.get(question.id);
      if (delivery?.received && question.answer) {
        changed = true;
        const {
          discussedInMessageId: _ended,
          snooze: _snooze,
          wokenAt: _woken,
          ...answered
        } = question;
        return {
          ...answered,
          state: "answered",
          closedAt: now,
          answeredBy: "user",
          answer: { ...question.answer, submittedAt: now },
          sentInMessageId: delivery.messageId,
        };
      }
      if (delivery?.messageId === question.sentInMessageId) return question;
      changed = true;
      const { sentInMessageId: _unsent, ...rest } = question;
      return delivery ? { ...rest, sentInMessageId: delivery.messageId } : rest;
    });
    if (!changed) return workspace;
    const delivered = { ...workspace, questions };
    return mode === "read_only" ? delivered : yield* write(delivered);
  });
  const read = Effect.fn("ThreadWorkspace.read")(function* (
    threadId: ThreadId,
    scan: "drafts" | "sent" = "sent",
  ) {
    yield* requireThread(threadId);
    return yield* deliverAnswers(yield* load(threadId), scan);
  });
  const load = Effect.fn("ThreadWorkspace.load")(function* (
    threadId: ThreadId,
    mode: "write_repairs" | "read_only" = "write_repairs",
  ) {
    const contents = yield* fs.readFileString(filePath(threadId)).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
      Effect.mapError(storage),
    );
    if (contents === null) return emptyWorkspace(threadId);
    const current = yield* decode(contents).pipe(Effect.result);
    if (current._tag === "Success") {
      if (current.success.workspace.threadId !== threadId)
        return yield* storage("Thread identity mismatch.");
      let workspace = current.success.workspace;
      if (workspace.items.some((item) => /recordedByThreadId|"workId"/.test(item.details))) {
        const backup = yield* fs.readFileString(`${filePath(threadId)}.format2.bak`).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.succeed(null),
          ),
          Effect.mapError(storage),
        );
        const original = backup === null ? null : yield* decodeOld(backup).pipe(Effect.result);
        const items = workspace.items.map((item) => ({
          ...item,
          details: cleanMigratedDetails(
            item.details,
            original?._tag === "Success" ? original.success.workspace : undefined,
          ),
        }));
        if (items.some((item, index) => item.details !== workspace.items[index]!.details)) {
          const repaired = { ...workspace, items };
          workspace = mode === "read_only" ? repaired : yield* write(repaired);
        }
      }
      return yield* submittedAnswers(workspace);
    }
    const old = yield* decodeOld(contents).pipe(Effect.mapError(storage));
    if (old.workspace.threadId !== threadId) return yield* storage("Thread identity mismatch.");
    const workspace = migrateWorkspace(old.workspace, DateTime.formatIso(yield* DateTime.now));
    if (mode === "read_only") return yield* submittedAnswers(workspace);
    yield* fs
      .writeFileString(`${filePath(threadId)}.format2.bak`, contents, { flag: "wx", mode: 0o600 })
      .pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
        Effect.mapError(storage),
      );
    yield* migrateAnnotations(threadId, contents).pipe(
      Effect.provide(services),
      Effect.mapError(storage),
    );
    return yield* submittedAnswers(yield* write(workspace));
  });
  const ticketState = (link: ListItem["links"][number], ticket: TicketData | null) => ({
    ...link,
    state:
      ticket === null
        ? ("unknown" as const)
        : ticket.terminal === true
          ? ("closed" as const)
          : ("open" as const),
    label: ticket?.stage ?? "Unavailable",
    ...(ticket ? { url: ticket.url, title: ticket.title } : {}),
  });
  const enrich = Effect.fn("ThreadWorkspace.enrich")(function* (workspace: Workspace) {
    const items = yield* Effect.forEach(workspace.items, (item) =>
      Effect.gen(function* () {
        const linkStates = yield* Effect.forEach(item.links, (link) =>
          Effect.gen(function* () {
            if (link.type === "ticket") {
              return ticketState(link, yield* tracker.get(link.target));
            }
            if (link.type === "thread") {
              const lane = yield* orchestrator
                .getThreadRecords(ThreadId.make(link.target), ["runs"])
                .pipe(Effect.orElseSucceed(() => null));
              const run = lane?.runs.at(-1);
              return {
                ...link,
                state:
                  lane === null || !run
                    ? ("unknown" as const)
                    : ["completed", "failed", "interrupted", "cancelled"].includes(run.status)
                      ? ("needs_review" as const)
                      : ("open" as const),
                label: run?.status ?? "Unavailable",
                ...(lane ? { title: lane.thread.title } : {}),
              };
            }
            return { ...link, state: "unknown" as const, label: link.target };
          }),
        );
        return { ...item, linkStates };
      }),
    );
    return { ...workspace, items };
  });
  const commit = Effect.fn("ThreadWorkspace.commit")(function* <E = never>(
    current: Workspace,
    next: Workspace,
    expectedRevision: number,
    check: Effect.Effect<void, E> = Effect.void,
  ) {
    if (current.revision !== expectedRevision)
      return yield* new ThreadWorkspaceError({
        code: "conflict",
        message: "List changed. Read it again before writing.",
        currentRevision: current.revision,
      });
    const listProblem = listStructureProblem(next);
    if (listProblem !== null) return yield* invalid(listProblem);
    yield* check;
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* write({
      ...next,
      revision: current.revision + 1,
      updatedAt: now,
      ...withTaskRefs({
        items: next.items.map(({ linkStates: _, ...item }) => item),
        lastTaskRef: next.lastTaskRef,
      }),
    });
  });
  // Only an item this write marks done or changes while done is checked against its live links, so
  // a write that leaves every finished item alone looks nothing up.
  const requireFinishedLinks = Effect.fn("ThreadWorkspace.requireFinishedLinks")(function* (
    current: Workspace,
    next: Workspace,
    tickets: CheckedTickets,
  ) {
    const newlyDone = next.items.filter(
      (item) =>
        item.state === "done" && current.items.find((entry) => entry.id === item.id) !== item,
    );
    const unchecked = newlyDone.flatMap((item) =>
      item.links.flatMap((link) =>
        link.type === "ticket" && !tickets.closed.has(link.target) ? [link.target] : [],
      ),
    );
    if (unchecked.length > 0)
      return yield* new TicketsUnchecked({ keys: [...new Set(unchecked)], before: current });
    const openTicket = newlyDone.some((item) =>
      item.links.some((link) => link.type === "ticket" && tickets.closed.get(link.target) !== true),
    );
    const lanes = yield* enrich({
      ...next,
      items: newlyDone.map((item) => ({
        ...item,
        links: item.links.filter((link) => link.type === "thread"),
      })),
    });
    if (openTicket || lanes.items.some(listItemNeedsHandoff))
      return yield* invalid(
        "An open or unavailable ticket or lane cannot be done. Use handed_off.",
      );
  });
  // Every thread shares the permit, so a write that needs tickets gives it up while the tracker
  // answers, then starts again from what is stored by then.
  const withTicketChecks =
    <Args extends ReadonlyArray<unknown>, A>(
      attempt: (
        tickets: CheckedTickets,
        ...args: Args
      ) => Effect.Effect<A, ThreadWorkspaceError | TicketsUnchecked>,
    ) =>
    (...args: Args): Effect.Effect<A, ThreadWorkspaceError> => {
      const run = (tickets: CheckedTickets): Effect.Effect<A, ThreadWorkspaceError> =>
        attempt(tickets, ...args).pipe(
          lock.withPermit,
          Effect.catchTags({
            TicketsUnchecked: ({ keys, before }) =>
              Effect.forEach(
                keys,
                (key) => tracker.isClosed(key).pipe(Effect.map((closed) => [key, closed] as const)),
                { concurrency: 2 },
              ).pipe(
                Effect.flatMap((closed) =>
                  run({ closed: new Map([...tickets.closed, ...closed]), before }),
                ),
              ),
          }),
        );
      return run({ closed: new Map() });
    };
  // The message an agent relayed a task's outcome from, named only when it is the one user message
  // since the task was filed; a late relay could otherwise point at a later, unrelated message.
  const soleRelaySource = (actor: WriteActor, since: string) =>
    actor.by === "agent" && actor.threadId !== undefined
      ? orchestrator
          .getCurrentUserMessageId(actor.threadId, { soleSince: since })
          .pipe(Effect.mapError(storage))
      : Effect.succeed(null);
  // Reads the turn's user message only when a change claims it, from the caller's own thread.
  const actorOf = Effect.fnUntraced(function* (
    caller: ListCaller,
    changes: ThreadListUpdateInput["changes"],
  ) {
    if (caller.by === "user") return caller satisfies ListActor;
    const userMessageId =
      caller.threadId === undefined || !changes.some((change) => change.settledFromUser === true)
        ? null
        : yield* orchestrator
            .getCurrentUserMessageId(caller.threadId)
            .pipe(Effect.mapError(storage));
    return { by: "agent", userMessageId, threadId: caller.threadId } satisfies WriteActor;
  });
  const apply = Effect.fnUntraced(function* (
    current: Workspace,
    changes: ThreadListUpdateInput["changes"],
    now: string,
    actor: WriteActor,
    // A rewrite applies to an empty list but keeps the user-task fields of items it keeps by id.
    previous: ReadonlyArray<ListItem> = current.items,
  ) {
    const items = [...current.items];
    const changedIds = new Set<string>();
    for (const requested of changes) {
      // A user task's ref, such as T2, names it as well as its id.
      const resolved = resolveListItemId(previous, requested.id);
      if (typeof resolved === "string") return yield* invalid(resolved);
      const change = resolved.id === requested.id ? requested : { ...requested, id: resolved.id };
      const index = change.id === undefined ? -1 : items.findIndex((item) => item.id === change.id);
      const old = items[index];
      const before = old ?? previous.find((item) => item.id === change.id);
      const item = {
        id: change.id ?? old?.id ?? NodeCrypto.randomUUID(),
        text: change.text ?? old?.text ?? "",
        state: change.state ?? old?.state ?? "open",
        owner: change.owner ?? old?.owner ?? "agent",
        createdAt: old?.createdAt ?? now,
        doneAt: old?.doneAt ?? null,
        details: change.details ?? old?.details ?? "",
        parentId: change.parentId === undefined ? (old?.parentId ?? null) : change.parentId,
        links: change.links ?? old?.links ?? [],
        ...(old?.ref === undefined ? {} : { ref: old.ref }),
      } satisfies ListItem;
      item.doneAt = item.state === "done" || item.state === "dropped" ? (old?.doneAt ?? now) : null;
      const keys = item.text.match(/\bBW-\d+\b/g) ?? [];
      item.links = [
        ...item.links,
        ...[...new Set(keys)]
          .filter(
            (key) => !item.links.some((link) => link.type === "ticket" && link.target === key),
          )
          .map((target) => ({ type: "ticket" as const, target })),
      ];
      // An agent in a thread asks the user with question_ask; internal writers and outside
      // clients, which have no thread to ask in, still file list tasks.
      if (
        actor.by === "agent" &&
        actor.threadId !== undefined &&
        item.owner === "you" &&
        before?.owner !== "you"
      )
        return yield* invalid(TASK_FILED_AS_QUESTION);
      if (actor.by === "agent" && (item.owner === "agent" || before?.owner === "agent"))
        return yield* invalid("Agent checklist history is read-only. Track durable work in goals.");
      const changed = changeUserTask(before, item, change, actor, now);
      if (typeof changed === "string") return yield* invalid(changed);
      const task =
        changed.settledFromMessageId === undefined ||
        changed.settledFromMessageId === before?.settledFromMessageId ||
        (yield* soleRelaySource(actor, before?.createdAt ?? now)) === changed.settledFromMessageId
          ? changed
          : withoutRelaySource(changed);
      if (index < 0) items.push(task);
      else items[index] = task;
      changedIds.add(task.id);
    }
    return { items, changedIds };
  });
  // The orchestrator dedupes a command id, so a retry after a failed save with the same key
  // replays the send instead of posting a second message.
  const sendAnswers = Effect.fn("ThreadWorkspace.sendAnswers")(function* (
    current: Workspace,
    records: ReadonlyArray<ArtifactAnswerContextRecord>,
    keyed: string,
  ) {
    const owner = yield* requireThread(current.threadId);
    const serialized = yield* encodeSnapshot(records).pipe(Effect.mapError(storage));
    const key = NodeCrypto.createHash("sha256")
      .update(`${current.threadId}\n${keyed}\n${serialized}`)
      .digest("hex");
    yield* threads
      .sendToThread({
        origin: { kind: "user" },
        projectId: owner.projectId,
        threadId: current.threadId,
        commandId: CommandId.make(`artifact-submit:${key}`),
        messageId: MessageId.make(`artifact:${key}`),
        text: records
          .map(
            (record) =>
              `[${record.label}](${formatComposerContextHref("artifact-answer", record.contextId)})`,
          )
          .join("\n\n"),
        context: { version: 1, records: [...records] },
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadWorkspaceError({
              code: "thread",
              message: "Answers are saved; sending to chat failed. Retry sending.",
              cause,
            }),
        ),
      );
  });
  const commitQuestions = Effect.fn("ThreadWorkspace.commitQuestions")(function* (
    current: Workspace,
    questions: ReadonlyArray<ThreadQuestion>,
  ) {
    return yield* commit(current, { ...current, questions }, current.revision);
  });
  const timedSnoozeWake = Effect.fn("ThreadWorkspace.timedSnoozeWake")(function* (
    threadId: ThreadId,
  ) {
    return nextTimedWakeMs((yield* load(threadId)).questions);
  }, lock.withPermit);
  // Only the target changes: no state, draft, snooze or report to the agent.
  const retarget = Effect.fn("ThreadWorkspace.retarget")(function* (
    input: ThreadQuestionTargetUpdate,
  ) {
    // A full scan, as for a state change, so an answer already on its way settles first.
    const current = yield* read(input.threadId, "drafts");
    const { index, question } = yield* findQuestion(current, input.id);
    if (!isWaiting(question))
      return yield* invalid(
        `${question.id} is ${question.state}; only an open or deferred question can be retagged.`,
      );
    if ((question.targetGroupId ?? null) === input.targetGroupId) return current;
    if (input.targetGroupId !== null) yield* requireTarget(input.targetGroupId);
    const { targetGroupId: _previous, ...rest } = question;
    const questions = [...current.questions];
    questions[index] =
      input.targetGroupId === null ? rest : { ...rest, targetGroupId: input.targetGroupId };
    return yield* commitQuestions(current, questions);
  });
  const findQuestion = (workspace: Workspace, id: string) => {
    const index = workspace.questions.findIndex((question) => question.id === id);
    return index < 0
      ? Effect.fail(missingQuestion(id))
      : Effect.succeed({ index, question: workspace.questions[index]! });
  };
  const StoredWorkspace = Schema.Struct({
    workspace: Schema.Struct({
      threadId: ThreadId,
      questions: Schema.optional(Schema.Array(Schema.Unknown)),
      asksRevision: Schema.optional(Schema.Number),
      asks: Schema.optional(Schema.Unknown),
      flags: Schema.optional(Schema.Array(Schema.Unknown)),
      items: Schema.optional(
        Schema.Array(Schema.Struct({ owner: Schema.optional(Schema.String) })),
      ),
    }),
  });
  const storedWorkspaces = Effect.fn("ThreadWorkspace.storedWorkspaces")(function* (
    unreadable: "fail" | "skip" = "fail",
    includeAsks = false,
  ) {
    const files = yield* fs.readDirectory(directory).pipe(
      Effect.catchIf(
        (e) => e.reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
      Effect.mapError(storage),
    );
    const stored: Array<{
      readonly threadId: ThreadId;
      readonly hasWaitingSources: boolean;
      readonly asks: ReadonlyArray<TrackedAsk>;
    }> = [];
    for (const file of files.filter((name) => /^[a-f0-9]{64}\.json$/.test(name))) {
      const value = yield* fs.readFileString(path.join(directory, file)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(StoredWorkspace))),
        Effect.filterOrFail(
          (decoded) => filePath(decoded.workspace.threadId) === path.join(directory, file),
          () => "Thread identity mismatch.",
        ),
        Effect.mapError(storage),
        Effect.catchIf(
          () => unreadable === "skip",
          (cause) =>
            Effect.logWarning("Skipped an unreadable thread workspace.", { file, cause }).pipe(
              Effect.as(undefined),
            ),
        ),
      );
      if (value === undefined) continue;
      const asks =
        includeAsks && value.workspace.asks !== undefined
          ? yield* decodeStoredAsks(value.workspace.asks).pipe(Effect.mapError(storage))
          : [];
      stored.push({
        threadId: value.workspace.threadId,
        asks,
        // Questions are never deleted, and a user task stays in the list once done.
        hasWaitingSources:
          (value.workspace.questions?.length ?? 0) > 0 ||
          value.workspace.asksRevision !== undefined ||
          (value.workspace.flags?.length ?? 0) > 0 ||
          (value.workspace.items ?? []).some((item) => item.owner === "you"),
      });
    }
    return stored;
  });
  const briefRuns = Effect.fn("ThreadWorkspace.briefRuns")(function* (threadId: ThreadId) {
    const { runs } = yield* orchestrator
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.mapError(storage));
    return runs;
  });
  const briefFreshness = Effect.fn("ThreadWorkspace.briefFreshness")(function* (
    stored: Workspace,
    input: ThreadWorkspaceGetInput,
    /** The thread's runs when the caller already read them. */
    loaded?: ReadonlyArray<ProjectionRunOutline>,
  ) {
    const brief = stored.brief;
    const runs =
      brief === undefined && !input.includeBriefSource
        ? []
        : (loaded ??
          (yield* orchestrator.getRunOutlines(input.threadId).pipe(Effect.mapError(storage))));
    const completed = runs.filter((run) => run.status === "completed");
    const latest = completed.reduce<(typeof completed)[number] | undefined>(
      (prior, run) => (prior === undefined || run.ordinal > prior.ordinal ? run : prior),
      undefined,
    );
    const source =
      brief?.sourceThreadId === input.threadId
        ? runs.find((run) => run.id === brief.sourceRunId)
        : undefined;
    const sourceMs = Date.parse(brief?.sourceRunAt ?? "");
    const freshness = {
      ...(latest === undefined ? {} : { briefSourceRunId: latest.id }),
      ...(brief === undefined
        ? {}
        : {
            briefHasNewerRun:
              source?.status === "rolled_back" ||
              completed.some((run) =>
                source !== undefined
                  ? run.ordinal > source.ordinal
                  : run.completedAt !== null &&
                    Date.parse(run.completedAt) >
                      (Number.isFinite(sourceMs) ? sourceMs : -Infinity),
              ),
          }),
    };
    return freshness;
  });
  // Only the client's fetch lists sent notes, so no other read scans the thread's messages for
  // them; the one read serves answer delivery too.
  const snapshot = Effect.fn("ThreadWorkspace.snapshot")(function* (
    input: ThreadWorkspaceGetInput,
  ) {
    const stored = yield* load(input.threadId);
    if (stored.questions.length === 0) {
      const freshness = yield* briefFreshness(stored, input);
      return { ...(yield* deliverAnswers(stored, "drafts")), ...freshness };
    }
    const records = yield* threadRecords(stored.threadId, stored.questions);
    const freshness = yield* briefFreshness(stored, input, records.runs);
    const workspace = yield* deliverAnswers(stored, "drafts", records);
    const sentNotes = questionSentNotes(records.messages, records.runs, records.accepted);
    return { ...workspace, sentNotes, ...freshness };
  }, lock.withPermit);
  // Clients that do not ask `listRead` for live link states show a ticket's title. The state this
  // server last saw may be out of date, so it stays out.
  const withKnownTickets = Effect.fn("ThreadWorkspace.withKnownTickets")(function* (
    workspace: Workspace,
  ) {
    const items = yield* Effect.forEach(workspace.items, (item) =>
      Effect.forEach(
        item.links.filter((link) => link.type === "ticket"),
        (link) =>
          tracker.lastKnown(link.target).pipe(
            Effect.map((ticket) =>
              ticket === null
                ? []
                : [
                    {
                      ...link,
                      state: "unknown" as const,
                      label: ticket.title,
                      title: ticket.title,
                      url: ticket.url,
                    },
                  ],
            ),
          ),
      ).pipe(
        Effect.map((states) => {
          const linkStates = states.flat();
          return linkStates.length === 0 ? item : { ...item, linkStates };
        }),
      ),
    );
    return { ...workspace, items };
  });
  // Live link states wait on the ticket tracker, so only `listRead` looks them up, and a slow
  // tracker holds back no question or artifact.
  const get = Effect.fn("ThreadWorkspace.get")(function* (input: ThreadWorkspaceGetInput) {
    yield* requireThread(input.threadId);
    if (input.briefOnly !== true)
      return withoutCopies(yield* withKnownTickets(yield* snapshot(input)));
    // Files are replaced atomically, so a read-only load sees one whole saved revision.
    const stored = yield* load(input.threadId, "read_only");
    return withoutCopies({ ...stored, ...(yield* briefFreshness(stored, input)) });
  });
  const saveWorkspace = Effect.fn("ThreadWorkspace.saveWorkspace")(function* (
    current: Workspace,
    next: Workspace,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* write({ ...next, revision: current.revision + 1, updatedAt: now });
  });
  // The completed `flag_for_user` calls of a run, or of the whole thread when the run is unknown.
  const flagCalls = Effect.fn("ThreadWorkspace.flagCalls")(function* (
    threadId: ThreadId,
    runId: RunId | null,
  ) {
    const { turnItems } = yield* orchestrator
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["dynamic_tool"],
        ...(runId === null ? {} : { turnItemRunIds: [runId] }),
      })
      .pipe(Effect.mapError(storage));
    return turnItems.flatMap((item: OrchestrationV2TurnItem) => {
      if (item.type !== "dynamic_tool" || item.status !== "completed") return [];
      const flagId = flagIdFromToolItem(item);
      const text = sentMessageFromToolItem(item);
      return flagId === undefined || text === undefined ? [] : [{ itemId: item.id, flagId, text }];
    });
  });
  // The finished assistant message a flag names, or the only one that contains its quote. Text
  // written before a tool call may be stored only as a summary, so it rarely matches.
  const flaggedMessage = Effect.fn("ThreadWorkspace.flaggedMessage")(function* (
    threadId: ThreadId,
    source: { readonly messageId?: MessageId | undefined; readonly quote?: string | undefined },
  ) {
    if (source.messageId !== undefined) {
      const message = (yield* orchestrator
        .getMessagesById(threadId, [source.messageId])
        .pipe(Effect.mapError(storage))).get(source.messageId);
      if (message === undefined || message.role !== "assistant")
        return yield* new ThreadWorkspaceError({
          code: "not_found",
          message: `No assistant message ${source.messageId} in this thread.`,
        });
      if (message.streaming)
        return yield* invalid(
          "That message is still being written. Write the passage with `passage` instead.",
        );
      return message;
    }
    const quote = source.quote ?? "";
    if (quote.trim().length === 0) return yield* invalid("Give `passage`, `quote` or `messageId`.");
    const { messages } = yield* orchestrator
      .getThreadRecords(threadId, ["messages"], { messageRoles: ["assistant"] })
      .pipe(Effect.mapError(storage));
    const matches = messages.filter(
      (message) =>
        message.role === "assistant" && !message.streaming && message.text.includes(quote),
    );
    if (matches.length === 1) return matches[0]!;
    return yield* invalid(
      matches.length === 0
        ? "None of your finished messages in this thread contains that quote. Copy it exactly, or write the passage with `passage`."
        : "More than one of your messages contains that quote. Quote more of it, or pass `messageId`.",
    );
  });
  const saveAsks = Effect.fn("ThreadWorkspace.saveAsks")(function* (
    current: Workspace,
    next: Workspace,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* write({
      ...next,
      revision: current.revision + 1,
      asksRevision: (current.asksRevision ?? 0) + 1,
      updatedAt: now,
    });
  });
  const saveAsk = Effect.fn("ThreadWorkspace.saveAsk")(function* (
    current: Workspace,
    next: TrackedAsk,
  ) {
    yield* saveAsks(current, {
      ...current,
      asks: (current.asks ?? []).map((ask) => (ask.id === next.id ? next : ask)),
    });
    return next;
  });
  const planTrackedMessages = Effect.fnUntraced(function* (
    threadId: ThreadId,
    messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
    delivered: boolean,
    editing: boolean,
    mode: "write_repairs" | "read_only" = "write_repairs",
  ) {
    const userMessages = messages.filter(
      (message) =>
        message.threadId === threadId &&
        message.role === "user" &&
        message.createdBy === "user" &&
        (message.origin?.kind ?? "user") === "user" &&
        (editing ||
          message.context?.trackedAsk !== undefined ||
          message.context?.discussAnswers?.length),
    );
    if (userMessages.length === 0) return;
    const delegated =
      userMessages.some((message) => message.context?.trackedAsk !== undefined) &&
      isDelegatedAppThread(yield* requireThread(threadId));
    const current = yield* load(threadId, mode);
    const next = { ...current };
    let changed = false;
    for (const message of userMessages) {
      const tracking = message.context?.trackedAsk;
      const discussedIds = message.context?.discussAnswers;
      const at = DateTime.formatIso(message.createdAt);
      if (delivered && discussedIds?.length) {
        const asks = (next.asks ?? []).map((ask): TrackedAsk => {
          if (
            !discussedIds.includes(ask.id) ||
            ask.state !== "answered" ||
            ask.followUps.some((followUp) => followUp.messageId === message.id)
          )
            return ask;
          return {
            ...ask,
            state: "owed",
            followUps: [...ask.followUps, { messageId: message.id, at }],
          };
        });
        if (asks.some((ask, index) => ask !== next.asks?.[index])) {
          next.asks = asks;
          changed = true;
        }
      }
      const previous = next.asks?.find((ask) => ask.askedInMessageId === message.id);
      if (tracking === undefined) {
        if (editing && message.context?.clearTrackedAsk && previous?.state === "queued") {
          next.asks = next.asks?.filter((ask) => ask.id !== previous.id) ?? [];
          changed = true;
        }
        continue;
      }
      if (previous === undefined) {
        if (delegated) continue;
        const added = addTrackedAsk(
          next,
          {
            askedInMessageId: message.id,
            question: tracking.question,
            ...(tracking.about === undefined ? {} : { about: tracking.about }),
            createdAt: at,
          },
          delivered ? "owed" : "queued",
        ).workspace;
        next.asks = added.asks;
        next.lastAskRef = added.lastAskRef;
        changed = true;
      } else if (previous.state === "queued") {
        const question =
          previous.userChangedAt === undefined ? tracking.question : previous.question;
        if (delivered || question !== previous.question) {
          next.asks =
            next.asks?.map((ask) =>
              ask.id !== previous.id
                ? ask
                : { ...ask, question, state: delivered ? "owed" : "queued" },
            ) ?? [];
          changed = true;
        }
      }
    }
    const ids = new Set(userMessages.map((message) => message.id));
    const asks = (next.asks ?? []).filter(
      (ask) =>
        ids.has(ask.askedInMessageId) || ask.followUps.some((entry) => ids.has(entry.messageId)),
    );
    return { current, next, changed, asks };
  });
  const recordTrackedMessages = Effect.fn("ThreadWorkspace.recordTrackedMessages")(function* (
    threadId: ThreadId,
    messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
    delivered: boolean,
    editing = false,
  ) {
    const plan = yield* planTrackedMessages(threadId, messages, delivered, editing);
    if (plan === undefined) return [];
    if (plan.changed) yield* saveAsks(plan.current, plan.next);
    return plan.asks;
  }, lock.withPermit);
  const recordTrackedRunRemoval = Effect.fn("ThreadWorkspace.recordTrackedRunRemoval")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "rolled_back" && (run.status !== "cancelled" || run.mergedIntoRunId)) return;
    const current = yield* load(threadId);
    const messages = new Set(run.inputMessageIds ?? [run.userMessageId]);
    const asks = current.asks ?? [];
    const next =
      run.status === "rolled_back"
        ? asks.map((ask) => rollBackTrackedAsk(ask, messages, run.id))
        : asks.filter((ask) => ask.state !== "queued" || !messages.has(ask.askedInMessageId));
    // A cancelled run keeps its flags, a cut-short passage readable from its copy; a rollback
    // removes what the run wrote.
    const flags = current.flags ?? [];
    const keptFlags = run.status === "rolled_back" ? rollBackFlags(flags, run.id) : flags;
    if (next.length !== asks.length || next.some((ask, index) => ask !== asks[index]))
      yield* saveAsks(current, {
        ...current,
        asks: next,
        ...(keptFlags === flags ? {} : { flags: keptFlags }),
      });
    else if (keptFlags !== flags) yield* saveWorkspace(current, { ...current, flags: keptFlags });
  }, lock.withPermit);
  const store = ThreadWorkspace.of({
    get,
    updateBrief: Effect.fn("ThreadWorkspace.updateBrief")(function* (input, caller) {
      yield* requireThread(input.threadId);
      const current = yield* load(input.threadId);
      const previous = current.brief;
      const revision = previous?.revision ?? 0;
      if (input.expectedRevision !== revision)
        return yield* new ThreadWorkspaceError({
          code: "conflict",
          message: "The brief changed. Review the latest version before saving.",
          currentRevision: revision,
        });
      const runs = yield* briefRuns(input.threadId);
      const source =
        caller.by === "agent" && caller.threadId === input.threadId
          ? runs.findLast((run) => run.status === "running" || run.status === "waiting")
          : caller.by === "user" && previous === undefined && input.sourceRunId !== undefined
            ? runs.find((run) => run.id === input.sourceRunId && run.status === "completed")
            : undefined;
      const sourceAt = source?.completedAt ?? source?.startedAt ?? source?.requestedAt;
      const now = DateTime.formatIso(yield* DateTime.now);
      const brief = {
        text: input.text,
        revision: revision + 1,
        author: caller.by,
        updatedAt: now,
        sourceThreadId: source ? input.threadId : (previous?.sourceThreadId ?? input.threadId),
        sourceRunId: source?.id ?? previous?.sourceRunId ?? null,
        sourceRunAt: sourceAt ? DateTime.formatIso(sourceAt) : (previous?.sourceRunAt ?? null),
      };
      yield* write({ ...current, brief, revision: current.revision + 1, updatedAt: now });
      return brief;
    }, lock.withPermit),
    readBrief: Effect.fn("ThreadWorkspace.readBrief")(function* (threadId) {
      return (yield* load(threadId)).brief ?? null;
    }, lock.withPermit),
    adopt: Effect.fn("ThreadWorkspace.adopt")(function* <E>({
      threadId,
      records,
      beforeWrite,
    }: {
      readonly threadId: ThreadId;
      readonly records: CarriedRecords;
      readonly beforeWrite?: Effect.Effect<void, E>;
    }) {
      const problem = carriedRecordsProblem(records);
      if (problem !== null) return yield* invalid(problem);
      yield* requireThread(threadId);
      const current = yield* load(threadId);
      const carried = {
        // A carried design or visual question becomes a plain question: its mocks are another
        // machine's pages, and a mock id from a peer could name any attachment here.
        questions: records.questions.map(
          ({ design: _design, visual: _visual, ...question }) => question,
        ),
        artifacts: records.artifacts,
        summaryNotes: records.summaryNotes,
        ...(records.brief === undefined ? {} : { brief: records.brief }),
        childPreamble: records.childPreamble,
        ...withTaskRefs({
          items: records.items,
          ...(records.lastTaskRef === undefined ? {} : { lastTaskRef: records.lastTaskRef }),
        }),
      };
      const held = {
        questions: current.questions,
        artifacts: current.artifacts,
        summaryNotes: current.summaryNotes,
        ...(current.brief === undefined ? {} : { brief: current.brief }),
        childPreamble: current.childPreamble,
        items: current.items,
        ...(current.lastTaskRef === undefined ? {} : { lastTaskRef: current.lastTaskRef }),
      };
      if (current.revision === 1 && NodeUtil.isDeepStrictEqual(held, carried)) return "same";
      if (
        current.revision !== 0 ||
        current.questions.length > 0 ||
        current.items.length > 0 ||
        current.artifacts.length > 0
      ) {
        return "different";
      }
      if (beforeWrite !== undefined) yield* beforeWrite;
      yield* write({
        ...current,
        ...carried,
        revision: 1,
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      });
      return "adopted";
    }, lock.withPermit),
    previewTrackedMessages: Effect.fn("ThreadWorkspace.previewTrackedMessages")(function* (
      threadId,
      messages,
    ) {
      const plan = yield* planTrackedMessages(threadId, messages, true, false, "read_only");
      const current = plan?.current ?? (yield* load(threadId, "read_only"));
      const projected = yield* deliverAnswers(
        plan?.next ?? current,
        "sent",
        undefined,
        "read_only",
      );
      return {
        workspaceRevision: current.revision,
        asks: plan?.asks ?? [],
        waitingWork: waitingWorkFrom(projected),
        brief: projected.brief ?? null,
      };
    }, lock.withPermit),
    recordTrackedMessages,
    requeueTrackedMessage: Effect.fn("ThreadWorkspace.requeueTrackedMessage")(function* (
      threadId,
      messageId,
    ) {
      const current = yield* load(threadId);
      const asks = current.asks ?? [];
      const next = asks.map((ask): TrackedAsk => {
        if (ask.askedInMessageId === messageId && ask.state === "owed" && ask.answers.length === 0)
          return { ...ask, state: "queued" };
        const followUps = ask.followUps.filter((entry) => entry.messageId !== messageId);
        if (followUps.length === ask.followUps.length) return ask;
        const state =
          ask.state === "owed" &&
          ask.answers.length > 0 &&
          ask.followUps.at(-1)?.messageId === messageId
            ? "answered"
            : ask.state;
        return { ...ask, state, followUps };
      });
      if (next.some((ask, index) => ask !== asks[index])) {
        yield* saveAsks(current, { ...current, asks: next });
      }
    }, lock.withPermit),
    userTurnAges: Effect.fn("ThreadWorkspace.userTurnAges")(function* (input) {
      const threads = yield* Effect.forEach(input.threads, ({ threadId, at }) =>
        Effect.gen(function* () {
          // Stored message times are UTC ISO strings with milliseconds, so they compare as text.
          const times = at.map((time) =>
            Option.getOrNull(Option.map(DateTime.make(time), DateTime.formatIso)),
          );
          const exists = yield* requireThread(threadId).pipe(
            Effect.as(true),
            Effect.catchIf(
              (error) => error.code === "not_found",
              () => Effect.succeed(false),
            ),
          );
          if (!exists) return { threadId, turns: times.map(() => null) };
          const counts = yield* orchestrator
            .countUserPromptsAfter(
              threadId,
              times.filter((time) => time !== null),
            )
            .pipe(Effect.mapError(storage));
          let next = 0;
          return {
            threadId,
            turns: times.map((time) => (time === null ? null : (counts[next++] ?? null))),
          };
        }),
      );
      return { threads };
    }),
    asksRead: Effect.fn("ThreadWorkspace.asksRead")(function* (input) {
      const all = "all" in input;
      // The history scan reads atomic file snapshots. Checklist repairs belong to the regular load.
      const workspaces = all
        ? (yield* storedWorkspaces("skip", true)).filter(({ asks }) => asks.length > 0)
        : [{ threadId: input.threadId, asks: undefined }];
      const entries: Array<TrackedAnswersPage["entries"][number]> = [];
      for (const { threadId, asks } of workspaces) {
        const thread = yield* requireThread(threadId).pipe(
          Effect.catchIf(
            (error) => all && error.code === "not_found",
            () => Effect.succeed(null),
          ),
        );
        if (thread === null) continue;
        const savedAsks = asks ?? (yield* load(threadId).pipe(lock.withPermit)).asks ?? [];
        for (const ask of savedAsks) {
          entries.push({
            threadId,
            threadTitle: thread.title,
            archived: thread.archivedAt !== null,
            ask,
          });
        }
      }
      const counts = {
        owed: entries.filter(({ ask }) => ask.state === "queued" || ask.state === "owed").length,
        toRead: entries.filter(({ ask }) => ask.state === "answered").length,
        closed: entries.filter(({ ask }) => ask.state === "closed").length,
      };
      if (!all) return { entries, counts };
      const key = (entry: TrackedAnswersPage["entries"][number]) =>
        `${entry.ask.createdAt}/${entry.threadId}/${entry.ask.id}`;
      const cursor = input.cursor;
      const sorted = entries
        .filter((entry) => cursor === undefined || key(entry) < cursor)
        .sort((a, b) => (key(a) < key(b) ? 1 : -1));
      const page = sorted.slice(0, 50);
      return {
        entries: page,
        counts,
        ...(sorted.length > page.length ? { cursor: key(page[page.length - 1]!) } : {}),
      };
    }),
    trackMessage: Effect.fn("ThreadWorkspace.trackMessage")(function* (input) {
      const current = yield* read(input.threadId);
      if (current.asks?.some((ask) => ask.askedInMessageId === input.messageId))
        return yield* invalidAsk("That message already has a tracked answer.");
      const records = yield* orchestrator
        .getThreadRecords(input.threadId, ["messages", "providerSessions"], {
          messageIds: [input.messageId],
        })
        .pipe(Effect.mapError(storage));
      const { thread } = records;
      const session = records.providerSessions.findLast(
        (entry) =>
          entry.providerInstanceId === thread.providerInstanceId &&
          entry.status !== "stopped" &&
          entry.status !== "error",
      );
      if (isDelegatedAppThread(thread) || session?.trackedAnswersAvailable === false)
        return yield* invalidAsk("This agent can't give tracked answers.");
      const message = records.messages.find((candidate) => candidate.id === input.messageId);
      if (message === undefined)
        return yield* new ThreadWorkspaceError({
          code: "not_found",
          message: "Message not found.",
        });
      if (
        message.role !== "user" ||
        message.createdBy !== "user" ||
        (message.origin?.kind ?? "user") !== "user"
      )
        return yield* invalidAsk("You can only track an answer to your own message.");
      const { ask, workspace } = addTrackedAsk(
        current,
        {
          ...trackedAskContextForMessage(message.text, message.context?.records ?? []),
          askedInMessageId: message.id,
          createdAt: DateTime.formatIso(yield* DateTime.now),
        },
        "owed",
      );
      yield* saveAsks(current, workspace);
      return ask;
    }, lock.withPermit),
    updateAsk: Effect.fn("ThreadWorkspace.updateAsk")(function* (input) {
      const current = yield* read(input.threadId);
      const ask = current.asks?.find((candidate) => candidate.id === input.id);
      if (ask === undefined) return yield* missingAsk(input.id);
      const next = updateTrackedAsk(ask, input, DateTime.formatIso(yield* DateTime.now));
      if (isWorkspaceError(next)) return yield* next;
      return yield* saveAsk(current, next);
    }, lock.withPermit),
    answerAsk: Effect.fn("ThreadWorkspace.answerAsk")(function* (input) {
      if (input.text.length > 4000)
        return yield* invalidAsk(
          "Keep the answer under 4000 characters, and pass the rest as more.",
        );
      if (!isTrackedAnswerText(input.text)) return yield* invalidAsk("Give a nonempty answer.");
      if (input.more !== undefined && !isTrackedAnswerMore(input.more))
        return yield* invalidAsk("Keep the link or path under 2000 characters.");
      const thread = yield* requireThread(input.threadId);
      const current = yield* load(input.threadId);
      const ask = current.asks?.find((candidate) => candidate.id === input.id);
      if (ask === undefined) {
        const parent = thread.lineage.parentThreadId;
        if (thread.lineage.relationshipToParent === "subagent" && parent != null) {
          const parentWork = yield* load(parent);
          if (
            parentWork.asks?.some(
              (candidate) => candidate.id === input.id && candidate.state === "owed",
            )
          )
            return yield* invalidAsk(
              `${input.id} belongs to your lead's thread. Put the answer in your result; the lead gives it.`,
            );
        }
        return yield* missingAsk(input.id);
      }
      const next = appendTrackedAnswer(ask, {
        text: input.text,
        ...(input.more === undefined ? {} : { more: input.more }),
        answeredAt: DateTime.formatIso(yield* DateTime.now),
        runId:
          input.runId === undefined
            ? ((yield* orchestrator
                .getThreadRecords(input.threadId, ["runs"])
                .pipe(Effect.mapError(storage))).runs.findLast((run) => run.status === "running")
                ?.id ?? null)
            : input.runId,
      });
      if (isWorkspaceError(next)) return yield* next;
      yield* saveAsk(current, next);
      return next.answers[next.answers.length - 1]!;
    }, lock.withPermit),
    flag: Effect.fn("ThreadWorkspace.flag")(function* (input) {
      if (!isThreadFlagReason(input.reason))
        return yield* invalid("Give a one-line reason of at most 200 characters.");
      const thread = yield* requireThread(input.threadId);
      if (isDelegatedAppThread(thread))
        return yield* invalid(
          "A delegated thread can't flag passages for the user. Put the passage in your result; your lead can flag it.",
        );
      if (input.targetGroupId !== undefined) yield* requireTarget(input.targetGroupId);
      const { runs } = yield* orchestrator
        .getThreadRecords(input.threadId, ["runs"])
        .pipe(Effect.mapError(storage));
      const runId = runs.findLast((run) => run.status === "running")?.id ?? null;
      let source: ThreadFlag["source"] = { kind: "passage" };
      const copy = input.source.kind === "passage" ? input.source.text : undefined;
      if (copy !== undefined && copy.length > THREAD_FLAG_COPY_MAX_LENGTH)
        return yield* invalid(
          `Give a passage of at most ${THREAD_FLAG_COPY_MAX_LENGTH} characters.`,
        );
      if (input.source.kind === "message") {
        const { quote } = input.source;
        const message = yield* flaggedMessage(input.threadId, input.source);
        if (quote === undefined) source = { kind: "message", messageId: message.id };
        else {
          const anchor = quoteAnchor(message.id, message.text, quote);
          if (isWorkspaceError(anchor)) return yield* anchor;
          source = { kind: "message", messageId: message.id, anchor };
        }
      }
      const current = yield* load(input.threadId);
      const flags = current.flags ?? [];
      // A passage flag stored without a copy repeats this one only when this run's finished call
      // showed the same text.
      const retried = new Set(
        runId === null ||
          copy === undefined ||
          !flags.some(
            (flag) =>
              flag.runId === runId && flag.source.kind === "passage" && flag.copy === undefined,
          )
          ? []
          : (yield* flagCalls(input.threadId, runId))
              .filter((call) => call.text === copy)
              .map((call) => call.flagId),
      );
      const repeated = repeatedFlag(flags, source, copy, (flag) => retried.has(flag.id));
      if (repeated !== undefined) return { flag: withoutCopy(repeated), created: false };
      const added = addFlag(current, {
        reason: input.reason,
        source,
        ...(input.targetGroupId === undefined ? {} : { targetGroupId: input.targetGroupId }),
        createdAt: DateTime.formatIso(yield* DateTime.now),
        runId,
        ...(copy === undefined ? {} : { copy }),
      });
      if (isWorkspaceError(added)) return yield* added;
      yield* saveWorkspace(current, added.workspace);
      return { flag: withoutCopy(added.flag), created: true };
    }, lock.withPermit),
    updateFlag: Effect.fn("ThreadWorkspace.updateFlag")(function* (input) {
      yield* requireThread(input.threadId);
      const current = yield* load(input.threadId);
      const flag = current.flags?.find((candidate) => candidate.id === input.id);
      if (flag === undefined) return yield* missingFlag(input.id);
      const next = updateFlag(flag, input.action, DateTime.formatIso(yield* DateTime.now));
      if (next === flag) return withoutCopy(flag);
      yield* saveWorkspace(current, {
        ...current,
        flags: (current.flags ?? []).map((candidate) =>
          candidate.id === flag.id ? next : candidate,
        ),
      });
      return withoutCopy(next);
    }, lock.withPermit),
    flagSource: Effect.fn("ThreadWorkspace.flagSource")(function* (input) {
      yield* requireThread(input.threadId);
      const stored = (yield* load(input.threadId).pipe(lock.withPermit)).flags?.find(
        (candidate) => candidate.id === input.id,
      );
      if (stored === undefined) return yield* missingFlag(input.id);
      const flag = withoutCopy(stored);
      const { source } = flag;
      if (source.kind === "passage") {
        const call = (yield* flagCalls(input.threadId, flag.runId)).find(
          (candidate) => candidate.flagId === flag.id,
        );
        if (call !== undefined)
          return { flag, messageId: MessageId.make(call.itemId), text: call.text };
        // The card is missing, unfinished or from a provider that records none. Only a client
        // that shows a copy without a place in the thread receives it.
        if (stored.copy === undefined || input.acceptCopy !== true)
          return yield* missingFlagSource(flag.id);
        return { flag, text: stored.copy, fromCopy: true as const };
      }
      const message = (yield* orchestrator
        .getMessagesById(input.threadId, [source.messageId])
        .pipe(Effect.mapError(storage))).get(source.messageId);
      if (message === undefined || message.role !== "assistant")
        return yield* missingFlagSource(flag.id);
      if (source.anchor === undefined)
        return { flag, messageId: source.messageId, text: message.text };
      // A corrected message keeps its flag only while the passage is still there, once.
      const anchor = quoteAnchor(source.messageId, message.text, source.anchor.text);
      if (isWorkspaceError(anchor)) return yield* missingFlagSource(flag.id);
      return { flag, messageId: source.messageId, text: anchor.text, anchor };
    }),
    update: withTicketChecks(
      Effect.fn("ThreadWorkspace.update")(function* (
        tickets,
        input: ThreadListUpdateInput,
        caller: ListCaller,
      ) {
        const current = yield* read(input.threadId);
        const applied = yield* apply(
          current,
          input.changes,
          DateTime.formatIso(yield* DateTime.now),
          yield* actorOf(caller, input.changes),
        );
        let items = applied.items;
        if (input.order !== undefined) {
          if (
            new Set(input.order).size !== items.length ||
            input.order.length !== items.length ||
            input.order.some((id) => !items.some((item) => item.id === id))
          )
            return yield* invalid("Order must contain every item once.");
          const order = input.order;
          items = items.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        }
        if (filedCount(current, items, applied.changedIds) > LIST_FILED_TASKS_LIMIT)
          return yield* invalid(TOO_MANY_FILED);
        const next = {
          ...current,
          items,
          summaryNotes: input.summaryNotes ?? current.summaryNotes,
          childPreamble: input.childPreamble ?? current.childPreamble,
        };
        const workspace = yield* commit(
          current,
          next,
          expectedAfterChecks(tickets, current, input.expectedRevision),
          requireFinishedLinks(current, next, tickets),
        );
        return listWrite(current, workspace, applied.changedIds);
      }),
    ),
    rewrite: withTicketChecks(
      Effect.fn("ThreadWorkspace.rewrite")(function* (
        tickets,
        input: ThreadListRewriteInput,
        caller: ListCaller,
      ) {
        const current = yield* read(input.threadId);
        const retained = current.items.filter((item) => item.state !== "open");
        for (const change of input.items) {
          const resolved = resolveListItemId(current.items, change.id);
          if (typeof resolved === "string") return yield* invalid(resolved);
          if (resolved.id !== undefined && retained.some((item) => item.id === resolved.id))
            return yield* invalid("Rewrite cannot change finished or handed-off history.");
        }
        // A task kept by id keeps its number.
        const actor = yield* actorOf(caller, input.items);
        const rewritten = yield* apply(
          { ...current, items: [] },
          input.items,
          DateTime.formatIso(yield* DateTime.now),
          actor,
          current.items,
        );
        const replacements = rewritten.items.map((item) => {
          const ref = current.items.find((entry) => entry.id === item.id)?.ref;
          return ref === undefined || item.ref !== undefined ? item : { ...item, ref };
        });
        // Checked against the rows the rewrite actually writes, so no spelling of an id can hide one.
        if (
          actor.by === "agent" &&
          removedOpenTasks(current.items, new Set(replacements.map((item) => item.id))).length > 0
        )
          return yield* invalid(TASK_LEAVES_ONLY_CLOSED);
        const survivingIds = new Set([...retained, ...replacements].map((item) => item.id));
        const history = retained.map((item) => {
          let parentId = item.parentId;
          while (parentId !== null && !survivingIds.has(parentId))
            parentId = current.items.find((entry) => entry.id === parentId)?.parentId ?? null;
          return parentId === item.parentId ? item : { ...item, parentId };
        });
        if (filedCount(current, replacements, rewritten.changedIds) > LIST_FILED_TASKS_LIMIT)
          return yield* invalid(TOO_MANY_FILED);
        const next = { ...current, items: [...history, ...replacements] };
        const workspace = yield* commit(
          current,
          next,
          expectedAfterChecks(tickets, current, input.expectedRevision),
          requireFinishedLinks(current, next, tickets),
        );
        return listWrite(current, workspace, rewritten.changedIds);
      }),
    ),
    waitingWork: Effect.fn("ThreadWorkspace.waitingWork")(function* (threadId) {
      const workspace = yield* read(threadId);
      return waitingWorkFrom(workspace);
    }, lock.withPermit),
    markDiscussed: Effect.fn("ThreadWorkspace.markDiscussed")(function* (input) {
      const current = yield* load(input.threadId);
      const questionIds = new Set(input.questionIds);
      const taskIds = new Set(input.taskIds);
      let changed = false;
      const questions = current.questions.map((question) => {
        if (!questionIds.has(question.id) || !isWaiting(question)) return question;
        changed = true;
        const sent = input.notes?.find((entry) => entry.questionId === question.id);
        // Compared under the lock: a draft edited since the send is never overwritten.
        const takeOff =
          sent !== undefined && question.answer !== null && question.answer.notes === sent.note;
        return {
          ...question,
          discussedInMessageId: input.messageId,
          ...(takeOff && question.answer ? { answer: { ...question.answer, notes: "" } } : {}),
        };
      });
      const items = current.items.map((item) => {
        if (!taskIds.has(item.id) || !isUserTask(item) || item.state !== "open") return item;
        changed = true;
        return { ...item, discussedInMessageId: input.messageId };
      });
      // Like answer delivery, nothing the user or agent wrote changed, so the revision stays.
      if (changed) yield* write({ ...current, questions, items });
    }, lock.withPermit),
    queuedRunDiscussNotes: Effect.fn("ThreadWorkspace.queuedRunDiscussNotes")(
      function* (threadId, runId) {
        const records = yield* orchestrator
          .getThreadRecords(threadId, ["runs", "messages"], { messageRoles: ["user"] })
          .pipe(Effect.mapError(storage));
        const run = records.runs.find((entry) => entry.id === runId);
        const message = records.messages.find((entry) => entry.id === run?.userMessageId);
        return message === undefined ? [] : citedDiscussNotes(message.text, message.context);
      },
    ),
    restoreDiscussNotes: Effect.fn("ThreadWorkspace.restoreDiscussNotes")(function* (
      threadId,
      notes,
    ) {
      const current = yield* load(threadId);
      let changed = false;
      const questions = current.questions.map((question) => {
        const sent = notes.find((entry) => entry.questionId === question.id);
        if (sent === undefined || !isWaiting(question) || question.sentInMessageId !== undefined)
          return question;
        if ((question.answer?.notes ?? "").trim() !== "") return question;
        changed = true;
        return {
          ...question,
          answer: question.answer
            ? { ...question.answer, notes: sent.note }
            : { chosenOptionIds: [], notes: sent.note, submittedAt: null },
        };
      });
      if (changed) yield* write({ ...current, questions });
    }, lock.withPermit),
    listRead: Effect.fn("ThreadWorkspace.listRead")(function* (input) {
      if (!input.allThreads && input.threadId === undefined)
        return yield* invalid("Choose a thread or allThreads.");
      const ids: ThreadId[] = [];
      if (input.allThreads)
        ids.push(
          ...(yield* storedWorkspaces().pipe(lock.withPermit)).map((stored) => stored.threadId),
        );
      else if (input.threadId !== undefined) ids.push(input.threadId);
      const entries: ThreadListEntry[] = [];
      for (const id of ids) {
        const thread = yield* requireThread(id).pipe(
          Effect.catchIf(
            (e) => e.code === "not_found",
            () => Effect.succeed(null),
          ),
        );
        if (thread === null) continue;
        const workspace = input.savedOnly
          ? yield* load(id, "read_only")
          : yield* enrich(yield* read(id).pipe(lock.withPermit));
        entries.push({
          threadId: id,
          threadTitle: thread.title,
          revision: workspace.revision,
          summaryNotes: workspace.summaryNotes,
          childPreamble: workspace.childPreamble,
          items: workspace.items.filter(
            (item) => input.all || item.state === "open" || item.state === "handed_off",
          ),
        });
      }
      return entries;
    }),
    artifactWrite: Effect.fn("ThreadWorkspace.artifactWrite")(function* (input) {
      const current = yield* read(input.threadId);
      const id = input.id ?? NodeCrypto.randomUUID();
      const old = current.artifacts.find((artifact) => artifact.id === id);
      const questions = yield* Effect.try({
        try: () => (input.format === "markdown" ? parseArtifactQuestions(input.content) : []),
        catch: (cause) => invalid(`Invalid question block: ${cause}`),
      });
      const previous = old?.versions.at(-1);
      const answers = Object.fromEntries(
        questions.flatMap((question) => {
          const answer = previous?.answers[question.id];
          return answer &&
            NodeUtil.isDeepStrictEqual(
              previous?.questions.find((q) => q.id === question.id),
              question,
            )
            ? [[question.id, answer]]
            : [];
        }),
      );
      const version = {
        questions,
        answers,
        version: (old?.versions.at(-1)?.version ?? 0) + 1,
        title: input.title,
        format: input.format,
        content: input.content,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      };
      const artifact = {
        id,
        title: input.title,
        format: input.format,
        versions: [...(old?.versions ?? []), version],
      };
      return yield* commit(
        current,
        {
          ...current,
          artifacts: [...current.artifacts.filter((entry) => entry.id !== id), artifact],
        },
        input.expectedRevision,
      );
    }, lock.withPermit),
    artifactAnswer: Effect.fn("ThreadWorkspace.artifactAnswer")(function* (input) {
      const current = yield* read(input.threadId);
      const artifact = current.artifacts.find((entry) => entry.id === input.id);
      const version = artifact?.versions.at(-1);
      if (!version || version.version !== input.version)
        return yield* invalid("Answer the latest artifact version.");
      const answers = { ...version.answers };
      for (const [id, answer] of Object.entries(input.answers)) {
        const question = version.questions.find((q) => q.id === id);
        if (
          !question ||
          new Set(answer.chosenOptionIds).size !== answer.chosenOptionIds.length ||
          (!question.multiSelect && answer.chosenOptionIds.length > 1) ||
          answer.chosenOptionIds.some(
            (choice) => !question.options.some((option) => option.id === choice),
          )
        )
          return yield* invalid("Answer choices must match the question.");
        answers[id] = { ...answer, submittedAt: null, draftRevision: current.revision + 1 };
      }
      return yield* commit(
        current,
        {
          ...current,
          artifacts: current.artifacts.map((entry) =>
            entry.id !== input.id
              ? entry
              : {
                  ...entry,
                  versions: entry.versions.map((v) =>
                    v.version !== input.version ? v : { ...v, answers },
                  ),
                },
          ),
        },
        input.expectedRevision,
      );
    }, lock.withPermit),
    artifactSubmit: Effect.fn("ThreadWorkspace.artifactSubmit")(function* (input) {
      const current = yield* read(input.threadId);
      if (current.revision !== input.expectedRevision)
        return yield* new ThreadWorkspaceError({
          code: "conflict",
          message: "Read the artifact again before sending answers.",
          currentRevision: current.revision,
        });
      const artifact = current.artifacts.find((entry) => entry.id === input.id);
      const version = artifact?.versions.at(-1);
      if (
        !artifact ||
        !version ||
        version.version !== input.version ||
        !input.questionIds.length ||
        new Set(input.questionIds).size !== input.questionIds.length
      )
        return yield* invalid("Choose questions in the latest artifact version.");
      const records = [];
      const now = DateTime.formatIso(yield* DateTime.now);
      for (const id of input.questionIds) {
        const question = version.questions.find((q) => q.id === id);
        const answer = version.answers[id];
        if (!question || !answer || (!answer.chosenOptionIds.length && !answer.notes.trim()))
          return yield* invalid("Choose an answer or add a note before sending.");
        if (answer.submittedAt !== null) continue;
        const key = NodeCrypto.createHash("sha256")
          .update(
            yield* encodeSnapshot([artifact.id, version.version, question, answer]).pipe(
              Effect.mapError(storage),
            ),
          )
          .digest("hex");
        records.push({
          contextId: ComposerContextId.make(`answer_${key}`),
          kind: "artifact-answer" as const,
          label: sanitizeComposerContextLabel(version.title, "artifact-answer"),
          artifactId: artifact.id,
          questionId: question.id,
          answerRevision: answer.draftRevision ?? 0,
          title: version.title.slice(0, 200),
          version: 1 as const,
          artifactVersion: version.version,
          question: question.prompt,
          choice: question.options
            .filter((option) => answer.chosenOptionIds.includes(option.id))
            .map((option) => option.label)
            .join(", "),
          note: answer.notes,
        });
      }
      if (!records.length) return current;
      yield* sendAnswers(current, records, String(current.revision));
      const answers = { ...version.answers };
      for (const id of input.questionIds)
        answers[id] = { ...answers[id]!, submittedAt: answers[id]?.submittedAt ?? now };
      return yield* commit(
        current,
        {
          ...current,
          artifacts: current.artifacts.map((entry) =>
            entry.id !== artifact.id
              ? entry
              : {
                  ...entry,
                  versions: entry.versions.map((v) =>
                    v.version !== version.version ? v : { ...v, answers },
                  ),
                },
          ),
        },
        input.expectedRevision,
      );
    }, lock.withPermit),
    questionAsk: Effect.fn("ThreadWorkspace.questionAsk")(function* (input) {
      const current = yield* read(input.threadId);
      const now = DateTime.formatIso(yield* DateTime.now);
      const questions = [...current.questions];
      for (const ask of input.questions) {
        const superseded =
          ask.replaces === undefined
            ? undefined
            : yield* findQuestion({ ...current, questions }, ask.replaces);
        // A replacement stays a task, and keeps its target, unless the agent says otherwise.
        const kind = ask.kind ?? superseded?.question.kind;
        if (ask.targetGroupId != null) yield* requireTarget(ask.targetGroupId);
        const targetGroupId =
          ask.targetGroupId === undefined
            ? superseded?.question.targetGroupId
            : (ask.targetGroupId ?? undefined);
        // Questions are never deleted, so a position-based id is never reused in a thread.
        const question: ThreadQuestion = {
          id: `Q${questions.length + 1}`,
          prompt: ask.prompt,
          ...(ask.details === undefined ? {} : { details: ask.details }),
          ...(kind === undefined ? {} : { kind }),
          ...(targetGroupId === undefined ? {} : { targetGroupId }),
          options: [...(kind === "task" ? TASK_OPTIONS : []), ...(ask.options ?? [])].map(
            (option) => ({
              id: option.id,
              label: option.label,
              description: option.description ?? "",
            }),
          ),
          recommendedOptionIds: ask.recommendedOptionIds ?? [],
          // A task has one outcome, so Done and Won't do never go together.
          multiSelect: kind !== "task" && (ask.multiSelect ?? false),
          state: "open",
          createdAt: now,
          closedAt: null,
          answer: null,
          answeredBy: null,
          replacedBy: null,
        };
        if (!artifactQuestionIsConsistent(question))
          return yield* invalid(
            `Option ids and recommendations of "${threadQuestionTitle(ask.prompt)}" must match its options.${kind === "task" ? " A task already has done, done-but and wont-do." : ""}`,
          );
        if (superseded !== undefined) {
          const { index, question: old } = superseded;
          if (!isWaiting(old))
            return yield* invalid(
              `${old.id} is ${old.state}; only an open or deferred question can be replaced.`,
            );
          const {
            discussedInMessageId: _discussed,
            snooze: _snooze,
            wokenAt: _woken,
            ...replaced
          } = old;
          questions[index] = {
            ...replaced,
            state: "replaced",
            closedAt: now,
            replacedBy: question.id,
          };
        }
        questions.push(question);
      }
      return yield* commitQuestions(current, questions);
    }, lock.withPermit),
    designAsk: Effect.fn("ThreadWorkspace.designAsk")(function* (input) {
      const current = yield* read(input.threadId);
      const now = DateTime.formatIso(yield* DateTime.now);
      const questions = [...current.questions];
      for (const choice of input.choices) {
        if (choice.targetGroupId !== undefined) yield* requireTarget(choice.targetGroupId);
        const question: ThreadQuestion = {
          id: `Q${questions.length + 1}`,
          prompt: choice.prompt,
          ...(choice.details === undefined ? {} : { details: choice.details }),
          ...(choice.targetGroupId === undefined ? {} : { targetGroupId: choice.targetGroupId }),
          options: choice.options.map((option) => ({
            id: option.id,
            label: option.title,
            description: option.what ?? "",
          })),
          recommendedOptionIds: choice.options.flatMap((option) =>
            option.recommended === true ? [option.id] : [],
          ),
          multiSelect: choice.multiSelect ?? false,
          visual: {
            options: choice.options.map((option) => ({
              optionId: option.id,
              ...(option.cost === undefined || option.cost === "" ? {} : { cost: option.cost }),
              ...(option.why === undefined || option.why === "" ? {} : { why: option.why }),
              ...(option.marks === undefined || option.marks.length === 0
                ? {}
                : { marks: option.marks }),
              ...(option.mockAttachmentId === undefined
                ? {}
                : { mockAttachmentId: option.mockAttachmentId }),
              ...(option.drawing === undefined ? {} : { drawing: option.drawing }),
            })),
            ...(choice.grid === true ? { grid: true as const } : {}),
            ...(choice.template === undefined ? {} : { template: choice.template }),
          },
          state: "open",
          createdAt: now,
          closedAt: null,
          answer: null,
          answeredBy: null,
          replacedBy: null,
        };
        const problem = designChoiceProblem(choice);
        if (problem !== null) return yield* invalid(problem);
        // Mocks are served by id, so a question may show only pages its own thread published.
        if (
          choice.options.some(
            (option) =>
              option.mockAttachmentId !== undefined &&
              (!attachmentBelongsToThread(option.mockAttachmentId, input.threadId) ||
                parseAttachmentFileExtension(option.mockAttachmentId) !== "html"),
          )
        )
          return yield* invalid("A mock must be an HTML page of this thread.");
        questions.push(question);
      }
      const workspace = yield* commit(current, { ...current, questions }, current.revision);
      return {
        workspace,
        questionIds: questions.slice(current.questions.length).map((question) => question.id),
      };
    }, lock.withPermit),
    questionList: Effect.fn("ThreadWorkspace.questionList")(function* (input) {
      const { questions } = yield* read(input.threadId);
      const listed = input.all === true ? questions : questions.filter(isWaiting);
      return {
        questions: listed.slice(-THREAD_QUESTION_LIST_LIMIT),
        more: Math.max(0, listed.length - THREAD_QUESTION_LIST_LIMIT),
      };
    }, lock.withPermit),
    // Files are replaced atomically, so a read-only load sees one whole saved revision. A full
    // scan, so an answer no read has marked sent yet still reads answered once its turn started.
    readSaved: Effect.fn("ThreadWorkspace.readSaved")(function* (threadId) {
      const stored = yield* load(threadId, "read_only");
      const { brief, questions } = yield* deliverAnswers(stored, "drafts", undefined, "read_only");
      return {
        brief: brief ?? null,
        questions: questions.slice(-THREAD_QUESTION_LIST_LIMIT),
        more: Math.max(0, questions.length - THREAD_QUESTION_LIST_LIMIT),
      };
    }),
    questionGet: Effect.fn("ThreadWorkspace.questionGet")(function* ({ threadId, id }) {
      // A full scan, so an answer whose turn was accepted reads answered before the follower runs.
      const { questions } = yield* read(threadId, "drafts");
      return questions.find((question) => question.id === id);
    }, lock.withPermit),
    questionUpdate: Effect.fn("ThreadWorkspace.questionUpdate")(function* (input, by) {
      if (input.correctionText !== undefined && (by !== "agent" || input.state !== "answered"))
        return yield* invalid(
          "An agent records a correction with question_update and state answered.",
        );
      if (input.state === undefined) return yield* retarget(input);
      // A full scan, so an answer already queued is marked sent before a revision can change.
      const current = yield* read(input.threadId, "drafts");
      let { index, question } = yield* findQuestion(current, input.id);
      const replaceAnswer = (successor: ThreadQuestion) => {
        const questions = [...current.questions, successor];
        questions[index] = { ...question, state: "replaced", replacedBy: successor.id };
        return commitQuestions(current, questions);
      };
      const correctionText = input.correctionText?.trim();
      if (correctionText !== undefined) {
        if (question.kind === "task")
          return yield* invalid(
            "This task answer cannot be corrected in chat. Ask the user to change or reopen the task on its card.",
          );
        const prose = replaceComposerContextReferences(correctionText, () => " ");
        const references = prose.match(/\bQ[0-9]+\b/gi) ?? [];
        if (references.length > 1)
          return yield* invalid(
            "The message names more than one question. Ask the user to correct one card at a time.",
          );
        const explicitTarget = references[0]?.toUpperCase();
        const wording = prose
          .replace(/\bQ[0-9]+\b/i, "")
          .match(/[\p{L}\p{N}]+/gu)
          ?.filter((word) => !/^(for|to)$/i.test(word))
          .join(" ");
        if (!wording || /^(yes|no|ok(?:ay)?|sure|thanks|ack(?:nowledged)?)$/i.test(wording))
          return yield* invalid(
            "The message gives no changed answer. Ask the user what should change before updating the card.",
          );

        const correctionSource = (card: ThreadQuestion) =>
          card.answeredBy === "agent" &&
          card.sentInMessageId === undefined &&
          card.createdAt === card.closedAt
            ? card.settledFromMessageId
            : undefined;
        const sourceOf = (card: ThreadQuestion) =>
          card.answeredBy === "user" ? card.sentInMessageId : correctionSource(card);
        const sameCard = (prior: ThreadQuestion, next: ThreadQuestion) =>
          prior.prompt === next.prompt &&
          prior.details === next.details &&
          prior.kind === next.kind &&
          prior.multiSelect === next.multiSelect &&
          NodeUtil.isDeepStrictEqual(prior.design, next.design) &&
          NodeUtil.isDeepStrictEqual(prior.visual, next.visual) &&
          NodeUtil.isDeepStrictEqual(prior.options, next.options) &&
          NodeUtil.isDeepStrictEqual(prior.recommendedOptionIds, next.recommendedOptionIds);
        const chain = [question];
        let start = index;
        for (let next = question; ;) {
          const prior = current.questions.findIndex(
            (card) => card.replacedBy === next.id && card.answer?.submittedAt != null,
          );
          if (prior === -1) break;
          const card = current.questions[prior]!;
          if (prior >= start || card.state !== "replaced" || !sameCard(card, next))
            return yield* invalid(
              "The recorded answer history is out of order. Leave the card as it is.",
            );
          chain.unshift(card);
          start = prior;
          next = card;
        }
        const root = chain[0]!;
        if (root.answeredBy !== "user")
          return yield* invalid("This card has no submitted answer to correct. Leave it as it is.");

        const useRoot = question === root && explicitTarget === root.id;
        const supplied = question;
        let end = index;
        while (question.state === "replaced") {
          const nextIndex = current.questions.findIndex((card) => card.id === question.replacedBy);
          const next = current.questions[nextIndex];
          if (next === undefined || nextIndex <= end || !sameCard(question, next))
            return yield* invalid(
              "The recorded answer history is out of order. Leave the card as it is.",
            );
          chain.push(next);
          end = nextIndex;
          question = next;
          if (!useRoot) break;
        }
        if (question.state !== "answered")
          return yield* invalid("Use the latest answered card to record another correction.");
        if (
          explicitTarget !== undefined &&
          explicitTarget !== root.id &&
          explicitTarget !== supplied.id &&
          explicitTarget !== question.id
        )
          return yield* invalid(
            "The correction names a different question. Use the ID the user named.",
          );

        const historicalMessages = yield* orchestrator
          .getMessagesById(
            input.threadId,
            chain.flatMap((card) => sourceOf(card) ?? []),
          )
          .pipe(Effect.mapError(storage));
        let previousTime: string | undefined;
        const seen = new Set<MessageId>();
        for (const card of chain) {
          const id = sourceOf(card);
          const message = id === undefined ? undefined : historicalMessages.get(id);
          const time = message && DateTime.formatIso(message.createdAt);
          if (
            id === undefined ||
            message?.role !== "user" ||
            message.threadId !== input.threadId ||
            time === undefined ||
            card.answer?.submittedAt == null ||
            card.closedAt === null ||
            seen.has(id) ||
            time > card.closedAt ||
            (previousTime !== undefined && time < previousTime) ||
            (card.answeredBy === "agent" && time >= card.createdAt)
          )
            return yield* invalid(
              "The submitted answer's source is unavailable or out of order. Leave the card as it is.",
            );
          seen.add(id);
          previousTime = time;
        }

        const prompt = yield* orchestrator
          .getCurrentCorrectionPrompt(input.threadId)
          .pipe(Effect.mapError(storage));
        switch (prompt.kind) {
          case "multiple":
            return yield* invalid(
              "This turn contains more than one user message. Follow the user's request and leave the card as it is. If the work has a goal, note the change there.",
            );
          case "superseded":
            return yield* invalid(
              "There is a newer user message. Wait for its turn before updating the card.",
            );
          case "missing":
            return yield* invalid(
              "This turn has no correction from the user. Wait for a correction they type in chat before updating the card.",
            );
        }
        const source = prompt.id;
        const recordedSource = correctionSource(question);
        const retry = source === recordedSource ? question : undefined;
        if (retry !== undefined) question = chain[chain.length - 2]!;
        if (supplied.state === "replaced" && !useRoot && retry === undefined)
          return yield* invalid("Use the latest answered card to record another correction.");

        index = end;
        const originalSource = sourceOf(question)!;
        const original = historicalMessages.get(originalSource)!;
        if (source === originalSource || prompt.createdAt <= DateTime.formatIso(original.createdAt))
          return yield* invalid(
            "The current message was sent at or before the recorded answer. Wait for a later correction before updating the card.",
          );
        if (prompt.text.trim() !== correctionText)
          return yield* invalid(
            "The quote differs from the user's current message. Pass that message word for word in correctionText.",
          );
        if (
          current.questions.some(
            (card) =>
              card.id !== retry?.id &&
              (card.sentInMessageId === source || card.settledFromMessageId === source),
          )
        ) {
          return yield* invalid(
            "The source message is already recorded on another card. Leave this card as it is.",
          );
        }

        const chosenOptionIds = input.answer?.chosenOptionIds ?? [];
        const notes = input.answer?.notes ?? "";
        if (!notes.trim() || !artifactAnswerFits(question, chosenOptionIds))
          return yield* invalid(
            "Record your interpretation in notes and use only options from the card.",
          );
        const sourceDetails = prompt.attached ? { sourceHasAttachments: true as const } : {};
        if (retry !== undefined) {
          if (retry.settledFromMessageId !== source)
            return yield* invalid("Use the latest answered card to record another correction.");
          if (
            retry.answer?.notes !== notes ||
            retry.answer.chosenOptionIds.length !== chosenOptionIds.length ||
            !chosenOptionIds.every((id) => retry.answer?.chosenOptionIds.includes(id))
          )
            return yield* invalid("A correction retry must keep the recorded notes and options.");
          return {
            ...current,
            correction: { id: retry.id, replaced: question.id, ...sourceDetails },
          };
        }
        const {
          sentInMessageId: _sent,
          settledFromMessageId: _settled,
          correctionSourceHasAttachments: _sourceAttachments,
          userChangedAt: _changed,
          discussedInMessageId: _discussed,
          wokenAt: _woken,
          ...card
        } = withoutSnooze(question);
        const now = DateTime.formatIso(yield* DateTime.now);
        const next: ThreadQuestion = {
          ...card,
          id: `Q${current.questions.length + 1}`,
          createdAt: now,
          closedAt: now,
          answeredBy: "agent",
          replacedBy: null,
          settledFromMessageId: source,
          ...(prompt.attached ? { correctionSourceHasAttachments: true as const } : {}),
          answer: { chosenOptionIds, notes, submittedAt: now },
        };
        const updated = yield* replaceAnswer(next);
        return { ...updated, correction: { id: next.id, replaced: question.id, ...sourceDetails } };
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const hasAnsweredPredecessor = current.questions.some(
        (prior) =>
          prior.replacedBy === question.id &&
          prior.answer?.submittedAt != null &&
          prior.answeredBy !== null,
      );
      const {
        sentInMessageId: _sent,
        settledFromMessageId: _settled,
        correctionSourceHasAttachments: _sourceAttachments,
        userChangedAt: _changed,
        discussedInMessageId: _discussed,
        wokenAt: _woken,
        ...card
      } = withoutSnooze(question);
      let next: ThreadQuestion;
      switch (input.state) {
        case "open": {
          if (
            question.state === "replaced" &&
            (hasAnsweredPredecessor ||
              (question.answer?.submittedAt != null && question.answeredBy !== null))
          )
            return yield* invalid("Use the latest card to reopen this question.");
          if (hasAnsweredPredecessor && question.state === "answered") {
            if (by !== "user")
              return yield* invalid("Only the user can reopen a corrected answer.");
            return yield* replaceAnswer({
              ...card,
              id: `Q${current.questions.length + 1}`,
              state: "open",
              createdAt: now,
              closedAt: null,
              answeredBy: null,
              replacedBy: null,
              answer: null,
              userChangedAt: now,
            });
          }
          if (question.state === "open") return yield* invalid(`${question.id} is already open.`);
          // An answer still on its way stays sent; the question only rejoins the waiting group.
          if (question.state === "deferred" && question.sentInMessageId !== undefined) {
            next = { ...question, state: "open" };
            break;
          }
          const {
            sentInMessageId: _sent,
            settledFromMessageId: _settled,
            correctionSourceHasAttachments: _sourceAttachments,
            ...rest
          } = question;
          next = {
            ...rest,
            state: "open",
            closedAt: null,
            answeredBy: null,
            replacedBy: null,
            // A new revision, so resubmitting the same answer sends a new message.
            answer: question.answer && {
              ...question.answer,
              submittedAt: null,
              draftRevision: current.revision + 1,
            },
          };
          break;
        }
        case "deferred":
          if (question.state !== "open")
            return yield* invalid(
              `${question.id} is ${question.state}; only an open question can be deferred.`,
            );
          if (by !== "user") return yield* invalid("Only the user snoozes a question.");
          next = {
            ...question,
            state: "deferred",
            ...(input.snooze === undefined ? {} : { snooze: snoozeOf(input.snooze, now) }),
          };
          break;
        case "withdrawn":
          if (!isWaiting(question))
            return yield* invalid(`${question.id} is already ${question.state}.`);
          if (by === "agent" && question.state === "deferred")
            return yield* invalid(`${question.id} is snoozed; leave it until it wakes.`);
          next = { ...question, state: "withdrawn", closedAt: now };
          break;
        case "answered": {
          // The user's submit already recorded it; an agent following its instructions after
          // reading that message has nothing left to do.
          if (by === "agent" && question.state === "answered" && question.answeredBy === "user")
            return current;
          if (!isWaiting(question))
            return yield* invalid(`${question.id} is already ${question.state}.`);
          if (by === "user")
            return yield* invalid("Send answers with a message so the agent receives them.");
          if (question.state === "deferred")
            return yield* invalid(`${question.id} is snoozed; leave it until it wakes.`);
          const chosenOptionIds = input.answer?.chosenOptionIds ?? [];
          const notes = input.answer?.notes ?? "";
          if (!chosenOptionIds.length && !notes.trim())
            return yield* invalid(`Record the answer to ${question.id} as you understood it.`);
          if (!artifactAnswerFits(question, chosenOptionIds))
            return yield* invalid(`Answer choices must be options of ${question.id}.`);
          // The question tool acts on the agent's own thread, so this is the agent's current turn.
          // Only the one user message since the question was asked can be the answer's source.
          const settledFromMessageId = yield* orchestrator
            .getCurrentUserMessageId(input.threadId, { soleSince: question.createdAt })
            .pipe(Effect.mapError(storage));
          next = {
            ...question,
            state: "answered",
            closedAt: now,
            answeredBy: "agent",
            answer: { chosenOptionIds, notes, submittedAt: now },
            ...(settledFromMessageId === null ? {} : { settledFromMessageId }),
          };
          break;
        }
      }
      const {
        userChangedAt: _reported,
        discussedInMessageId: previous,
        wokenAt,
        ...stateChanged
      } = input.state === "deferred" ? next : withoutSnooze(next);
      // The agent reopening a snoozed question wakes it. A card keeps its place through a
      // re-snooze and the user's own reopen, and every other change of state ends a wake.
      const keepsPlace =
        input.state === "deferred" || (input.state === "open" && question.state === "deferred");
      const changed =
        by === "agent" && input.state === "open" && question.state === "deferred"
          ? { ...stateChanged, wokenAt: now }
          : keepsPlace && wokenAt !== undefined
            ? { ...stateChanged, wokenAt }
            : stateChanged;
      // The agent reopening the user's answer is answering back, so the answer's message starts
      // a discussion; any other reopening, and every change of the user's own, ends one.
      // A defer keeps a discussion; an answer or withdrawal closes the question and ends it.
      const discussed =
        input.state === "deferred"
          ? previous
          : input.state === "open" &&
              by === "agent" &&
              question.state === "answered" &&
              question.answeredBy === "user"
            ? question.sentInMessageId
            : undefined;
      const questions = [...current.questions];
      // A new draft revision keeps a comment still queued from matching again; a sent answer keeps
      // its revision.
      const kept =
        by === "user" || discussed === undefined
          ? by === "user" && changed.answer && changed.sentInMessageId === undefined
            ? { ...changed, answer: { ...changed.answer, draftRevision: current.revision + 1 } }
            : changed
          : { ...changed, discussedInMessageId: discussed };
      questions[index] = by === "user" ? { ...kept, userChangedAt: now } : kept;
      return yield* commitQuestions(current, questions);
    }, lock.withPermit),
    questionDraft: Effect.fn("ThreadWorkspace.questionDraft")(function* (input) {
      // A full scan, so a message accepted before the follower marked it still blocks the edit.
      const current = yield* read(input.threadId, "drafts");
      const questions = [...current.questions];
      for (const [id, answer] of Object.entries(input.answers)) {
        const { index, question } = yield* findQuestion(current, id);
        if (!threadQuestionAnswerable(question))
          return yield* invalid(`${id} is ${question.state}; reopen it to answer.`);
        if (question.sentInMessageId !== undefined)
          return yield* invalid(
            `${id} was sent with a message; edit or cancel that message to change it.`,
          );
        if (!artifactAnswerFits(question, answer.chosenOptionIds))
          return yield* invalid(`Answer choices must be options of ${id}.`);
        // A new draft ends the discussion it followed.
        const { discussedInMessageId: _discussed, ...rest } = question;
        questions[index] = {
          ...rest,
          answer: { ...answer, submittedAt: null, draftRevision: current.revision + 1 },
        };
      }
      return yield* commitQuestions(current, questions);
    }, lock.withPermit),
    wakeSnoozedQuestions: Effect.fn("ThreadWorkspace.wakeSnoozedQuestions")(function* (threadId) {
      const current = yield* read(threadId);
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const runs = hasTurnSnooze(current.questions)
        ? (yield* orchestrator.getThreadRecords(threadId, ["runs"]).pipe(Effect.mapError(storage)))
            .runs
        : [];
      const due = dueSnoozedQuestionIds(current.questions, runs, nowMs);
      if (due.size === 0) return [];
      yield* commitQuestions(
        current,
        current.questions.map((question) =>
          due.has(question.id) ? wokenQuestion(question, DateTime.formatIso(now)) : question,
        ),
      );
      return [...due];
    }, lock.withPermit),
    timedSnoozeWakes: storedWorkspaces("skip").pipe(
      Effect.flatMap((stored) =>
        Effect.forEach(
          stored.filter((entry) => entry.hasWaitingSources),
          ({ threadId }) =>
            timedSnoozeWake(threadId).pipe(
              Effect.map((atMs) => (atMs === null ? [] : [{ threadId, atMs }])),
              Effect.catch((cause) =>
                Effect.logWarning("Skipped a thread workspace's snoozes.", {
                  threadId,
                  cause,
                }).pipe(Effect.as([])),
              ),
            ),
        ),
      ),
      Effect.map((entries) => entries.flat()),
      Effect.withSpan("ThreadWorkspace.timedSnoozeWakes"),
    ),
    timedSnoozeWake,
    artifactRead: Effect.fn("ThreadWorkspace.artifactRead")(function* (input, options) {
      if (options?.readOnly) yield* requireThread(input.threadId);
      const workspace = yield* options?.readOnly
        ? load(input.threadId, "read_only")
        : read(input.threadId);
      const artifact = workspace.artifacts.find((entry) => entry.id === input.id);
      const version =
        input.version === undefined
          ? artifact?.versions.at(-1)
          : artifact?.versions.find((entry) => entry.version === input.version);
      if (!version)
        return yield* new ThreadWorkspaceError({
          code: "not_found",
          message: "Artifact version not found.",
        });
      return {
        ...version,
        answers: Object.fromEntries(
          Object.entries(version.answers).filter(([, answer]) => answer.submittedAt !== null),
        ),
      };
    }, lock.withPermit),
    waitingItems: Effect.fn("ThreadWorkspace.waitingItems")(
      function* (threadId) {
        const workspace = yield* read(threadId, "drafts");
        const refs = withTaskRefs(workspace);
        const numbered = refs === workspace ? workspace : yield* write(refs);
        const items = [...questionWaitingItems(numbered), ...taskWaitingItems(numbered)];
        const flags =
          workspace.flags === undefined ? {} : { flags: threadFlagWaitingRows(workspace.flags) };
        if (workspace.asksRevision === undefined) return { items, ...flags };
        const answers = (workspace.asks ?? []).flatMap((ask): TrackedAnswerWaitingRow[] =>
          ask.state === "closed" || ask.state === "withdrawn"
            ? []
            : [
                {
                  ref: ask.id,
                  title: threadQuestionTitle(ask.question),
                  state: ask.state,
                  since: ask.answers.at(-1)?.answeredAt ?? ask.createdAt,
                },
              ],
        );
        return { items, answers, answersRevision: workspace.asksRevision, ...flags };
      },
      lock.withPermit,
      // A deleted thread waits on nobody.
      Effect.catchIf(
        (error) => error.code === "not_found",
        () => Effect.succeed({ items: [] }),
      ),
    ),
    withTrackedAnswers: (threadId, stream) =>
      Stream.suspend(() => {
        let sawSnapshot = false;
        let revision: number | undefined;
        const readAsks = load(threadId).pipe(
          lock.withPermit,
          Effect.map((workspace) => workspace.asks ?? []),
          Effect.catch((error) =>
            Effect.logWarning("Could not read tracked answers.", { threadId, error }).pipe(
              Effect.as(undefined),
            ),
          ),
        );
        return stream.pipe(
          Stream.mapEffect(
            Effect.fnUntraced(function* (item) {
              if (item.kind === "snapshot") {
                sawSnapshot = true;
                revision = item.projection.thread.trackedAnswersRevision;
                const trackedAsks = yield* readAsks;
                return trackedAsks === undefined
                  ? item
                  : {
                      ...item,
                      projection: {
                        ...item.projection,
                        thread: { ...item.projection.thread, trackedAsks },
                      },
                    };
              }
              if (item.kind === "synchronized" && !sawSnapshot) {
                const trackedAsks = yield* readAsks;
                return trackedAsks === undefined ? item : { ...item, trackedAsks };
              }
              if (
                item.kind === "event" &&
                item.event.type === "thread.tags-updated" &&
                item.event.payload.trackedAnswersRevision !== revision
              ) {
                revision = item.event.payload.trackedAnswersRevision;
                const trackedAsks = yield* readAsks;
                return trackedAsks === undefined
                  ? item
                  : {
                      ...item,
                      event: { ...item.event, payload: { ...item.event.payload, trackedAsks } },
                    };
              }
              return item;
            }),
          ),
        );
      }),
    waitingThreads: storedWorkspaces("skip").pipe(
      Effect.map((stored) =>
        stored.filter((entry) => entry.hasWaitingSources).map((entry) => entry.threadId),
      ),
      Effect.withSpan("ThreadWorkspace.waitingThreads"),
    ),
    changes: Stream.fromPubSub(written),
    followQuestionDeliveries: Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      Effect.gen(function* () {
        if (event.type === "message.updated") {
          if (event.payload.role !== "user") return;
          if (event.payload.context?.trackedAsk || event.payload.context?.discussAnswers?.length)
            yield* recordTrackedMessages(event.threadId, [event.payload], false);
          // A provider's acceptance can arrive alone, as its turn record, and it is what clears
          // a sent comment's note and closes a sent answer.
        } else if (event.type === "run.updated") {
          yield* recordTrackedRunRemoval(event.threadId, event.payload);
        } else if (event.type !== "provider-turn.updated") return;
        const carriesAnswer =
          event.type === "message.updated" &&
          (event.payload.context?.records.some(
            (record) =>
              record.kind === "artifact-answer" &&
              "artifactId" in record &&
              (record.artifactId === THREAD_QUESTIONS_ARTIFACT_ID ||
                record.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID),
          ) ??
            false);
        if (!carriesAnswer) {
          // A start, cancel or edit only matters to an answer or comment already sent, which
          // only a waiting question can have.
          const { thread } = yield* orchestrator.getThreadRecords(event.threadId, []);
          if (
            !(thread.waiting ?? []).some(
              (item) => item.kind === "question" && item.state !== "dismissed",
            )
          )
            return;
        }
        yield* read(event.threadId, "drafts").pipe(lock.withPermit);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not follow a question answer's delivery.", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Question delivery event stream failed.", { cause }),
      ),
      Effect.withSpan("ThreadWorkspace.followQuestionDeliveries"),
    ),
    artifactList: Effect.fn("ThreadWorkspace.artifactList")(function* (input, options) {
      if (options?.readOnly) yield* requireThread(input.threadId);
      const workspace = yield* options?.readOnly
        ? load(input.threadId, "read_only")
        : read(input.threadId);
      return workspace.artifacts.flatMap((artifact) => {
        const latest = artifact.versions.at(-1);
        return latest
          ? [
              {
                id: artifact.id,
                title: latest.title,
                format: latest.format,
                version: latest.version,
                createdAt: latest.createdAt,
                unansweredQuestions: latest.questions.filter(
                  (q) => !latest.answers[q.id]?.submittedAt,
                ).length,
              },
            ]
          : [];
      });
    }, lock.withPermit),
  });
  const wall = makeReads({
    getHome: (threadId) => Effect.mapError(projections.getThreadHome(threadId), storage),
    hasProfiles: Effect.mapError(projections.hasProfiles, storage),
    elsewhere: () => Effect.die("Its lists read thread by thread."),
    notFound: () => new ThreadWorkspaceError({ code: "not_found", message: "Thread unavailable." }),
  });
  return wall.declareStore(store, {
    checksItself: {
      "reads each thread through the wall first": ["listRead", "asksRead", "userTurnAges"],
    },
    forServer: ["timedSnoozeWakes", "waitingThreads"],
    ofNobody: ["changes", "followQuestionDeliveries"],
  });
});
export const layer = Layer.effect(ThreadWorkspace, make);
export const layerTest = Layer.mock(ThreadWorkspace)({
  get: ({ threadId }) => Effect.succeed(emptyWorkspace(threadId)),
  readBrief: () => Effect.succeed(null),
});
