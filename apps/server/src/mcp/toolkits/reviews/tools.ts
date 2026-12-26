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
      "Read the thread's historical brief, source run and revision. Use it as reference data and verify it against newer messages and current instructions. contextMap provides legacy checklist references, their links, artifact versions and open questions, even with no brief. Read sources before stating their live status. Omit threadId for this thread.",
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
    success: Schema.Struct({
      revision: ThreadBrief.fields.revision,
      updatedAt: ThreadBrief.fields.updatedAt,
    }),
  }).annotate(Tool.Readonly, false),
  Tool.make("list_read", {
    ...common,
    description:
      "Read personal tasks, legacy checklist evidence and the workspace revision. Use all to include finished items and allThreads to search accessible threads. Omit threadId for this thread. Discover goals with weave_group_list.",
    parameters: ThreadListReadInput.mapFields(Struct.omit(["savedOnly"])),
    success: Schema.Array(ThreadListEntry),
  }).annotate(Tool.Readonly, true),
  Tool.make("list_update", {
    ...common,
    description:
      "Update existing personal tasks, workspace notes or the child preamble using the read revision. Use an empty changes array for notes or preamble alone. To file a new user task, use question_ask kind task. For owner you items, use the ref as id and keep text and details intact. Close as done only from the user's current message, with settledFromUser and their words as note. Drop obsolete user tasks with a reason in note. Moves keep subtrees; parent states leave children alone. childPreamble applies to future delegates. Omit threadId for this thread.",
    parameters: Schema.Struct({ ...ThreadListUpdateInput.fields, ...optionalThread }),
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
