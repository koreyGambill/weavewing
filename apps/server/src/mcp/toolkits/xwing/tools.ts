import {
  DevelopmentEnvironmentCheckoutChoice,
  DevelopmentEnvironmentSelectCheckoutResult,
  EnvironmentId,
  OrchestrationV2DevelopmentEnvironmentUsage,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  XwingEnvironmentCapture,
  XwingEnvironmentId,
  XwingEnvironmentPullResult,
  XwingEnvironmentSelector,
} from "@weave/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DevelopmentEnvironments from "../../../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as XwingEnvironmentPull from "../../../peer/XwingEnvironmentPull.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    DevelopmentEnvironments.DevelopmentEnvironments,
    SecureRandom.SecureRandom,
  ],
};

const XwingEnvironmentListTool = Tool.make("weave_xwing_environment_list", {
  ...shared,
  description:
    "For another machine, pass its environmentId from `weave_environment_links` and no projectId to list every Xwing environment there. Without environmentId: this machine's, with a checkout of a project (default: yours). One row per present repository checkout. Launch in one with `weave_thread_launch` `workspaceStrategy: {type: 'xwing_environment', xwingEnvironmentId}`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Array(DevelopmentEnvironmentCheckoutChoice),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const XwingEnvironmentThreadsTool = Tool.make("weave_xwing_environment_threads", {
  ...shared,
  description:
    "List every thread that has worked in one Xwing environment, including archived and settled ones, newest first. `current` marks threads still there.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    xwingEnvironmentId: XwingEnvironmentId,
  }),
  success: Schema.Array(OrchestrationV2DevelopmentEnvironmentUsage),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const XwingEnvironmentSelectTool = Tool.make("weave_xwing_environment_select", {
  ...shared,
  description:
    "Move another stopped thread into an Xwing environment's checkout of its project. Fails while it runs; ends its sessions and idle terminals in the old checkout. Not for your own thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: ThreadId,
    xwingEnvironmentId: XwingEnvironmentId,
  }),
  success: DevelopmentEnvironmentSelectCheckoutResult,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

const pullDependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  XwingEnvironmentPull.XwingEnvironmentPull,
];

const XwingEnvironmentPullTool = Tool.make("weave_xwing_environment_pull", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: pullDependencies,
  description:
    "Copy an Xwing environment from a linked machine to this one: each repository's branch, unpushed commits and uncommitted edits land in one new Xwing environment here, unbound (move a thread in with `weave_xwing_environment_select`). Needs this machine's own link to `source` with full access. Pushes nothing and leaves existing branches and the source as they are.",
  parameters: Schema.Struct({
    source: EnvironmentId.annotate({
      description: "The linked machine with the environment, from `weave_environment_links`.",
    }),
    xwingEnvironment: XwingEnvironmentSelector.annotate({
      description: "Its number, id or exact name there.",
    }),
  }),
  success: XwingEnvironmentPullResult,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

/** Asked by a linked machine that pulls an Xwing environment from this one. */
const XwingEnvironmentCaptureTool = Tool.make(XwingEnvironmentPull.CAPTURE_TOOL, {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: pullDependencies,
  description:
    "For linked servers: capture an Xwing environment's repositories for weave_xwing_environment_pull, each as a bundle to download once. Changes no checkout.",
  parameters: Schema.Struct({
    xwingEnvironment: XwingEnvironmentSelector,
    /** Grouping keys of the repositories the puller has projects for; only these are captured. */
    repositoryKeys: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMaxLength(512))).check(
        Schema.isMaxLength(XwingEnvironmentPull.MAX_PULL_REPOSITORIES),
      ),
    ),
    /** What an older puller sends: keys that can name a fork by its upstream, so it is refused. */
    repositories: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  success: XwingEnvironmentCapture,
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyForLinkedServers);

export const XwingToolkit = Toolkit.make(
  XwingEnvironmentListTool,
  XwingEnvironmentThreadsTool,
  XwingEnvironmentSelectTool,
  XwingEnvironmentPullTool,
  XwingEnvironmentCaptureTool,
);
