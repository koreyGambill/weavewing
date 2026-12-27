import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ArtifactQuestion, ArtifactAnswer } from "./artifactQuestions.ts";
import {
  IsoDateTime,
  MessageId,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { GroupId } from "./groups.ts";
import { ThreadFlag } from "./threadFlags.ts";
import { TrackedAsk } from "./trackedAnswers.ts";

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const TicketData = Schema.Struct({
  key: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  stage: TrimmedNonEmptyString,
  url: Schema.String,
  terminal: Schema.optional(Schema.Boolean),
  workflow: Schema.optional(
    Schema.Array(
      Schema.Struct({
        stage: TrimmedNonEmptyString,
        done: Schema.Boolean,
        evidence: Schema.optional(Schema.String),
      }),
    ),
  ),
});
export type TicketData = typeof TicketData.Type;
export const ListLink = Schema.Struct({
  type: Schema.Literals(["ticket", "thread", "pr", "artifact", "url"]),
  target: TrimmedNonEmptyString,
});
export const ListLinkState = Schema.Struct({
  ...ListLink.fields,
  state: Schema.Literals(["open", "closed", "needs_review", "unknown"]),
  label: Schema.String,
  title: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
});
export const LIST_MAX_DEPTH = 3;
export const ListItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString.check(Schema.isPattern(/^[^\r\n]+$/)),
  state: Schema.Literals(["open", "done", "dropped", "handed_off"]),
  owner: Schema.Literals(["agent", "you"]),
  createdAt: IsoDateTime,
  doneAt: Schema.NullOr(IsoDateTime),
  details: Schema.String,
  parentId: Schema.NullOr(TrimmedNonEmptyString).annotate({
    description:
      "Parent item ID, or null for a root. Three levels: root, child, grandchild. No cycles.",
  }),
  links: Schema.Array(ListLink),
  linkStates: Schema.optional(Schema.Array(ListLinkState)),
  /** A user task's number in its thread, T1, T2, ...; never given out again. */
  ref: Schema.optional(TrimmedNonEmptyString),
  /** Who closed a user task: the user directly, or the agent from the user's message. */
  settledBy: Schema.optional(Schema.Literals(["user", "agent"])),
  /** The user message an agent closed a user task from. */
  settledFromMessageId: Schema.optional(MessageId),
  /** The user message that took a user task into chat; cleared once the user changes the task. */
  discussedInMessageId: Schema.optional(MessageId),
  /** On a closed user task, the user's words the agent recorded or why it was dropped. */
  note: Schema.optional(Schema.String),
  /** When the user last closed or reopened a user task; cleared once the agent changes it. */
  userChangedAt: Schema.optional(IsoDateTime),
});
export type ListItem = typeof ListItem.Type;
export const LIST_ITEM_NOTE_MAX_LENGTH = 500;
/** The most user tasks one list write may file, so every one of them gets its card. */
export const LIST_FILED_TASKS_LIMIT = 100;
export const ThreadArtifactVersion = Schema.Struct({
  questions: Schema.Array(ArtifactQuestion),
  answers: Schema.Record(Schema.String, ArtifactAnswer),
  version: Revision,
  title: TrimmedNonEmptyString,
  format: Schema.Literals(["markdown", "html"]),
  content: Schema.String,
  createdAt: IsoDateTime,
});
export type ThreadArtifactVersion = typeof ThreadArtifactVersion.Type;

/**
 * An HTML artifact as a self-contained document. Its policy blocks scripts, frames and every
 * network or file fetch, allowing only inline styles and data: images and fonts, so the
 * artifact shows exactly what it holds. Viewers still disable scripts and navigation themselves.
 */
