import type { OrchestrationV2Command } from "@weave/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  claimPendingProviderSwitch,
  fingerprintProviderSwitchDraft,
  readPendingProviderSwitch,
  savePendingProviderSwitch,
} from "./PendingProviderSwitch.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";

type SwitchCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type SwitchDraft = Parameters<typeof fingerprintProviderSwitchDraft>[0];

/** The approval no longer matches the thread; nothing was written. */
export class ProviderSwitchConsentStaleError extends Schema.TaggedError<ProviderSwitchConsentStaleError>()(
  "ProviderSwitchConsentStaleError",
  { reason: Schema.String },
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

const planFor = Effect.fn("ProviderSwitchConsent.planFor")(function* (
  command: SwitchCommand,
  planId: string,
  planned: Effect.Success<ReturnType<Orchestrator.OrchestratorV2Shape["planProviderSwitch"]>>,
) {
  if (planned === null || command.modelSelection === undefined) return null;
  const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
  const target = yield* (yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2).get(
    command.modelSelection.instanceId,
  );
  return yield* turnStart.planSwitch({
    threadId: command.threadId,
    planId,
    runId: planned.runId,
    planned: planned.events,
    target,
  });
});

/**
 * Plans a switch send and, when its first route has a payload to approve, saves it as awaiting
 * consent bound to the draft, the source history and the exact payload digest.
 */
export const proposeProviderSwitch = Effect.fn("ProviderSwitchConsent.propose")(function* (input: {
  readonly command: SwitchCommand;
  readonly draft: SwitchDraft;
  readonly planId: string;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const plan = yield* planFor(
    input.command,
    input.planId,
    yield* orchestrator.planProviderSwitch(input.command),
  );
  if (plan === null) return { type: "no_switch" as const };
  const [first] = plan.routes;
  if (first?.outcome !== "ready") return { type: "not_approvable" as const, plan };
  const saved = yield* savePendingProviderSwitch({
    threadId: input.command.threadId,
    planId: input.planId,
    draftFingerprint: yield* fingerprintProviderSwitchDraft(input.draft).pipe(
      Effect.provide(Digest.layerWebCrypto),
    ),
    historyRevision: plan.sourceDigest,
    proposal: { ...first.proposal, payloadDigest: first.payloadDigest },
  });
  return saved ? { type: "awaiting_consent" as const, plan } : { type: "not_saved" as const, plan };
});

/**
 * Sends an approved switch. Under the thread's dispatch lock and before any write it re-plans with
 * the approved plan ID, requires the same route, source history and payload digest, and claims the
 * reservation; a difference saves the revised plan for fresh consent instead of sending. An
 * unconfirmed native delivery is never retried here.
 */
export const dispatchApprovedProviderSwitch = Effect.fn("ProviderSwitchConsent.dispatchApproved")(
  function* (input: {
    readonly command: SwitchCommand;
    readonly draft: SwitchDraft;
    readonly planId: string;
    readonly revisedPlanId: string;
  }) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
    const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    const serverConfig = yield* ServerConfig.ServerConfig;
    const { command } = input;
    const fail = (cause: ProviderSwitchConsentStaleError | ProviderSwitchConsentRevisedError) =>
      new Orchestrator.OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    const verify = Effect.fn("ProviderSwitchConsent.verify")(
      function* (planned: {
        readonly runId: Parameters<typeof turnStart.planSwitch>[0]["runId"];
        readonly events: Parameters<typeof turnStart.planSwitch>[0]["planned"];
      }) {
        const saved = yield* readPendingProviderSwitch(command.threadId);
        if (saved?.status !== "awaiting_consent" || saved.planId !== input.planId) {
          return yield* fail(new ProviderSwitchConsentStaleError({ reason: "reservation" }));
        }
        const plan = yield* planFor(command, input.planId, planned).pipe(
          Effect.provideService(ProviderTurnStart.ProviderTurnStartServiceV2, turnStart),
          Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
        );
        const [first] = plan?.routes ?? [];
        if (plan === null || first === undefined || first.outcome === "uncertain_delivery") {
          return yield* fail(new ProviderSwitchConsentStaleError({ reason: "uncertain" }));
        }
        const unchanged =
          first.outcome === "ready" &&
          first.route === saved.proposal.route &&
          first.payloadDigest === saved.proposal.payloadDigest &&
          plan.sourceDigest === saved.historyRevision;
        if (!unchanged) {
          if (first.outcome === "ready") {
            const revised = yield* planFor(command, input.revisedPlanId, planned).pipe(
              Effect.provideService(ProviderTurnStart.ProviderTurnStartServiceV2, turnStart),
              Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
            );
            const [revisedFirst] = revised?.routes ?? [];
            if (revised !== null && revisedFirst?.outcome === "ready") {
              yield* savePendingProviderSwitch({
                threadId: command.threadId,
                planId: input.revisedPlanId,
                draftFingerprint: saved.draftFingerprint,
                historyRevision: revised.sourceDigest,
                proposal: { ...revisedFirst.proposal, payloadDigest: revisedFirst.payloadDigest },
              });
              return yield* fail(
                new ProviderSwitchConsentRevisedError({ planId: input.revisedPlanId }),
              );
            }
          }
          return yield* fail(new ProviderSwitchConsentStaleError({ reason: "history" }));
        }
        const claimed = yield* claimPendingProviderSwitch({
          threadId: command.threadId,
          planId: input.planId,
          draft: input.draft,
          historyRevision: plan.sourceDigest,
        });
        if (!claimed) return yield* fail(new ProviderSwitchConsentStaleError({ reason: "draft" }));
        return {
          planId: input.planId,
          carriedItemIds: saved.proposal.carriedItemIds,
          sourceDigest: plan.sourceDigest,
          payloadDigest: saved.proposal.payloadDigest,
        };
      },
      (effect) =>
        effect.pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(ServerConfig.ServerConfig, serverConfig),
          Effect.provide(Digest.layerWebCrypto),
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
