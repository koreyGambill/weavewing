import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { projectTurnItemForDetail } from "../WireProjection.ts";
import { CommandId, MessageId, type ModelSelection, type RunId } from "@weave/contracts";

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
          if (preview.type !== "awaiting_consent") return;
          assert.isNotEmpty(preview.preview.sources);
          yield* h.lowerCodexWindow();
          const before = yield* h.messages;

          const revised = yield* h.provide(
            h.consent.send({ command, planId: "plan-a", revisedPlanId: "plan-b" }),
          );
          assert.equal(revised.type, "revised");
          if (revised.type !== "revised") return;
          assert.equal(revised.preview.planId, "plan-b");
          assert.isBelow(
            revised.preview.sizing!.budgetTokens,
            preview.preview.sizing!.budgetTokens,
          );
          assert.isNotEmpty(revised.preview.sources);
          const carried = new Set((yield* h.pending)!.proposal.carriedItemIds);
          for (const source of revised.preview.sources!) {
            assert.equal(source.disposition === "carried", carried.has(source.itemId));
            const item = yield* h.getTurnItem({ threadId: source.threadId, itemId: source.itemId });
            assert.isNotNull(item);
            assert.deepInclude(projectTurnItemForDetail(item!), {
              id: source.itemId,
              threadId,
              type: source.kind,
            });
          }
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

/** The send a client's Resume makes for a stopped run, choosing `modelSelection`. */
const resume = (runId: RunId, modelSelection: ModelSelection, attempt = "a"): SwitchCommand => ({
  ...send("", modelSelection),
  commandId: CommandId.make(`switch-consent:resume-${attempt}`),
  messageId: MessageId.make(`switch-consent:resume-${attempt}`),
  origin: { kind: "system", event: "manual continuation" },
  manualContinuationOfRunId: runId,
});