export function artifactHtmlDocument(
  content: string,
  colorScheme: "light" | "dark" | "light dark",
  options?: { readonly stylesheet?: string; readonly allowEmbeddedFonts?: boolean },
): string {
  const fonts = options?.allowEmbeddedFonts === false ? "'none'" : "data:";
  const policy = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src ${fonts}; form-action 'none'; base-uri 'none'`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{color-scheme:${colorScheme};background:Canvas}body{font:14px system-ui;color:CanvasText;margin:16px}${options?.stylesheet ?? ""}</style></head><body>${content}</body></html>`;
}
export const ThreadArtifact = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  format: ThreadArtifactVersion.fields.format,
  versions: Schema.Array(ThreadArtifactVersion),
});
export type ThreadArtifact = typeof ThreadArtifact.Type;
export const ThreadArtifactMetadata = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  format: ThreadArtifactVersion.fields.format,
  version: Revision,
  createdAt: IsoDateTime,
  unansweredQuestions: Revision,
});
/** Deferred questions stay visible but no longer count as waiting on the user. */
export const ThreadQuestionState = Schema.Literals([
  "open",
  "deferred",
  "answered",
  "withdrawn",
  "replaced",
]);
export type ThreadQuestionState = typeof ThreadQuestionState.Type;
/** A question an agent raised without stopping its turn. `id` is server-assigned: Q1, Q2, ... */
/** A task is work only the user can do, asked as a question with the task answer options. */
export const ThreadQuestionKind = Schema.Literals(["task"]);
/**
 * What a design choice adds to one option. The option's label is its title and its description
 * says what it is, so a client that knows nothing of design choices still shows a plain question.
 */
export const ThreadDesignOption = Schema.Struct({
  optionId: TrimmedNonEmptyString,
  cost: Schema.optional(Schema.String),
  why: Schema.optional(Schema.String),
  /** Short labels shown on the option, such as "current"; a recommendation is `recommendedOptionIds`. */
  marks: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /** A sandboxed HTML page in the question's own thread, published like an `html_render` page. */
  mockAttachmentId: Schema.optional(TrimmedNonEmptyString),
  /** A grid option's SVG drawing, or what fills the question's `template`. */
  drawing: Schema.optional(Schema.String),
});
export type ThreadDesignOption = typeof ThreadDesignOption.Type;
/**
 * Marks a question as one choice of a design group; see `ThreadDesignGroup`. Only questions asked
 * before visual questions carry it; `design_ask` now writes `visual` instead.
 */
export const ThreadQuestionDesign = Schema.Struct({
  groupId: TrimmedNonEmptyString,
  options: Schema.Array(ThreadDesignOption),
});
export type ThreadQuestionDesign = typeof ThreadQuestionDesign.Type;
/**
 * Makes a question a visual question: its options show as picture tiles. It is a field of its own,
 * not `design` without a group, so a client that predates it decodes the question and shows it as
 * a plain one.
 */
export const ThreadQuestionVisual = Schema.Struct({
  options: Schema.Array(ThreadDesignOption),
  /** Small tiles in pages, each an option's `drawing`, for a pick among many small items. */
  grid: Schema.optional(Schema.Literal(true)),
  /** The SVG every grid option's drawing fills, at its `{{mock}}`. */
  template: Schema.optional(Schema.String),
});
export type ThreadQuestionVisual = typeof ThreadQuestionVisual.Type;
/**
 * Choices an agent asked together about one design, each an ordinary question that names the
 * group. `id` is server-assigned: G1, G2, ... per thread, never reused. Kept so stored groups still
 * show; nothing creates one now.
 */
export const ThreadDesignGroup = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  /** What is being designed and where it fits, in Markdown. */
  summary: Schema.String,
  createdAt: IsoDateTime,
});
export type ThreadDesignGroup = typeof ThreadDesignGroup.Type;
/** The most turns a snooze can wait for. */
export const THREAD_QUESTION_SNOOZE_MAX_TURNS = 99;
/** The longest note the user can leave the agent on a snooze. */
export const THREAD_QUESTION_SNOOZE_NOTE_MAX_LENGTH = 280;
/**
 * When a snoozed question comes back: `reopened` only when the user reopens it, `turns` after that
 * many more of the thread's turns complete, `time` at or after `at`, and `needed` when the agent
 * reopens it because its work cannot go on without the answer.
 */
