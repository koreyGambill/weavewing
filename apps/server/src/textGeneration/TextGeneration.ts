import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ModelSelection, ProfileId, ProviderInstanceId } from "@weave/contracts";
import type { ProviderTextGeneration } from "@weave/provider-core/server/textGeneration";
import { TextGenerationError } from "@weave/contracts";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@weave/provider-core/server/driver";
import { signInRefusalMessage } from "../profiles/ProfileSettings.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@weave/provider-core/server/textGenerationOperations";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@weave/provider-core/server/textGeneration";

/**
 * What a provider can write, asked for by somebody: the text belongs to a profile, and only an
 * account that profile offers may see it. `homeProfileId` is undefined for the first profile.
 */
export type ProfileTextGeneration = {
  readonly [K in keyof ProviderTextGeneration]: NonNullable<ProviderTextGeneration[K]> extends (
    input: infer Input,
  ) => infer Result
    ? (input: Input & { readonly homeProfileId: ProfileId | undefined }) => Result
    : never;
};

export class TextGeneration extends Context.Service<TextGeneration, ProfileTextGeneration>()(
  "weave/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateMessageSummary"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing";

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const settings = yield* ServerSettings.ServerSettingsService;
  /** Whatever chose the model, no text goes to an account its profile leaves out: rather none. */
  const requireOffered = Effect.fn("TextGeneration.requireOffered")(function* (
    operation: TextGenerationOp | "generateNativeHandoffSummary",
    homeProfileId: ProfileId | undefined,
    instanceId: ProviderInstanceId,
  ) {
    const refusal = yield* settings.signInRefusal({ homeProfileId }, instanceId);
    if (refusal !== null)
      return yield* new TextGenerationError({ operation, detail: signInRefusalMessage(refusal) });
  });
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    {
      modelSelection: selection,
      homeProfileId,
    }: {
      readonly modelSelection: ModelSelection;
      readonly homeProfileId: ProfileId | undefined;
    },
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    yield* requireOffered(operation, homeProfileId, selection.instanceId);
    const textGenerator = yield* textGenerators.runner(selection.instanceId);
    if (textGenerator !== undefined) {
      // A review guide needs a coding agent that reads the checkout; no other vendor stands in.
      if (operation === "generateReviewGuide") {
        return yield* new TextGenerationError({
          operation,
          detail:
            "Review guides need a coding agent that can read the checkout. Pick Codex or Claude as the review guide model in Settings → Source control.",
        });
      }
      return yield* invoke(
        TextGenerationOperations.fromRunner("TextGenerator", textGenerator),
        selection,
      );
    }
    return yield* installationGate.execute(
      selection.instanceId,
      resolveInstance(registry, operation, selection.instanceId).pipe(
        Effect.flatMap((service) => invoke(service, selection)),
      ),
    );
  });
  return TextGeneration.of({
    generateNativeHandoffSummary: Effect.fn("TextGeneration.generateNativeHandoffSummary")(
      function* (input) {
        const operation = "generateNativeHandoffSummary";
        yield* requireOffered(operation, input.homeProfileId, input.modelSelection.instanceId);
        const instance = yield* registry.getInstance(input.modelSelection.instanceId);
        const generate = instance?.textGeneration.generateNativeHandoffSummary;
        if (!instance?.enabled || instance.driverKind !== input.sourceDriver || !generate) {
          return yield* new TextGenerationError({
            operation,
            detail: "This provider does not support tool-free native summary preparation.",
          });
        }
        return yield* installationGate.execute(input.modelSelection.instanceId, generate(input));
      },
    ),
    generateMessageSummary: Effect.fn("TextGeneration.generateMessageSummary")(function (input) {
      return generate("generateMessageSummary", input, (service, modelSelection) =>
        service.generateMessageSummary
          ? service.generateMessageSummary({ ...input, modelSelection })
          : Effect.fail(
              new TextGenerationError({
                operation: "generateMessageSummary",
                detail: `${modelSelection.instanceId} cannot summarize messages.`,
              }),
            ),
      );
    }),
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate("generateCommitMessage", input, (service, modelSelection) =>
        service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate("generatePrContent", input, (service, modelSelection) =>
        service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function (input) {
      return generate("generateBranchName", input, (service, modelSelection) =>
        service.generateBranchName({ ...input, modelSelection }),
      );
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate("generateReviewGuide", input, (service, modelSelection) =>
        service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate("generateTranscriptionPostProcessing", input, (service, modelSelection) =>
        service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate("generateThreadTitle", input, (textGeneration, modelSelection) =>
        Effect.gen(function* () {
          const linkedContext =
            input.linkedContext ??
            (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
              Effect.provideService(
                SourceControlProviderRegistry.SourceControlProviderRegistry,
                sourceControl,
              ),
            ));
          return yield* textGeneration.generateThreadTitle({
            ...input,
            linkedContext,
            modelSelection,
          });
        }),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