describe("provider switch consent for a manual resume", () => {
  const longRequest = `Request 6 ${"b".repeat(24_000)}`;
  const record = `Standing rule ${"r".repeat(24_000)}`;
  it.live.each([
    { name: "unsent", label: "stopped before its provider took the prompt", stop: "unsent" },
    {
      name: "unsent-long",
      label: "stopped before its provider took a long prompt",
      stop: "unsent",
      lastRequestText: longRequest,
    },
    {
      name: "accepted-native",
      label: "stopped mid-turn, to a destination that resumes natively",
      stop: "accepted",
      codexResumesTurns: true,
    },
    {
      name: "accepted-inline",
      label: "stopped mid-turn, to a destination that cannot resume natively",
      stop: "accepted",
    },
    {
      name: "accepted-native-record",
      label: "stopped mid-turn with a thread record, to a destination that resumes natively",
      stop: "accepted",
      codexResumesTurns: true,
      recordText: record,
    },
    {
      name: "accepted-inline-record",
      label: "stopped mid-turn with a thread record, to a destination that cannot resume natively",
      stop: "accepted",
      recordText: record,
    },
    {
      name: "accepted-existing-native-record",
      label: "back in a nearly full native conversation, stopped mid-turn with a thread record",
      stop: "accepted",
      codexResumesTurns: true,
      codexFirstUsedTokens: 4_000,
      recordText: `Standing rule ${"r".repeat(40_000)}`,
    },
  ] as const)(
    "previews a resume that switches provider for a run $label, then sends it once",
    ({ name, stop, ...options }) =>
      withConsent(
        `resume-approve-${name}`,
        (h) =>
          Effect.gen(function* () {
            const command = resume(h.stoppedRunId!, CODEX_MODEL_SELECTION);
            const runsBefore = (yield* h.projection).runs.length;
            const earlierCodex = yield* h.codexTurns;
            const preview = yield* h.provide(h.consent.preview({ command, planId: "resume-a" }));
            assert.equal(preview.type, "awaiting_consent");
            assert.deepInclude(yield* h.pending, {
              planId: "resume-a",
              status: "awaiting_consent",
            });
            // Previewing starts nothing.
            assert.lengthOf((yield* h.projection).runs, runsBefore);
            assert.lengthOf(yield* h.codexTurns, earlierCodex.length);

            const sent = yield* h.provide(
              h.consent.send({ command, planId: "resume-a", revisedPlanId: "resume-b" }),
            );
            assert.equal(sent.type, "sent");
            yield* h.settle;
            const replayed = yield* h.provide(
              h.consent.send({ command, planId: "resume-a", revisedPlanId: "resume-b" }),
            );
            assert.deepEqual(replayed, sent);
            // Another Resume of the same stopped run is refused once this one ran.
            const again = yield* Effect.exit(
              h.dispatch(resume(h.stoppedRunId!, CODEX_MODEL_SELECTION, "again")),
            );
            assert.isTrue(Exit.isFailure(again));
            yield* h.settle;

            const projection = yield* h.projection;
            const resumed = projection.runs.filter(
              (run) => run.manualContinuationOfRunId === h.stoppedRunId,
            );
            assert.lengthOf(resumed, 1);
            const errors = projection.turnItems.flatMap((item) =>
              item.runId === resumed[0]!.id && item.type === "error"
                ? [`${item.title}: ${item.failure.message}`]
                : [],
            );
            assert.deepEqual(errors, []);
            assert.deepInclude(resumed[0]!, {
              status: "completed",
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
            });
            assert.equal(resumed[0]!.approvedSwitch?.planId, "resume-a");
            const codexTurns = (yield* h.codexTurns).slice(earlierCodex.length);
            assert.lengthOf(codexTurns, 1);
            assert.include(codexTurns[0]!.text, "ANSWER-5 ");
            if (earlierCodex.length > 0) {
              // The resume joins the native conversation Codex already had.
              assert.equal(codexTurns[0]!.nativeThreadId, earlierCodex.at(-1)!.nativeThreadId);
            }
            if (stop === "unsent") {
              // The stopped prompt never reached Claude, so the resume sends it.
              assert.isTrue(codexTurns[0]!.text.endsWith(options.lastRequestText ?? "Request 6"));
            }
            assert.isNull(yield* h.pending);
          }),
        { stopLastRun: stop, ...options },
      ),
  );

  it.live.each([
    { label: "on the same provider", to: CLAUDE_MODEL_SELECTION },
    { label: "to another provider without approval", to: CODEX_MODEL_SELECTION },
  ])("refuses a mid-turn resume $label that the destination cannot continue natively", ({ to }) =>
    withConsent(
      `resume-unsupported-${to.instanceId}`,
      (h) =>
        Effect.gen(function* () {
          const claudeBefore = (yield* h.claudeTurns).length;
          yield* h.dispatch(resume(h.stoppedRunId!, to));
          yield* h.settle;
          const projection = yield* h.projection;
          const resumed = projection.runs.find(
            (run) => run.manualContinuationOfRunId === h.stoppedRunId,
          );
          assert.equal(resumed?.status, "failed");
          assert.include(
            projection.turnItems.flatMap((item) =>
              item.runId === resumed?.id && item.type === "error" ? [item.title] : [],
            ),
            "Native resume is unavailable",
          );
          // Nothing reached either provider, so no empty prompt was sent.
          assert.lengthOf(yield* h.claudeTurns, claudeBefore);
          assert.lengthOf(yield* h.codexTurns, 0);
        }),
      { stopLastRun: "accepted" },
    ),
  );

  it.live("refuses a resume approval sent for another send or with changed runtime settings", () =>
    withConsent(
      "resume-refused",
      (h) =>
        Effect.gen(function* () {
          const command = resume(h.stoppedRunId!, CODEX_MODEL_SELECTION);
          yield* h.provide(h.consent.preview({ command, planId: "resume-a" }));
          const runsBefore = (yield* h.projection).runs.length;
          const { manualContinuationOfRunId: _resumed, ...ordinary } = command;
          for (const other of [
            ordinary,
            { ...command, runtimeMode: "approval-required" as const },
          ]) {
            const refused = yield* Effect.exit(
              h.provide(
                h.consent.send({ command: other, planId: "resume-a", revisedPlanId: "resume-b" }),
              ),
            );
            assert.include(failureOf(refused), '"staleReason":"draft"');
          }
          assert.lengthOf((yield* h.projection).runs, runsBefore);
          assert.lengthOf(yield* h.codexTurns, 0);
          assert.deepInclude(yield* h.pending, { planId: "resume-a", status: "awaiting_consent" });
        }),
      { stopLastRun: "unsent" },
    ),
  );

  it.live(
    "returns a revision for a resume whose coverage drifted, then sends it once approved",
    () =>
      withConsent(
        "resume-revision",
        (h) =>
          Effect.gen(function* () {
            const command = resume(h.stoppedRunId!, CODEX_MODEL_SELECTION);
            yield* h.provide(h.consent.preview({ command, planId: "resume-a" }));
            yield* h.lowerCodexWindow(12_000);
            const runsBefore = (yield* h.projection).runs.length;
            const revised = yield* h.provide(
              h.consent.send({ command, planId: "resume-a", revisedPlanId: "resume-b" }),
            );
            assert.equal(revised.type, "revised");
            assert.lengthOf((yield* h.projection).runs, runsBefore);
            assert.lengthOf(yield* h.codexTurns, 0);

            assert.equal(
              (yield* h.provide(
                h.consent.send({ command, planId: "resume-b", revisedPlanId: "resume-c" }),
              )).type,
              "sent",
            );
            yield* h.settle;
            const resumed = (yield* h.projection).runs.filter(
              (run) => run.manualContinuationOfRunId === h.stoppedRunId,
            );
            assert.deepEqual(
              resumed.map((run) => run.approvedSwitch?.planId),
              ["resume-b"],
            );
            assert.lengthOf(yield* h.codexTurns, 1);
          }),
        { stopLastRun: "unsent" },
      ),
  );

  it.live("leaves a held queued run held when an approved resume switches provider", () =>
    withConsent(
      "resume-queued",
      (h) =>
        Effect.gen(function* () {
          const queued = () =>
            h.projection.pipe(
              Effect.map((projection) =>
                projection.runs
                  .filter((run) => run.status === "queued")
                  .map((run) => run.queueHeld === true),
              ),
            );
          assert.deepEqual(yield* queued(), [true]);
          const command = resume(h.stoppedRunId!, CODEX_MODEL_SELECTION);
          const preview = yield* h.provide(h.consent.preview({ command, planId: "resume-a" }));
          assert.equal(preview.type, "awaiting_consent");
          yield* h.provide(
            h.consent.send({ command, planId: "resume-a", revisedPlanId: "resume-b" }),
          );
          yield* h.settle;
          assert.lengthOf(yield* h.codexTurns, 1);
          // The client releases the queue after a resume, as it does without a switch.
          assert.deepEqual(yield* queued(), [true]);
        }),
      { stopLastRun: "unsent", queueBehindStop: true },
    ),
  );

  it.live(
    "resumes on the same provider without consent and leaves automatic resumes unplanned",
    () =>
      withConsent(
        "resume-same-provider",
        (h) =>
          Effect.gen(function* () {
            const runId = h.stoppedRunId!;
            const { manualContinuationOfRunId: _manual, ...switching } = resume(
              runId,
              CODEX_MODEL_SELECTION,
            );
            assert.isNull(yield* h.planSwitch({ ...switching, restartContinuationOfRunId: runId }));
            assert.isNull(
              yield* h.planSwitch({ ...switching, usageLimitContinuationOfRunId: runId }),
            );
            const command = resume(runId, CLAUDE_MODEL_SELECTION);
            assert.deepEqual(yield* h.provide(h.consent.preview({ command, planId: "resume-a" })), {
              type: "no_switch",
            });
            assert.isNull(yield* h.pending);
            const claudeBefore = (yield* h.claudeTurns).length;
            yield* h.dispatch(command);
            yield* h.settle;
            assert.lengthOf(yield* h.claudeTurns, claudeBefore + 1);
            assert.include((yield* h.claudeTurns).at(-1)!.text, "Request 6");
            assert.lengthOf(yield* h.codexTurns, 0);
          }),
        { stopLastRun: "unsent" },
      ),
  );
});