export const ThreadQuestionSnoozeWake = Schema.Union([
  Schema.Struct({ until: Schema.Literal("reopened") }),
  Schema.Struct({
    until: Schema.Literal("turns"),
    turns: PositiveInt.check(Schema.isLessThanOrEqualTo(THREAD_QUESTION_SNOOZE_MAX_TURNS)),
  }),
  Schema.Struct({ until: Schema.Literal("time"), at: IsoDateTime }),
  Schema.Struct({ until: Schema.Literal("needed") }),
]);
export type ThreadQuestionSnoozeWake = typeof ThreadQuestionSnoozeWake.Type;
const ThreadQuestionSnoozeNote = Schema.String.check(
  Schema.isMaxLength(THREAD_QUESTION_SNOOZE_NOTE_MAX_LENGTH),
);
/** What the user asked for when they snoozed a deferred question. */
export const ThreadQuestionSnooze = Schema.Struct({
  wake: ThreadQuestionSnoozeWake,
  /** The user's line telling the agent when to bring it back. */
  note: Schema.optional(ThreadQuestionSnoozeNote),
  /** When the user snoozed it; turns count from here. */
  since: IsoDateTime,
});
export type ThreadQuestionSnooze = typeof ThreadQuestionSnooze.Type;
/**
 * How many more of the thread's turns a turns snooze waits for: its count less the turns completed
 * after it was set, never below zero. Null for any other snooze.
 */
export const threadQuestionSnoozeTurnsLeft = (
  snooze: ThreadQuestionSnooze,
  runs: ReadonlyArray<{
    readonly status: string;
    readonly completedAt: DateTime.Utc | null;
  }>,
): number | null => {
  if (snooze.wake.until !== "turns") return null;
  const since = Date.parse(snooze.since);
  const completed = runs.filter(
    (run) =>
      run.status === "completed" &&
      run.completedAt !== null &&
      DateTime.toEpochMillis(run.completedAt) > since,
  ).length;
  return Math.max(0, snooze.wake.turns - completed);
};
export const ThreadQuestion = Schema.Struct({
  ...ArtifactQuestion.fields,
  kind: Schema.optional(ThreadQuestionKind),
  design: Schema.optional(ThreadQuestionDesign),
  visual: Schema.optional(ThreadQuestionVisual),
  /**
   * The initiative or goal the asker said this question falls under, unrelated to design groups.
   * Checked when set and kept as stored afterwards, so it may name a group since closed or gone.
   */
  targetGroupId: Schema.optional(GroupId),
  state: ThreadQuestionState,
  createdAt: IsoDateTime,
  closedAt: Schema.NullOr(IsoDateTime),
  /** A draft while `submittedAt` is null; for an agent-recorded answer, what the agent understood. */
  answer: Schema.NullOr(ArtifactAnswer),
  answeredBy: Schema.NullOr(Schema.Literals(["user", "agent"])),
  replacedBy: Schema.NullOr(TrimmedNonEmptyString),
  /** When the user last deferred, withdrew or reopened it; cleared once the agent changes it. */
  userChangedAt: Schema.optional(IsoDateTime),
  /**
   * The user message carrying this answer. While the question is open or deferred, that message
   * waits for a turn that has not started; once answered by the user, the agent received it.
   */
  sentInMessageId: Schema.optional(MessageId),
  /**
   * The user message carrying the user's latest comment on this question, while that message's
   * turn is queued or started, or the answer the agent reopened to reply to. Cleared once the user
   * changes the draft or the question's state, or the agent replaces it.
   */
  discussedInMessageId: Schema.optional(MessageId),
  /** The user message an agent recorded this answer from; cleared when the question reopens. */
  settledFromMessageId: Schema.optional(MessageId),
  /** The source of a recorded correction also carried attachments or composer context. */
  correctionSourceHasAttachments: Schema.optionalKey(Schema.Literal(true)),
  /**
   * How a deferred question the user snoozed comes back. Absent on a plain deferral, which waits
   * for the user to reopen it; a client that does not know it shows a deferred question.
   */
  snooze: Schema.optional(ThreadQuestionSnooze),
  /**
   * When it last came back from a snooze on its own or by the agent reopening it, so clients can
   * show it where the reader is. Cleared by any other change of state; the user's own reopen
   * leaves it unset so the card they clicked stays put.
   */
  wokenAt: Schema.optional(IsoDateTime),
});
export type ThreadQuestion = typeof ThreadQuestion.Type;

export interface QuestionCorrectionChain {
  readonly latest: ThreadQuestion;
  readonly prior: readonly ThreadQuestion[];
}

