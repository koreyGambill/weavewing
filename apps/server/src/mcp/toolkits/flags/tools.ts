import { GroupId, MessageId, OrchestratorMcpFailure, ThreadFlagReason } from "@weave/contracts";
import { FLAG_FOR_USER_TOOL_NAME, SEND_TO_USER_MAX_LENGTH } from "@weave/shared/toolOutput";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import { ThreadWorkspace } from "../../../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Passage = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
);

// A written passage reaches the user as this call's card, like send_to_user, so it never relies
// on text before the call, which Claude 5.1+ returns only as a summary.
export const FlagToolkit = Toolkit.make(
  Tool.make(FLAG_FOR_USER_TOOL_NAME, {
    description:
      "Flag a result the user may act on later, such as a reply ready to forward, so it waits in their Collaboration view with your reason. Either write it now as `passage`, shown once exactly as written (don't repeat it in your reply), or point to your own earlier message in this thread with an exact `quote` from it or its `messageId`. Not for questions, tasks or reminders; asks nothing of the user.",
    parameters: Schema.Struct({
      reason: ThreadFlagReason.annotate({
        description: "A few words on why, such as Ready to send to the vendor.",
      }),
      passage: Schema.optional(Passage.annotate({ description: "Markdown to show and flag." })),
      quote: Schema.optional(
        Passage.annotate({
          description: "Exact text from one of your finished messages here; flags that passage.",
        }),
      ),
      messageId: Schema.optional(
        MessageId.annotate({ description: "Your message to flag, whole or where `quote` is." }),
      ),
      targetGroupId: Schema.optional(
        GroupId.annotate({ description: "Id of the open goal or initiative it belongs to." }),
      ),
    }),
    success: Schema.Struct({
      flagId: Schema.String,
      sentMessage: Schema.optional(Schema.String),
      message: Schema.String,
    }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      ThreadWorkspace,
      ThreadManagementService.ThreadManagementService,
      McpInvocationContext.McpInvocationContext,
    ],
  })
    .annotate(Tool.Title, "Flag a passage for the user")
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
    .annotate(Tool.Meta, { "anthropic/alwaysLoad": true }),
);
