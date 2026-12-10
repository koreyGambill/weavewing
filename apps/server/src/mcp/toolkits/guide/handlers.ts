import { OrchestratorMcpFailure } from "@weave/contracts";
import * as Effect from "effect/Effect";

import * as Guide from "../../../guide/Guide.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { GuideToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(GuideToolkit, {
  guide: McpToolAccess.reads(({ topic }) =>
    Effect.gen(function* () {
      const guide = yield* Guide.Guide;
      const text = yield* guide
        .read(topic)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      return { guide: text };
    }),
  ),
});