/** Index every version by its ID so callers can keep the original anchor and act on the latest. */
export function questionCorrectionChains(
  questions: readonly ThreadQuestion[],
): ReadonlyMap<string, QuestionCorrectionChain> {
  const byId = new Map(questions.map((question) => [question.id, question]));
  const outgoing = new Map<string, ThreadQuestion>();
  const incoming = new Map<string, number>();
  for (const question of questions) {
    if (
      question.state !== "replaced" ||
      question.answer?.submittedAt == null ||
      question.answeredBy === null ||
      question.replacedBy === null
    )
      continue;
    const next = byId.get(question.replacedBy);
    if (next === undefined || next.prompt !== question.prompt || next.id === question.id) continue;
    outgoing.set(question.id, next);
    incoming.set(next.id, (incoming.get(next.id) ?? 0) + 1);
  }

  const chains = new Map<string, QuestionCorrectionChain>();
  for (const root of questions) {
    if (incoming.has(root.id) || !outgoing.has(root.id)) continue;
    const prior: ThreadQuestion[] = [];
    let latest = root;
    let next = outgoing.get(root.id);
    while (next !== undefined && incoming.get(next.id) === 1) {
      prior.push(latest);
      latest = next;
      next = outgoing.get(latest.id);
    }
    if (prior.length === 0 || next !== undefined) continue;
    const chain = { latest, prior };
    for (const question of [...prior, latest]) chains.set(question.id, chain);
  }
  return chains;
}

/** A note the user sent about a question with a message, from its Discuss reference or comment. */
export const ThreadQuestionSentNote = Schema.Struct({
  questionId: TrimmedNonEmptyString,
  messageId: MessageId,
  note: Schema.String,
  sentAt: IsoDateTime,
  /** `received` once a provider accepted the message's turn; `unsent` once its run ended first. */
  delivery: Schema.Literals(["sent", "received", "unsent"]),
});
export type ThreadQuestionSentNote = typeof ThreadQuestionSentNote.Type;
export const THREAD_BRIEF_MAX_LENGTH = 8_000;
/**
 * What a brief refresh writes and reconciles. Every request to refresh the brief (the tool
 * description, the upkeep reminder, the automation template and the editor's Refresh) carries it,
 * so the four cannot drift apart.
 */
export const THREAD_BRIEF_GUIDANCE =
  "Write the current state, not a log. Keep inline every fact the next session needs to act, with its reason: the objective, the user's current corrections, decisions and rejected options, constraints, status (what landed versus what is installed or deployed), blockers and the next action. End with a short map of the sources, each with its version and what it answers, and flag any you could not read or that is out of date. Reconcile affected tickets, goals, artifacts and documents you may edit. Keep durable agent progress in goals and use legacy checklist entries as evidence. Preserve the user's edits. After saving, check that the save succeeded.";
/** The prompt of the Refresh thread brief automation template. */
export const THREAD_BRIEF_TEMPLATE_PROMPT = `Context crossed 80%. Refresh the historical thread brief before compaction. Use thread_brief_read, then save with thread_brief_write using the saved brief revision as expectedRevision (0 if absent). ${THREAD_BRIEF_GUIDANCE} If the revision changed, read again and reconcile the edits before saving.`;
// Automations saved from an earlier release keep that release's template text.
const EARLIER_THREAD_BRIEF_TEMPLATE_PROMPTS = [
  "Context crossed 80%. Refresh the historical thread brief before compaction. Use thread_brief_read, then save with thread_brief_write using the saved brief revision as expectedRevision (0 if absent). Include relevant constraints and sources, decisions and reasons, rejected options, ideas, next steps, and evidence. Preserve newer information. If the revision changed, read again and reconcile the edits before saving.",
];
/**
 * Whether an automation prompt is the Refresh thread brief template as shipped, unedited. Only
 * such a prompt does nothing beyond refreshing the brief, so only it may be skipped as redundant.
 */
