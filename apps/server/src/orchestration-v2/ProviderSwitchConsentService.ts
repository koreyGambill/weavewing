import {
  OrchestrationV2ProviderSwitchError,
  type OrchestrationV2ProviderSwitchPreview,
  type OrchestrationV2RpcSchemas,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type * as ServerConfig from "../config.ts";
import type * as DocumentText from "../provider/DocumentText.ts";
import type { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import { AttachmentClaimError } from "./AttachmentClaims.ts";
import type { ContextHandoffProposal } from "./ContextHandoffDelivery.ts";
import { cancelPendingProviderSwitch, readPendingProviderSwitch } from "./PendingProviderSwitch.ts";
import {
  dispatchApprovedProviderSwitch,
  ProviderSwitchConsentRevisedError,
  ProviderSwitchConsentStaleError,
  proposeProviderSwitch,
} from "./ProviderSwitchConsent.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { outsideSource } from "../profiles/wordsOf.ts";
import { userFacingDispatchErrorMessage } from "./UserFacingErrors.ts";

type Schemas = typeof OrchestrationV2RpcSchemas;
type PreviewInput = Schemas["previewProviderSwitch"]["input"]["Type"];
type PreviewOutput = Schemas["previewProviderSwitch"]["output"]["Type"];
type SendInput = Schemas["sendApprovedProviderSwitch"]["input"]["Type"];
type SendOutput = Schemas["sendApprovedProviderSwitch"]["output"]["Type"];
type CancelInput = Schemas["cancelProviderSwitch"]["input"]["Type"];
type CancelOutput = Schemas["cancelProviderSwitch"]["output"]["Type"];
type SwitchCommand = PreviewInput["command"];

/**
 * What a send needs from the request it serves: the attachment store and files it claims, and
 * the workspace it records discussed notes in. The transport provides them, as for any send.
 */
export type ProviderSwitchSendServices =
  | DocumentText.DocumentText
  | ThreadWorkspace
  | FileSystem.FileSystem
  | ServerConfig.ServerConfig;

export class ProviderSwitchConsentService extends Context.Service<
  ProviderSwitchConsentService,
  {
    readonly preview: (
      input: PreviewInput,
    ) => Effect.Effect<
      PreviewOutput,
      OrchestrationV2ProviderSwitchError,
      ServerConfig.ServerConfig
    >;
    readonly send: (
      input: SendInput,
    ) => Effect.Effect<SendOutput, OrchestrationV2ProviderSwitchError, ProviderSwitchSendServices>;
    readonly cancel: (
      input: CancelInput,
    ) => Effect.Effect<CancelOutput, OrchestrationV2ProviderSwitchError>;
  }
>()("weave/orchestration-v2/ProviderSwitchConsentService") {}

const isStale = Schema.is(ProviderSwitchConsentStaleError);
const isRevised = Schema.is(ProviderSwitchConsentRevisedError);
const isAttachment = Schema.is(AttachmentClaimError);

/** The send as every user send is admitted: server-only fields are dropped. */
const asUserSend = (command: SwitchCommand): SwitchCommand => {
  const admitted = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: outsideSource(command.creationSource),
  });
  return admitted.type === "message.dispatch" ? admitted : command;
};

/** The approved history as the client shows it; carried item IDs stay on the server. */
export const switchPreview = (
  planId: string,
  proposal: Omit<ContextHandoffProposal, "carriedItemIds">,
  planning?: Pick<OrchestrationV2ProviderSwitchPreview, "sizing" | "provisional" | "sources">,
): OrchestrationV2ProviderSwitchPreview => ({
  planId,
  route: proposal.route,
  carry: proposal.carry,
  historyBudgetTokens: proposal.historyBudgetTokens,
  inlineLimitApplied: proposal.inlineLimitApplied,
  coverage: proposal.coverage,
  ...(planning?.sizing === undefined ? {} : { sizing: planning.sizing }),
  ...(planning?.provisional === undefined ? {} : { provisional: planning.provisional }),
  ...(planning?.sources === undefined ? {} : { sources: planning.sources }),
});

/** Maps a consent failure to what the client can act on: preview again, re-attach, or retry. */
export const switchError = (cause: unknown) =>
  isStale(cause)
    ? new OrchestrationV2ProviderSwitchError({ reason: "stale", staleReason: cause.reason, cause })
    : isAttachment(cause)
      ? new OrchestrationV2ProviderSwitchError({
          reason: "attachment",
          detail: cause.message,
          cause,
        })
      : new OrchestrationV2ProviderSwitchError({
          reason: "failed",
          ...((detail) => (detail === undefined ? {} : { detail }))(
            userFacingDispatchErrorMessage(cause),
          ),
          cause,
        });

const make = Effect.fn("ProviderSwitchConsentService.make")(function* () {
  const services =
    yield* Effect.context<
      Exclude<
        | Effect.Services<ReturnType<typeof proposeProviderSwitch>>
        | Effect.Services<ReturnType<typeof dispatchApprovedProviderSwitch>>,
        ProviderSwitchSendServices
      >
    >();

  const preview = Effect.fn("ProviderSwitchConsentService.preview")(
    function* (input: PreviewInput) {
      const proposed = yield* proposeProviderSwitch({
        command: asUserSend(input.command),
        planId: input.planId,
      });
      switch (proposed.type) {
        case "no_switch":
        case "not_saved":
          return { type: proposed.type };
        case "not_approvable": {
          const [first] = proposed.plan.routes;
          return {
            type: "not_approvable" as const,
            outcome:
              first === undefined || first.outcome === "ready" ? "insufficient" : first.outcome,
            sizing: proposed.plan.sizing,
            provisional: proposed.plan.provisional,
          };
        }
        case "awaiting_consent": {
          const [first] = proposed.plan.routes;
          if (first?.outcome !== "ready") return { type: "no_switch" as const };
          return {
            type: "awaiting_consent" as const,
            preview: switchPreview(input.planId, first.proposal, {
              sizing: proposed.plan.sizing,
              provisional: proposed.plan.provisional,
              sources: first.sources,
            }),
          };
        }
      }
    },
    (effect) => effect.pipe(Effect.mapError(switchError), Effect.provide(services)),
  );

  const send = Effect.fn("ProviderSwitchConsentService.send")(
    function* (input: SendInput) {
      const command = asUserSend(input.command);
      return yield* dispatchApprovedProviderSwitch({
        command,
        planId: input.planId,
        revisedPlanId: input.revisedPlanId,
      }).pipe(
        Effect.map((result) => ({ type: "sent" as const, sequence: result.sequence })),
        Effect.catchIf(isRevised, (revised) =>
          Effect.gen(function* () {
            const saved = yield* readPendingProviderSwitch(command.threadId);
            if (saved?.status !== "awaiting_consent" || saved.planId !== revised.planId) {
              return yield* new ProviderSwitchConsentStaleError({ reason: "revision_not_saved" });
            }
            // The revision's sizing and sample come from the plan it was saved from.
            return {
              type: "revised" as const,
              preview: switchPreview(saved.planId, saved.proposal, revised),
            };
          }),
        ),
      );
    },
    (effect) => effect.pipe(Effect.mapError(switchError), Effect.provide(services)),
  );

  const cancel = Effect.fn("ProviderSwitchConsentService.cancel")(
    function* (input: CancelInput) {
      return { cancelled: yield* cancelPendingProviderSwitch(input) };
    },
    (effect) => effect.pipe(Effect.mapError(switchError), Effect.provide(services)),
  );

  return ProviderSwitchConsentService.of({ preview, send, cancel });
});

export const layer = Layer.effect(ProviderSwitchConsentService, make());
