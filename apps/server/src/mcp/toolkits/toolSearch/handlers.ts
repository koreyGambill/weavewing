import * as Effect from "effect/Effect";

import * as Guide from "../../../guide/Guide.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import {
  CONTEXT_REWIND_TOOL_NAMES,
  CONTEXT_REWIND_TURN_TOOL_NAMES,
} from "../contextRewind/tools.ts";
import { MCP_SERVER_REQUEST_TOOL_NAMES } from "../mcpServers/tools.ts";
import { QUESTION_TOOL_NAMES } from "../questions/tools.ts";
import { DECISION_TOOL_NAMES } from "../decisions/tools.ts";
import { ToolSearchToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { thread, capabilities, goalPlans } =
        yield* McpInvocationContext.McpInvocationContext.pipe(
          Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "tool_search")),
        );
      const exposure = yield* McpToolExposure.McpToolExposure;
      const guideListed = yield* (yield* Guide.Guide).anyTopicOn;
      return {
        tools: yield* exposure.search(
          thread.providerSessionId,
          query,
          new Set([
            ...(capabilities.has("questions")
              ? []
              : [...QUESTION_TOOL_NAMES, ...DECISION_TOOL_NAMES, "answer_give", "flag_for_user"]),
            ...(capabilities.has("context-rewind") ? [] : CONTEXT_REWIND_TOOL_NAMES),
            ...(capabilities.has("context-rewind-turn") ? [] : CONTEXT_REWIND_TURN_TOOL_NAMES),
            ...(capabilities.has("mcp-on-request") ? [] : MCP_SERVER_REQUEST_TOOL_NAMES),
            ...(guideListed ? [] : ["guide"]),
            ...(goalPlans === true ? [] : [McpInvocationContext.GOAL_PLAN_TOOL]),
          ]),
        ),
      };
    }),
  ),
});