export const isThreadBriefTemplatePrompt = (prompt: string) => {
  const trimmed = prompt.trim();
  return (
    trimmed === THREAD_BRIEF_TEMPLATE_PROMPT ||
    EARLIER_THREAD_BRIEF_TEMPLATE_PROMPTS.includes(trimmed)
  );
};
const BriefText = Schema.String.check(Schema.isMaxLength(THREAD_BRIEF_MAX_LENGTH));
export const ThreadBrief = Schema.Struct({
  text: BriefText,
  revision: PositiveInt,
  author: Schema.Literals(["user", "agent"]),
  updatedAt: IsoDateTime,
  sourceThreadId: ThreadId,
  sourceRunId: Schema.NullOr(RunId),
  sourceRunAt: Schema.NullOr(IsoDateTime),
});
export type ThreadBrief = typeof ThreadBrief.Type;
export const ThreadWorkspace = Schema.Struct({
  threadId: ThreadId,
  revision: Revision,
  items: Schema.Array(ListItem),
  artifacts: Schema.Array(ThreadArtifact),
  questions: Schema.Array(ThreadQuestion).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  designGroups: Schema.optional(Schema.Array(ThreadDesignGroup)),
  summaryNotes: Schema.String,
  brief: Schema.optionalKey(ThreadBrief),
  /** Computed on read against the latest completed runs. */
  briefHasNewerRun: Schema.optionalKey(Schema.Boolean),
  briefSourceRunId: Schema.optionalKey(RunId),
  childPreamble: Schema.String,
  updatedAt: Schema.NullOr(IsoDateTime),
  /** The highest task number given out, so a task removed from the list never lends its number. */
  lastTaskRef: Schema.optional(Revision),
  asks: Schema.optional(Schema.Array(TrackedAsk)),
  lastAskRef: Schema.optional(Revision),
  asksRevision: Schema.optional(Revision),
  flags: Schema.optional(Schema.Array(ThreadFlag)),
  /** The highest flag number given out, so a removed flag never lends its number. */
  lastFlagRef: Schema.optional(Revision),
  /** Read from the thread's messages when the workspace is fetched; never stored. */
  sentNotes: Schema.optional(Schema.Array(ThreadQuestionSentNote)),
});
export type ThreadWorkspace = typeof ThreadWorkspace.Type;
export const ThreadWorkspaceGetInput = Schema.Struct({
  threadId: ThreadId,
  includeBriefSource: Schema.optionalKey(Schema.Boolean),
  /**
   * Reads the brief and its freshness without waiting on other workspace reads or writes. Every
   * other field is returned as saved, so questions carry no sent notes. A full read adds
   * the titles of tickets this server remembers, with the state `unknown`; `threadWorkspace.listRead`
   * looks the states up.
   */
  briefOnly: Schema.optionalKey(Schema.Boolean),
});
export type ThreadWorkspaceGetInput = typeof ThreadWorkspaceGetInput.Type;
export const ListItemChange = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  text: Schema.optional(ListItem.fields.text),
  state: Schema.optional(ListItem.fields.state),
  owner: Schema.optional(ListItem.fields.owner),
  details: Schema.optional(Schema.String),
  parentId: Schema.optional(ListItem.fields.parentId),
  links: Schema.optional(ListItem.fields.links),
  /** Closes a user task from the user's message in this turn; the server checks that message. */
  settledFromUser: Schema.optional(Schema.Boolean),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(LIST_ITEM_NOTE_MAX_LENGTH))),
});
export const ThreadBriefUpdateInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Revision,
  text: BriefText,
  sourceRunId: Schema.optionalKey(RunId),
});
export type ThreadBriefUpdateInput = typeof ThreadBriefUpdateInput.Type;
export const ThreadListUpdateInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Revision,
  changes: Schema.Array(ListItemChange),
  order: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  summaryNotes: Schema.optional(Schema.String),
  childPreamble: Schema.optional(Schema.String),
});
export type ThreadListUpdateInput = typeof ThreadListUpdateInput.Type;
export const ThreadListRewriteInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Revision,
  items: Schema.Array(ListItemChange),
});
export type ThreadListRewriteInput = typeof ThreadListRewriteInput.Type;
export const ThreadListReadInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  allThreads: Schema.optional(Schema.Boolean),
  all: Schema.optional(Schema.Boolean),
  /**
   * Returns items as saved, without looking up linked tickets and lanes, so their `linkStates` are
   * absent. Servers that predate this option ignore it and return live link states.
   */
  savedOnly: Schema.optional(Schema.Boolean),
});
export type ThreadListReadInput = typeof ThreadListReadInput.Type;
export const ThreadListEntry = Schema.Struct({
  threadId: ThreadId,
  threadTitle: Schema.String,
  revision: Revision,
  items: Schema.Array(ListItem),
  summaryNotes: Schema.String,
  childPreamble: Schema.String,
});
export type ThreadListEntry = typeof ThreadListEntry.Type;
export const ThreadArtifactWriteInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Revision,
  id: Schema.optional(TrimmedNonEmptyString),
  title: TrimmedNonEmptyString,
  format: ThreadArtifactVersion.fields.format,
  content: Schema.String,
});
export type ThreadArtifactWriteInput = typeof ThreadArtifactWriteInput.Type;
export const ThreadArtifactReadInput = Schema.Struct({
  threadId: ThreadId,
  id: TrimmedNonEmptyString,
  version: Schema.optional(Revision),
});
export type ThreadArtifactReadInput = typeof ThreadArtifactReadInput.Type;
export class ThreadWorkspaceError extends Schema.TaggedError<ThreadWorkspaceError>()(
  "ThreadWorkspaceError",
  {
    code: Schema.Literals(["not_found", "invalid", "conflict", "storage", "thread"]),
    message: Schema.String,
    currentRevision: Schema.optional(Revision),
    operation: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const ThreadArtifactAnswerInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Revision,
  id: TrimmedNonEmptyString,
  version: Revision,
  answers: Schema.Record(Schema.String, ArtifactAnswer),
});
export type ThreadArtifactAnswerInput = typeof ThreadArtifactAnswerInput.Type;
export const ThreadArtifactSubmitInput = Schema.Struct({
  threadId: ThreadId,
  expectedRevision: Revision,
  id: TrimmedNonEmptyString,
  version: Revision,
  questionIds: Schema.Array(TrimmedNonEmptyString),
});
export type ThreadArtifactSubmitInput = typeof ThreadArtifactSubmitInput.Type;

