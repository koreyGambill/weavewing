import {
  DEFAULT_SPEECH_POST_PROCESSING_PROMPT,
  type EnvironmentSpeechPostProcessingRequest,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { resolveProjectSettings } from "@weave/shared/projectSettings";
import {
  resolveSpeechPostProcessingModelSelection,
  settingsForThread,
} from "@weave/shared/serverSettings";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildTranscriptionPostProcessingPrompt } from "../textGeneration/TranscriptionPostProcessing.ts";
import { OpenProfile } from "../profiles/openProfile.ts";
import { applySpeechAliases } from "./customWords.ts";
import { SpeechOperationError } from "./SpeechService.ts";

export class SpeechPostProcessing extends Context.Service<
  SpeechPostProcessing,
  {
    readonly process: (
      input: EnvironmentSpeechPostProcessingRequest,
    ) => Effect.Effect<{ readonly text: string }, SpeechOperationError>;
  }
>()("weave/speech/postProcessing/SpeechPostProcessing") {}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  return SpeechPostProcessing.of({
    process: Effect.fn("SpeechPostProcessing.process")(
      function* (input) {
        if (input.transcript.trim().length === 0) return { text: input.transcript };
        // A supplied thread that cannot be read fails the cleanup: guessing a model could send the
        // text to a different provider.
        const thread =
          input.threadId === undefined
            ? null
            : yield* threads.getThreadShell(input.threadId).pipe(
                Effect.filterOrFail(
                  (shell): shell is NonNullable<typeof shell> => shell !== null,
                  () =>
                    new SpeechOperationError({
                      operation: "post-processing",
                      cause: "The thread being dictated into no longer exists.",
                    }),
                ),
              );
        const homeProfileId = yield* thread === null
          ? settingsService.namedHomeOfCaller.pipe(
              Effect.provideService(OpenProfile, input.homeProfileId),
            )
          : Effect.succeed(thread.homeProfileId);
        const environmentSettings = yield* settingsService.settingsOfHome({ homeProfileId });
        const settings = settingsForThread(
          resolveProjectSettings(environmentSettings, thread?.projectId ?? input.projectId ?? null)
            .settings,
          thread?.modelSelection,
        );
        const providers = yield* providerRegistry.getProviders;
        const { mode, customInstructions } = input.options.speechPostProcessingPrompt;
        const instructions =
          (mode === "custom" ? customInstructions.trim() : "") ||
          DEFAULT_SPEECH_POST_PROCESSING_PROMPT;
        // Providers run in a working directory; cleanup must not read a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-voice-cleanup-" });
        const generated = yield* textGeneration.generateTranscriptionPostProcessing({
          cwd,
          prompt: buildTranscriptionPostProcessingPrompt(
            instructions,
            input.transcript,
            input.draft,
            input.options.speechCorrectionWord,
          ),
          modelSelection: resolveSpeechPostProcessingModelSelection(settings, providers),
          homeProfileId,
        });
        const text = generated.transcription.trim();
        return {
          text:
            text.length > 0
              ? applySpeechAliases(text, input.options.speechCustomWords)
              : input.transcript,
        };
      },
      Effect.scoped,
      Effect.mapError((cause) => new SpeechOperationError({ operation: "post-processing", cause })),
    ),
  });
});

export const layer = Layer.effect(SpeechPostProcessing, make);
