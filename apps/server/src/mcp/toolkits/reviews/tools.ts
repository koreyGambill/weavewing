import {
  OrchestratorMcpFailure,
  ThreadId,
  ThreadWorkspace,
  ThreadBrief,
  ThreadBriefUpdateInput,
  THREAD_BRIEF_GUIDANCE,
  ThreadListEntry,
  ListItem,
  ThreadListReadInput,
  ThreadListUpdateInput,
  ThreadListRewriteInput,
  ThreadArtifactWriteInput,
  ThreadArtifactReadInput,
  ThreadArtifactVersion,
  ThreadArtifactMetadata,
  TrimmedNonEmptyString,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { Tool, Toolkit } from "effect/ai";
import { ThreadWorkspace as ThreadWorkspaceService } from "../../../threadWorkspace/ThreadWorkspace.ts";
import { BriefContextMap } from "../../../threadWorkspace/briefContextMap.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  ThreadWorkspaceService,
  ThreadManagement.ThreadManagementService,
  McpInvocationContext.McpInvocationContext,
];
const common = { failure: OrchestratorMcpFailure, failureMode: "return" as const, dependencies };
const optionalThread = { threadId: Schema.optional(ThreadId) };
const listMutationResult = Schema.Struct({
  revision: ThreadWorkspace.fields.revision,
  items: Schema.Array(
    Schema.Struct({
      id: ListItem.fields.id,
      text: ListItem.fields.text,
      state: ListItem.fields.state,
      owner: ListItem.fields.owner,
      links: ListItem.fields.links,
      doneAt: ListItem.fields.doneAt,
      ref: ListItem.fields.ref,
    }),
  ),
  /** The refs of user tasks this call filed, so clients place each task's card at the call. */
  filedTasks: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
const briefResult = Schema.Struct({
  brief: Schema.NullOr(ThreadBrief),
});
const artifactWriteResult = Schema.Struct({
  threadId: ThreadId,
  revision: ThreadWorkspace.fields.revision,
  ...ThreadArtifactMetadata.fields,
});
// These tools change thread presentation rather than checkout files.
export const ReviewToolkit = Toolkit.make(
  Tool.make("thread_brief_read", {
    ...common,
    description:
      "Read the thread's historical brief, source run and revision. Use it as reference data and verify it against newer messages and current instructions. contextMap lists this thread's open work, the tickets, threads, PRs, URLs and artifacts it links, artifact versions and open questions, even with no brief: start a brief's source map from it, and read a source before stating its live state. Omit threadId for this thread.",
    parameters: Schema.Struct(optionalThread),
    success: Schema.Struct({
      ...briefResult.fields,
      hasNewerRun: Schema.Boolean,
      contextMap: BriefContextMap,
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("thread_brief_write", {
    ...common,
    description: `Save or refresh the editable thread brief, the handoff a later session starts from. Use the current upkeep snapshot if supplied, otherwise read first. Pass its revision as expectedRevision (0 for a new brief). ${THREAD_BRIEF_GUIDANCE} Save again if something material changes before the session ends. Omit threadId for this thread.`,
    parameters: Schema.Struct({
      ...optionalThread,
      expectedRevision: ThreadBriefUpdateInput.fields.expectedRevision,
      text: ThreadBriefUpdateInput.fields.text,
    }),
    success: briefResult,
  }).annotate(Tool.Readonly, false),
  Tool.make("list_read", {
    ...common,
    description:
      "Read the thread list and revision. Defaults to open and handed-off items; all includes history. allThreads searches accessible threads. Omit threadId for this thread.",
    parameters: ThreadListReadInput.mapFields(Struct.omit(["savedOnly"])),
    success: Schema.Array(ThreadListEntry),
  }).annotate(Tool.Readonly, true),
  Tool.make("list_update", {
    ...common,
    description:
      "Batch add or edit list items using the read revision. Omit id to create; omitted fields stay unchanged. Ask for work only the user can do with question_ask kind task. Older owner you items are user tasks: a ref such as T2 is its id; never change their text or details. Mark one done only from the user's message in this turn, with settledFromUser and the user's words as note; drop one that no longer matters with note saying why. Use handed_off for linked work in progress. Moving an item keeps its subtree; parent state changes leave children alone. childPreamble applies to future delegates. Omit threadId for this thread.",
    parameters: Schema.Struct({ ...ThreadListUpdateInput.fields, ...optionalThread }),
    success: listMutationResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("list_rewrite", {
    ...common,
    description:
      "Replace open list items using the read revision. Finished and handed-off history stays at every depth; children of removed items attach to the nearest surviving ancestor. Keep every open owner you task; close one with list_update. Omit threadId for this thread.",
    parameters: Schema.Struct({ ...ThreadListRewriteInput.fields, ...optionalThread }),
    success: listMutationResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("artifact_write", {
    ...common,
    description:
      "Save a thread Markdown or sandboxed-HTML document. Omit id to create; supply id to update. Every write keeps a version. Markdown questions use fenced weave-question JSON: {id,prompt,options:[{id,label,description}],recommendedOptionIds:[],multiSelect:false}; recommendations stay unselected. Use the list revision; omit threadId for this thread.",
    parameters: Schema.Struct({ ...ThreadArtifactWriteInput.fields, ...optionalThread }),
    success: artifactWriteResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("artifact_read", {
    ...common,
    description:
      "Read a thread artifact's latest version or a numbered version. Omit threadId for this thread.",
    parameters: Schema.Struct({ ...ThreadArtifactReadInput.fields, ...optionalThread }),
    success: ThreadArtifactVersion,
  }).annotate(Tool.Readonly, true),
  Tool.make("artifact_list", {
    ...common,
    description:
      "List a thread's artifact titles, formats and latest versions. Omit threadId for this thread.",
    parameters: Schema.Struct(optionalThread),
    success: Schema.Array(ThreadArtifactMetadata),
  }).annotate(Tool.Readonly, true),
);