const QUESTION_TARGET_DESCRIPTION =
  "Id of the open arc or goal this falls under, only when known. A replacement keeps it; null clears.";
export const ThreadQuestionAskInput = Schema.Struct({
  threadId: ThreadId,
  questions: Schema.Array(
    Schema.Struct({
      prompt: ArtifactQuestion.fields.prompt,
      details: ArtifactQuestion.fields.details,
      options: Schema.optional(
        Schema.Array(
          Schema.Struct({
            id: TrimmedNonEmptyString,
            label: TrimmedNonEmptyString,
            description: Schema.optional(Schema.String),
          }),
        ),
      ),
      recommendedOptionIds: Schema.optional(
        ArtifactQuestion.fields.recommendedOptionIds.annotate({
          description: "Your pick; the user sees a badge, so keep labels plain.",
        }),
      ),
      multiSelect: Schema.optional(ArtifactQuestion.fields.multiSelect),
      kind: Schema.optional(
        ThreadQuestionKind.annotate({
          description: "task: work only the user can do. Weave adds its answers.",
        }),
      ),
      replaces: Schema.optional(TrimmedNonEmptyString),
      targetGroupId: Schema.optional(
        Schema.NullOr(GroupId).annotate({
          description: QUESTION_TARGET_DESCRIPTION,
        }),
      ),
    }),
  ).check(Schema.isMinLength(1)),
});
export type ThreadQuestionAskInput = typeof ThreadQuestionAskInput.Type;
const DESIGN_ASK_MAX_CHOICES = 8;
/** The technical ceiling on one question's options; a question that is not a grid takes six. */
export const DESIGN_ASK_MAX_OPTIONS = 200;
export const DESIGN_ASK_MAX_TILE_OPTIONS = 6;
/** The longest grid drawing, its template, and all of one grid question's drawings together. */
export const DESIGN_GRID_MAX_DRAWING_LENGTH = 2_000;
export const DESIGN_GRID_MAX_TEMPLATE_LENGTH = 4_000;
export const DESIGN_GRID_MAX_DRAWINGS_LENGTH = 100_000;
/** Where a grid option's mock goes in its question's template. */
export const DESIGN_GRID_TEMPLATE_SLOT = "{{mock}}";
/** A grid option's whole SVG: its drawing in its question's template, or the drawing alone. */
export const designGridSvg = (template: string | undefined, drawing: string): string =>
  template === undefined ? drawing : template.replace(DESIGN_GRID_TEMPLATE_SLOT, () => drawing);
