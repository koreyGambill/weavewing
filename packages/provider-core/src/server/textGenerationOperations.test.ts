import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";

// regression: #23726 a reply that echoes the schema key replaced the seed title with "title"
it.effect("fails a thread title reply that is only the schema key", () =>
  Effect.gen(function* () {
    const textGeneration = fromRunner("Stub", (request) =>
      decodeJsonReply(request, "Stub", '{"title":"title","needsRefinement":false}'),
    );

    const outcome = yield* textGeneration
      .generateThreadTitle({
        cwd: process.cwd(),
        message: "$implement Issue #140",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "anthropic/claude-haiku-4-5",
        },
      })
      .pipe(Effect.match({ onFailure: (error) => error, onSuccess: (result) => result }));

    assert.instanceOf(outcome, TextGenerationError);
    assert.strictEqual(outcome.operation, "generateThreadTitle");
  }),
);

it.effect(
  "uses a 4,000-token output budget for handoff summaries and 1,000 for card summaries",
  () =>
    Effect.gen(function* () {
      const seen: Array<number | undefined> = [];
      const textGeneration = fromRunner("Stub", (request) => {
        seen.push(request.maxOutputTokens);
        return decodeJsonReply(request, "Stub", '{"summary":"## Handoff\\n\\n- Done"}');
      });
      const modelSelection = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-haiku-4-5",
      };

      const handoff = yield* textGeneration.generateMessageSummary!({
        cwd: process.cwd(),
        purpose: "handoff",
        source: "Provider handoff",
        message: "User: fix it",
        modelSelection,
      });
      const card = yield* textGeneration.generateMessageSummary!({
        cwd: process.cwd(),
        source: "Report from child",
        message: "Done: fixed it",
        modelSelection,
      });

      assert.deepEqual(seen, [4_000, 1_000]);
      assert.strictEqual(handoff.summary, "## Handoff\n\n- Done");
      assert.isBelow(card.summary.length, 81);
    }),
);
