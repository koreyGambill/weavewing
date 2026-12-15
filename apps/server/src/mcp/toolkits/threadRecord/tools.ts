import {
  OrchestratorMcpFailure,
  ThreadRecordAddInput,
  ThreadRecordEntry,
  ThreadRecordPage,
  ThreadRecordPreview,
  ThreadRecordReadInput,
  ThreadRecordRetireInput,
  ThreadRecordReviseInput,
} from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ThreadRecord from "../../../threadRecord/ThreadRecord.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    ThreadRecord.ThreadRecord,
    ThreadManagement.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};

export const ThreadRecordToolkit = Toolkit.make(
  Tool.make("thread_record_read", {
    ...common,
    description:
      "Read your thread's standing instructions and decisions, including expired, withdrawn and discarded entries. Set search to a few words to list only entries whose label, text or applies-to contains them. Set history to read revisions. Pass next back as after to read the next page.",
    parameters: Schema.Struct({
      history: ThreadRecordReadInput.fields.history,
      after: ThreadRecordReadInput.fields.after,
      search: ThreadRecordReadInput.fields.search,
    }),
    success: ThreadRecordPage,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("thread_record_add", {
    ...common,
    description:
      "Record a standing instruction or a decision the user gave. Keep the user's exact words in text, with every condition they set, and never add other parts of their message. Include its message or question reference when known. When text is the user's whole message in this turn, unchanged, Weave puts the instruction in force at once (`active`); anything else is a proposal the user confirms (`proposed`).",
    parameters: Schema.Struct({
      id: ThreadRecordAddInput.fields.id,
      entry: ThreadRecordAddInput.fields.entry,
    }),
    success: ThreadRecordEntry,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("thread_record_revise", {
    ...common,
    description:
      "Replace the contents of one of this thread's proposed entries. Read its current revision before editing it.",
    parameters: Schema.Struct({
      id: ThreadRecordReviseInput.fields.id,
      expectedRevision: ThreadRecordReviseInput.fields.expectedRevision,
      entry: ThreadRecordReviseInput.fields.entry,
    }),
    success: ThreadRecordEntry,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("thread_record_retire", {
    ...common,
    description:
      "Retire a proposed entry and keep its history. Read its current revision before retiring it.",
    parameters: Schema.Struct({
      id: ThreadRecordRetireInput.fields.id,
      expectedRevision: ThreadRecordRetireInput.fields.expectedRevision,
    }),
    success: ThreadRecordEntry,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("thread_record_preview", {
    ...common,
    description:
      "Preview the confirmed thread record as it would be delivered now, with its exact text and estimated tokens for each entry and overall.",
    success: ThreadRecordPreview,
  })
    .annotate(Tool.Readonly, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