const DESIGN_ASK_MAX_MOCK_LENGTH = 200_000;
const DesignText = (max: number) => Schema.String.check(Schema.isMaxLength(max));
export const ThreadDesignAskInput = Schema.Struct({
  threadId: ThreadId,
  css: Schema.optional(DesignText(50_000).annotate({ description: "Shared by every mock." })),
  choices: Schema.Array(
    Schema.Struct({
      prompt: ArtifactQuestion.fields.prompt,
      details: ArtifactQuestion.fields.details,
      multiSelect: Schema.optional(ArtifactQuestion.fields.multiSelect),
      targetGroupId: Schema.optional(
        GroupId.annotate({
          description: "Id of the open arc or goal this choice falls under, only when known.",
        }),
      ),
      grid: Schema.optional(
        Schema.Boolean.annotate({
          description:
            "Small tiles in pages, for one pick among many small items such as icons, colors or symbols. Each mock is SVG; no cost, why or marks.",
        }),
      ),
      template: Schema.optional(
        DesignText(DESIGN_GRID_MAX_TEMPLATE_LENGTH).annotate({
          description: `Grid only: an <svg> every option's mock fills at ${DESIGN_GRID_TEMPLATE_SLOT}.`,
        }),
      ),
      options: Schema.Array(
        Schema.Struct({
          id: TrimmedNonEmptyString,
          title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
          what: Schema.optional(
            TrimmedNonEmptyString.check(Schema.isMaxLength(500)).annotate({
              description: "One short line under the picture, under 80 characters. Grid: optional.",
            }),
          ),
          cost: Schema.optional(DesignText(500)),
          why: Schema.optional(DesignText(500)),
          recommended: Schema.optional(Schema.Boolean),
          marks: Schema.optional(
            Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(24)))
              .check(Schema.isMaxLength(3))
              .annotate({ description: 'Short labels such as "current"; not for recommending.' }),
          ),
          mock: Schema.optional(
            Schema.String.check(
              Schema.isMinLength(1),
              Schema.isMaxLength(DESIGN_ASK_MAX_MOCK_LENGTH),
            ).annotate({
              description:
                "Body HTML of this option's mock. Grid: its SVG, or what fills the template.",
            }),
          ),
        }),
      ).check(Schema.isMinLength(2), Schema.isMaxLength(DESIGN_ASK_MAX_OPTIONS)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(DESIGN_ASK_MAX_CHOICES)),
});
export type ThreadDesignAskInput = typeof ThreadDesignAskInput.Type;
export const ThreadQuestionStateUpdate = Schema.Struct({
  threadId: ThreadId,
  id: TrimmedNonEmptyString,
  state: Schema.Literals(["open", "deferred", "answered", "withdrawn"]),
  answer: Schema.optional(
    Schema.Struct({
      chosenOptionIds: Schema.optional(ArtifactAnswer.fields.chosenOptionIds),
      notes: Schema.optional(Schema.String),
    }),
  ),
  /** With `deferred` from the user: when it comes back, and a note for the agent. */
  snooze: Schema.optional(
    Schema.Struct({
      wake: ThreadQuestionSnoozeWake,
      note: Schema.optional(ThreadQuestionSnoozeNote),
    }),
  ),
  targetGroupId: Schema.optional(Schema.Never),
});
/** Sets or, with null, clears a waiting question's target and changes nothing else. */
export const ThreadQuestionTargetUpdate = Schema.Struct({
  threadId: ThreadId,
  id: TrimmedNonEmptyString,
  targetGroupId: Schema.NullOr(GroupId),
  state: Schema.optional(Schema.Never),
  answer: Schema.optional(Schema.Never),
  snooze: Schema.optional(Schema.Never),
});
/** A state change or a target change, never both, so neither is dropped in decoding. */
export const ThreadQuestionUpdateInput = Schema.Union([
  ThreadQuestionStateUpdate,
  ThreadQuestionTargetUpdate,
]);
export type ThreadQuestionUpdateInput = typeof ThreadQuestionUpdateInput.Type;
export type ThreadQuestionTargetUpdate = typeof ThreadQuestionTargetUpdate.Type;
/** The most questions one list returns; the largest thread on record held 26. */
export const THREAD_QUESTION_LIST_LIMIT = 20;
export const ThreadQuestionListInput = Schema.Struct({
  threadId: ThreadId,
  all: Schema.optional(
    Schema.Boolean.annotate({
      description: "Also list answered, withdrawn and replaced questions.",
    }),
  ),
});
export type ThreadQuestionListInput = typeof ThreadQuestionListInput.Type;
export const ThreadQuestionDraftInput = Schema.Struct({
  threadId: ThreadId,
  answers: Schema.Record(
    Schema.String,
    Schema.Struct({ chosenOptionIds: ArtifactAnswer.fields.chosenOptionIds, notes: Schema.String }),
  ),
});
export type ThreadQuestionDraftInput = typeof ThreadQuestionDraftInput.Type;
/** Withdrawn by the agent rather than dismissed by the user, which records `userChangedAt`. */
export const threadQuestionAgentWithdrew = (
  question: Pick<ThreadQuestion, "state" | "userChangedAt">,
): boolean => question.state === "withdrawn" && question.userChangedAt === undefined;
/**
 * The user can still draft and send an answer: the question waits on them, or the agent withdrew
 * it. A replaced question is answered on its replacement instead.
 */
export const threadQuestionAnswerable = (
  question: Pick<ThreadQuestion, "state" | "userChangedAt">,
): boolean =>
  question.state === "open" ||
  question.state === "deferred" ||
  threadQuestionAgentWithdrew(question);
/** A question's card label: its id, and "Task" for work only the user can do. */
export const threadQuestionRefLabel = (question: Pick<ThreadQuestion, "id" | "kind">): string =>
  question.kind === "task" ? `${question.id} · Task` : question.id;
const shortTitle = (prompt: string, words: number, characters: number): string => {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  const title = normalized.split(" ").slice(0, words).join(" ").slice(0, characters);
  return title.length < normalized.length ? `${title}…` : title;
};
/** A question's short title: its prompt's first eight words, at most 80 characters. */
export const threadQuestionTitle = (prompt: string): string => shortTitle(prompt, 8, 80);
/** A question as lists of waiting items name it, long enough to read it without opening it. */
export const threadQuestionListTitle = (prompt: string): string => shortTitle(prompt, 20, 120);
/**
 * A design group with its current choices, in the order the agent asked them; undefined if
 * unknown. A replaced choice leaves the group: `question_ask` with `replaces` asks a plain
 * question outside it, so a group can shrink but never gains a question.
 */
export const threadDesignGroup = (
  workspace: Pick<ThreadWorkspace, "designGroups" | "questions">,
  groupId: string,
):
  | { readonly group: ThreadDesignGroup; readonly questions: ReadonlyArray<ThreadQuestion> }
  | undefined => {
  const group = workspace.designGroups?.find((entry) => entry.id === groupId);
  return group === undefined
    ? undefined
    : {
        group,
        questions: workspace.questions.filter(
          (question) => question.design?.groupId === groupId && question.state !== "replaced",
        ),
      };
};
/** The `artifactId` of an answer record that answers a thread question rather than an artifact. */
export const THREAD_QUESTIONS_ARTIFACT_ID = "thread-questions";
/**
 * The `artifactId` of a record that comments on a thread question without answering it: the
 * question stays open, and nothing marks it sent or answered.
 */
export const THREAD_QUESTION_COMMENTS_ARTIFACT_ID = "thread-question-comments";

/** What Refresh questions puts in the composer: asks the agent to curate its open questions. */
export const THREAD_QUESTIONS_REFRESH_REQUEST =
  "Review your open questions against where the work is now. Withdraw any that no longer matter, replace any whose options or details are out of date (`question_ask` with `replaces`), and leave the rest as they are. Then tell me in one line what you changed.";

/** Linked work stays handed off until its ticket closes or its lane is ready for review. */
export const listItemNeedsHandoff = (item: Pick<ListItem, "linkStates">) =>
  item.linkStates?.some(
    (link) =>
      (link.type === "ticket" && link.state !== "closed") ||
      (link.type === "thread" && link.state !== "needs_review"),
  ) ?? false;

/** Linked tickets or lanes whose live state this copy of the item was read without. */
export const listItemLinksPending = (item: Pick<ListItem, "links" | "linkStates">) =>
  item.linkStates === undefined &&
  item.links.some((link) => link.type === "ticket" || link.type === "thread");

/** The newest of several reads of one list; on a tie the earliest given wins. */
export const latestListEntry = <T extends { readonly revision: number }>(
  entries: ReadonlyArray<T | null | undefined>,
) =>
  entries.reduce<T | undefined>(
    (latest, entry) =>
      entry != null && (latest === undefined || entry.revision > latest.revision) ? entry : latest,
    undefined,
  );
