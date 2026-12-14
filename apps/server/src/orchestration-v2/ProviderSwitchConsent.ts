import type { OrchestrationV2Command } from "@weave/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "./Orchestrator.ts";
import {
  fingerprintProviderSwitchDraft,
  readPendingProviderSwitch,
  savePendingProviderSwitch,
} from "./PendingProviderSwitch.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";

type SwitchCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type PlannedSend = NonNullable<
  Effect.Success<ReturnType<Orchestrator.OrchestratorV2Shape["planProviderSwitch"]>>
>;

/** The approval no longer matches the thread or the send; nothing was written. */
export class ProviderSwitchConsentStaleError extends Schema.TaggedError<ProviderSwitchConsentStaleError>()(
  "ProviderSwitchConsentStaleError",
  {
    reason: Schema.Literals([
      "reservation",
      "draft",
      "no_switch",
      "uncertain_delivery",
      "not_approvable",
      "revision_not_saved",
    ]),
  },
) {
  override get message() {
    return "The approved switch is no longer current. Preview the switch again.";
  }
}

/** Delivery would now send something other than what was approved; the revised plan awaits consent. */
export class ProviderSwitchConsentRevisedError extends Schema.TaggedError<ProviderSwitchConsentRevisedError>()(
  "ProviderSwitchConsentRevisedError",
  { planId: Schema.String },
) {
  override get message() {
    return "The switch would carry different history than you approved. Review the revised coverage.";
  }
}

const isStale = Schema.is(ProviderSwitchConsentStaleError);
const isRevised = Schema.is(ProviderSwitchConsentRevisedError);
const isDispatchError = Schema.is(Orchestrator.OrchestratorDispatchError);
const isOrchestratorError = Schema.is(Orchestrator.OrchestratorV2Error);

const plannedRun = (planned: PlannedSend) => {
  const run = planned.events.find((event) => event.type === "run.created");
  return run?.type === "run.created" ? run.payload : undefined;
};

/** The approval binds the exact send: its text, files, context, destination and carry. */
const draftFingerprint = (command: SwitchCommand, planned: PlannedSend) => {
  const target = plannedRun(planned)?.modelSelection ?? command.modelSelection;
  return target === undefined
    ? Effect.succeed("")
    : fingerprintProviderSwitchDraft({
        text: command.text,
        attachments: command.attachments,
        ...(command.context === undefined ? {} : { context: command.context }),
        target,
        carry: command.contextCarry ?? { mode: "whole" },
      }).pipe(Effect.provide(Digest.layerWebCrypto));
};

const planFor = Effect.fn("ProviderSwitchConsent.planFor")(function* (
  threadId: SwitchCommand["threadId"],
  planId: string,
  planned: PlannedSend,
) {
  const run = plannedRun(planned);
  if (run === undefined) return null;
  const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
  // The planned run names the destination, including a follow-up that omits its selection.
  const target = yield* (yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2).get(
    run.modelSelection.instanceId,
  );
  const plan = yield* turnStart.planSwitch({
    threadId,
    planId,
    runId: planned.runId,
    planned: planned.events,
    target,
  });
  return plan.routes.length === 0 ? null : plan;
});

/**
 * Plans a switch send and, when its first route has a payload to approve, saves it as awaiting
 * consent bound to the send, the source history and the exact payload digest.
 */
