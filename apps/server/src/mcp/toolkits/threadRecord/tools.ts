import {
  OrchestratorMcpFailure,
  ThreadId,
  ThreadRecordAddInput,
  ThreadRecordAppliedEntry,
  ThreadRecordEntry,
  ThreadRecordOverrideApplyInput,
  ThreadRecordOverrideEndInput,
  ThreadRecordOverrideUpdateInput,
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

const overrideThread = Schema.optional(ThreadId);

export const ThreadRecordToolkit = Toolkit.make(
  Tool.make("thread_record_read", {
    ...common,
    description:
      "Read your thread's record of temporary exceptions and earlier standing instructions, including expired, withdrawn and discarded entries. Set search to a few words to list only entries whose label, text or applies-to contains them. Set history to read revisions. Pass next back as after to read the next page.",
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
      "Add an entry the user explicitly asks to put in the thread record, as they asked. Follow other instructions without recording them, even one the user asks you to remember: feature behavior belongs in its ticket, handoff context in the thread brief, and reusable rules in their own sources. Apply a temporary exception with override_apply instead. In text, write what they meant in their own words: keep every condition they set, leave out other topics in their message, and let a later correction override what it corrects. Set until only to an end the user gave, as an ISO timestamp with time zone such as YYYY-MM-DDThh:mm:ssZ. An entry you word is a proposal the user confirms (`proposed`); never treat it as confirmed. If Weave refuses the entry, fix it and keep its until and conditions. Set source only to a message or question ID you have.",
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
  Tool.make("override_apply", {
    ...common,
    description:
      "Put a temporary override in force at once, without asking the user: an exception that suspends or changes a rule for a set scope until a set end. Use it, not thread_record_add or decision_record, in two cases. When the user explicitly suspends or changes a rule, set `until` to the end they gave; when they gave none, ask for one instead of applying it, and never invent one. When work you coordinate needs a rule suspended until a time you know, such as holding test slots everywhere for a priority run, apply it yourself with `until` at that time. Following it only in your reply never reaches later turns or other threads. Never use it for a one-time request to agents, such as asking them to finish up and report readiness, which is a message; nor for the feature at hand's requirements, a one-off request, a lasting policy, or to give yourself or another agent access, approval or permissions. Set threadId to apply it to another thread you manage; it defaults to this thread. `scope` is `thread` (the default) for that thread, `project` for every thread in its project, or `everywhere` for every thread in every project here; choose `everywhere` only when every project must follow it. Write `until` as an ISO timestamp with time zone such as YYYY-MM-DDThh:mm:ssZ. In text, say what to do differently in the user's words: keep every condition they set, leave out other topics in their message, and let a later correction override what it corrects. Leave the rule it suspends as it is. If Weave refuses it, fix it and keep its until and conditions. In reason, say in one line why you applied it. The user sees the change in this thread and the one it applies to, and can undo it. Every thread it reaches gets it on its next turn. Set sendImmediately only when agents already working must change course before then, such as when the user says to stop something now: it also goes into the running turns of the agents it reaches, without stopping them, and `immediateDelivery` says which running turns accepted it. Reuse `id` if you retry.",
    parameters: Schema.Struct({
      threadId: overrideThread,
      id: ThreadRecordOverrideApplyInput.fields.id,
      override: ThreadRecordOverrideApplyInput.fields.override,
      scope: ThreadRecordOverrideApplyInput.fields.scope,
      reason: ThreadRecordOverrideApplyInput.fields.reason,
      sendImmediately: ThreadRecordOverrideApplyInput.fields.sendImmediately,
    }),
    success: ThreadRecordAppliedEntry,
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("override_update", {
    ...common,
    description:
      "Change the wording or end of a temporary override in force, at once; its scope stays. Set threadId to the thread that holds it when that is not this thread. Read its current revision with thread_record_read, or from override_apply's result for another thread, and pass it as expectedRevision. In reason, say in one line why. The user sees the change and can undo it.",
    parameters: Schema.Struct({
      threadId: overrideThread,
      id: ThreadRecordOverrideUpdateInput.fields.id,
      expectedRevision: ThreadRecordOverrideUpdateInput.fields.expectedRevision,
      override: ThreadRecordOverrideUpdateInput.fields.override,
      reason: ThreadRecordOverrideUpdateInput.fields.reason,
    }),
    success: ThreadRecordEntry,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("override_end", {
    ...common,
    description:
      "End a temporary override in force before its date, at once, when the user asks or the work it covered is done. Set threadId to the thread that holds it when that is not this thread. Pass its current revision as expectedRevision and, in reason, say in one line why. The user sees it and can put it back.",
    parameters: Schema.Struct({
      threadId: overrideThread,
      id: ThreadRecordOverrideEndInput.fields.id,
      expectedRevision: ThreadRecordOverrideEndInput.fields.expectedRevision,
      reason: ThreadRecordOverrideEndInput.fields.reason,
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
