import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as Guide from "../../../guide/Guide.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const GuideToolkit = Toolkit.make(
  Tool.make("guide", {
    description: `Read Weavewing's guidance for doing a task well, as Markdown. Read the topic before the task when a tool's description names it. Topics: ${Guide.GUIDE_TOPICS.map(({ name }) => name).join(", ")}. Without a topic, lists them.`,
    parameters: Schema.Struct({
      topic: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
    }),
    success: Schema.Struct({ guide: Schema.String }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [Guide.Guide],
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    // The tools that send agents here are Weave-only.
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    // A deferred guide is two hops from the task, and an easy-looking task skips both.
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);
