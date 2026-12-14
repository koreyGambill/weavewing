import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import { send, type SwitchCommand, threadId, withConsent } from "./ProviderSwitchConsentHarness.ts";

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? JSON.stringify(exit.cause) : "";

describe("provider switch consent service", () => {
  it.live("previews an ordinary send that stays on its provider as no switch, saving nothing", () =>
    withConsent("no-switch", (h) =>
      Effect.gen(function* () {
        const before = yield* h.messages;
        const preview = yield* h.provide(
          h.consent.preview({
            command: send("Stay on Claude", CLAUDE_MODEL_SELECTION),
            planId: "plan-stay",
          }),
        );
        assert.deepEqual(preview, { type: "no_switch" });
        assert.isNull(yield* h.pending);
        assert.deepEqual(yield* h.messages, before);
        assert.lengthOf(yield* h.codexTurns, 0);
      }),
    ),
  );

  it.live("previews a switch without sending it, then sends the approved send exactly once", () =>
    withConsent("approve", (h) =>
      Effect.gen(function* () {
        const command = {
          ...send("Switch 1", CODEX_MODEL_SELECTION),
          attachments: [yield* h.upload()],
        };
        const before = yield* h.messages;
        const preview = yield* h.provide(h.consent.preview({ command, planId: "plan-a" }));
        assert.equal(preview.type, "awaiting_consent");
        if (preview.type !== "awaiting_consent") return;
        assert.equal(preview.preview.planId, "plan-a");
        assert.isAbove(preview.preview.coverage.omittedMessages, 0);
        assert.notProperty(preview.preview, "carriedItemIds");
        assert.deepInclude(yield* h.pending, { planId: "plan-a", status: "awaiting_consent" });
        // Previewing records no message, starts no turn and claims no upload.
        assert.deepEqual(yield* h.messages, before);
        assert.lengthOf(yield* h.codexTurns, 0);
        assert.deepEqual(yield* h.uploads, { pending: 1, claimed: 0 });

        const sent = yield* h.provide(
          h.consent.send({ command, planId: "plan-a", revisedPlanId: "plan-b" }),
        );
        assert.equal(sent.type, "sent");
        yield* h.settle;
        // A retried approval replays the accepted send instead of sending it again.
        const replayed = yield* h.provide(
          h.consent.send({ command, planId: "plan-a", revisedPlanId: "plan-b" }),
        );
        assert.deepEqual(replayed, sent);
        yield* h.settle;
        const codexTurns = yield* h.codexTurns;
        assert.lengthOf(codexTurns, 1);
        assert.include(codexTurns[0]!.text, "Switch 1");
        assert.deepEqual(
          (yield* h.messages).filter((text) => text === "Switch 1"),
          ["Switch 1"],
        );
        assert.isNull(yield* h.pending);
        assert.equal((yield* h.uploads).claimed, 1);
      }),
    ),
  );

  it.live(
    "returns a revision instead of sending when coverage drifted, then sends it once approved",
    () =>
      withConsent("revision", (h) =>
        Effect.gen(function* () {
          const command = {
            ...send("Switch 1", CODEX_MODEL_SELECTION),
            attachments: [yield* h.upload()],
          };
          const preview = yield* h.provide(h.consent.preview({ command, planId: "plan-a" }));
          assert.equal(preview.type, "awaiting_consent");
          yield* h.lowerCodexWindow;
          const before = yield* h.messages;

          const revised = yield* h.provide(
            h.consent.send({ command, planId: "plan-a", revisedPlanId: "plan-b" }),
          );
          assert.equal(revised.type, "revised");
          if (revised.type !== "revised") return;
          assert.equal(revised.preview.planId, "plan-b");
          assert.notProperty(revised.preview, "carriedItemIds");
          // Nothing was sent, the draft's upload is still pending, and the revision awaits consent.
          assert.deepEqual(yield* h.messages, before);
          assert.lengthOf(yield* h.codexTurns, 0);
          assert.deepEqual(yield* h.uploads, { pending: 1, claimed: 0 });
          assert.deepInclude(yield* h.pending, { planId: "plan-b", status: "awaiting_consent" });

          // The superseded approval can no longer send.
          const superseded = yield* Effect.exit(
            h.provide(h.consent.send({ command, planId: "plan-a", revisedPlanId: "plan-c" })),
          );
          assert.include(failureOf(superseded), '"reason":"stale"');
          assert.include(failureOf(superseded), '"staleReason":"reservation"');
          assert.lengthOf(yield* h.codexTurns, 0);

          const sent = yield* h.provide(
            h.consent.send({ command, planId: "plan-b", revisedPlanId: "plan-c" }),
          );
          assert.equal(sent.type, "sent");
          yield* h.settle;
          assert.lengthOf(yield* h.codexTurns, 1);
          assert.isNull(yield* h.pending);
        }),
      ),
  );

  it.live.each([
    {
      label: "an edited draft",
      staleReason: "draft",
      edit: (c: SwitchCommand) => ({ ...c, text: `${c.text}, edited` }),
      planId: "plan-a",
    },
    {
      label: "an unknown plan",
      staleReason: "reservation",
      edit: (c: SwitchCommand) => c,
      planId: "plan-other",
    },
  ])(
    "refuses an approval for $label as stale, keeping the draft and sending nothing",
    ({ staleReason, edit, planId }) =>
      withConsent(`stale-${staleReason}`, (h) =>
        Effect.gen(function* () {
          const command = {
            ...send("Switch 1", CODEX_MODEL_SELECTION),
            attachments: [yield* h.upload()],
          };
          yield* h.provide(h.consent.preview({ command, planId: "plan-a" }));
          const before = yield* h.messages;
          const refused = yield* Effect.exit(
            h.provide(h.consent.send({ command: edit(command), planId, revisedPlanId: "plan-b" })),
          );
          assert.include(failureOf(refused), "OrchestrationV2ProviderSwitchError");
          assert.include(failureOf(refused), '"reason":"stale"');
          assert.include(failureOf(refused), `"staleReason":"${staleReason}"`);
          assert.deepEqual(yield* h.messages, before);
          assert.lengthOf(yield* h.codexTurns, 0);
          assert.deepEqual(yield* h.uploads, { pending: 1, claimed: 0 });
          // The approval the user gave stays as it was.
          assert.deepInclude(yield* h.pending, { planId: "plan-a", status: "awaiting_consent" });
        }),
      ),
  );

  it.live("cancels a pending approval once, after which it cannot send", () =>
    withConsent("cancel", (h) =>
      Effect.gen(function* () {
        const command = send("Switch 1", CODEX_MODEL_SELECTION);
        yield* h.provide(h.consent.preview({ command, planId: "plan-a" }));
        assert.deepEqual(yield* h.consent.cancel({ threadId, planId: "plan-other" }), {
          cancelled: false,
        });
        assert.deepInclude(yield* h.pending, { planId: "plan-a" });
        assert.deepEqual(yield* h.consent.cancel({ threadId, planId: "plan-a" }), {
          cancelled: true,
        });
        assert.isNull(yield* h.pending);
        assert.deepEqual(yield* h.consent.cancel({ threadId, planId: "plan-a" }), {
          cancelled: false,
        });
        const refused = yield* Effect.exit(
          h.provide(h.consent.send({ command, planId: "plan-a", revisedPlanId: "plan-b" })),
        );
        assert.include(failureOf(refused), '"staleReason":"reservation"');
        assert.lengthOf(yield* h.codexTurns, 0);
      }),
    ),
  );
});