export const proposeProviderSwitch = Effect.fn("ProviderSwitchConsent.propose")(function* (input: {
  readonly command: SwitchCommand;
  readonly planId: string;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const planned = yield* orchestrator.planProviderSwitch(input.command);
  if (planned === null) return { type: "no_switch" as const };
  const plan = yield* planFor(input.command.threadId, input.planId, planned);
  if (plan === null) return { type: "no_switch" as const };
  const [first] = plan.routes;
  if (first?.outcome !== "ready") return { type: "not_approvable" as const, plan };
  const saved = yield* savePendingProviderSwitch({
    threadId: input.command.threadId,
    planId: input.planId,
    draftFingerprint: yield* draftFingerprint(input.command, planned),
    historyRevision: plan.sourceDigest,
    proposal: { ...first.proposal, payloadDigest: first.payloadDigest },
  });
  return saved ? { type: "awaiting_consent" as const, plan } : { type: "not_saved" as const, plan };
});

/**
 * Sends an approved switch. Under the dispatch lock and before any write, the send must match the
 * approved draft and re-plan to the same route and digests; the commit consumes the approval.
 * Changed coverage saves a revised plan for fresh consent; nothing is retried.
 */
export const dispatchApprovedProviderSwitch = Effect.fn("ProviderSwitchConsent.dispatchApproved")(
  function* (input: {
    readonly command: SwitchCommand;
    readonly planId: string;
    readonly revisedPlanId: string;
  }) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
    const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    const { command } = input;
    const stale = (reason: ProviderSwitchConsentStaleError["reason"]) =>
      new Orchestrator.OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: new ProviderSwitchConsentStaleError({ reason }),
      });
    const verify = Effect.fn("ProviderSwitchConsent.verify")(
      function* (planned: PlannedSend) {
        const saved = yield* readPendingProviderSwitch(command.threadId);
        if (saved?.status !== "awaiting_consent" || saved.planId !== input.planId) {
          return yield* stale("reservation");
        }
        // The original send, before uploads were claimed, is what the user approved.
        if ((yield* draftFingerprint(command, planned)) !== saved.draftFingerprint) {
          return yield* stale("draft");
        }
        const plan = yield* planFor(command.threadId, input.planId, planned);
        const [first] = plan?.routes ?? [];
        if (plan === null || first === undefined) return yield* stale("no_switch");
        if (first.outcome === "uncertain_delivery") return yield* stale("uncertain_delivery");
        if (first.outcome !== "ready") return yield* stale("not_approvable");
        if (
          first.route === saved.proposal.route &&
          first.payloadDigest === saved.proposal.payloadDigest &&
          plan.sourceDigest === saved.historyRevision
        ) {
          return {
            planId: input.planId,
            carriedItemIds: saved.proposal.carriedItemIds,
            sourceDigest: plan.sourceDigest,
            payloadDigest: saved.proposal.payloadDigest,
          };
        }
        const revised = yield* planFor(command.threadId, input.revisedPlanId, planned);
        const [revisedFirst] = revised?.routes ?? [];
        if (revised === null || revisedFirst?.outcome !== "ready") {
          return yield* stale("not_approvable");
        }
        const savedRevision = yield* savePendingProviderSwitch({
          threadId: command.threadId,
          planId: input.revisedPlanId,
          draftFingerprint: saved.draftFingerprint,
          historyRevision: revised.sourceDigest,
          proposal: { ...revisedFirst.proposal, payloadDigest: revisedFirst.payloadDigest },
        });
        if (!savedRevision) return yield* stale("revision_not_saved");
        return yield* new Orchestrator.OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: new ProviderSwitchConsentRevisedError({ planId: input.revisedPlanId }),
        });
      },
      (effect) =>
        effect.pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(ProviderTurnStart.ProviderTurnStartServiceV2, turnStart),
          Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
          Effect.mapError((cause) =>
            isDispatchError(cause)
              ? cause
              : new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                }),
          ),
        ),
    );
    // Uploads are claimed as any send claims them; a refused approval releases the copies only.
    return yield* ThreadMessageIntake.dispatchClaimingUploads(
      command,
      (claimed) =>
        orchestrator
          .dispatchApprovedProviderSwitch(claimed.type === "message.dispatch" ? claimed : command, {
            planId: input.planId,
            verify,
          })
          .pipe(
            Effect.catchTags({
              OrchestratorDispatchError: (
                error,
              ): Effect.Effect<
                never,
                | ProviderSwitchConsentStaleError
                | ProviderSwitchConsentRevisedError
                | Orchestrator.OrchestratorDispatchError
              > =>
                isStale(error.cause) || isRevised(error.cause)
                  ? Effect.fail(error.cause)
                  : Effect.fail(error),
            }),
          ),
      (error) =>
        isStale(error) ||
        isRevised(error) ||
        (isOrchestratorError(error) && ThreadMessageIntake.dispatchWasNotAccepted(error)),
    );
  },
);
