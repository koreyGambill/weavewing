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
      "Record a temporary exception: the user explicitly suspends or changes a rule for a set scope until an end they gave. Also add an entry the user explicitly asks to put in the thread record. Follow other instructions without recording them: feature behavior belongs in its ticket, handoff context in the thread brief, and reusable rules in their instruction files. Add the exception as its own entry and leave the rule it suspends as it is. In text, write what they meant in their own words: keep every condition they set, leave out other topics in their message, and let a later correction override what it corrects. An entry with an end is a proposal the user confirms (`proposed`); never treat it as confirmed. An entry the user asked for without an end goes in force at once (`active`) only when its text is their whole message in this turn, word for word. Set until to the end the user gave, as an ISO timestamp with time zone such as YYYY-MM-DDThh:mm:ssZ. When they gave no end, ask for one instead of recording the exception. If Weave refuses the entry, fix it and keep its until and conditions. Set source only to a message or question ID you have.",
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
