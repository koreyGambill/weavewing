import {
  DEFAULT_TEXT_GENERATION_MODEL_SELECTION,
  type EnvironmentId,
  isProviderAvailable,
  isProviderTextGenerationCapable,
  resolveTextGenerationSelectionEnabled,
  type ModelSelection,
  type ServerConfig,
  type ServerSettingsPatch,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import { followsThreadTextGeneration } from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";

import {
  buildModelOptions,
  type ModelOption,
  serverConfigForCwd,
  withStoredThreadModelOptions,
} from "../../lib/modelOptions";
import {
  managedSettingReason,
  planMobileScopedSettingsPatch,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";

export const TEXT_GENERATION_MODEL_KEYS = [
  "textGenerationModelSelection",
  "textGenerationFollowsThread",
] as const;

/** The value the server ships, under which each thread's own model writes its text. */
export const SAME_AS_THREAD_PATCH = {
  textGenerationModelSelection: DEFAULT_TEXT_GENERATION_MODEL_SELECTION,
  textGenerationFollowsThread: true,
} satisfies ServerSettingsPatch;

/** Each environment's full server config; Settings targets carry theirs without providers. */
export type ProviderCatalog = ReadonlyMap<EnvironmentId, ServerConfig>;

export type TextGenerationModelState =
  | { readonly kind: "thread" }
  | { readonly kind: "mixed" }
  | {
      readonly kind: "model";
      readonly selection: ModelSelection;
      readonly label: string;
      readonly available: boolean;
    };

function textGenerationChoicesFor(
  target: ScopedMobileSettingsTarget,
  catalog: ProviderCatalog,
): readonly ModelOption[] {
  const config = serverConfigForCwd(
    catalog.get(target.environment.environmentId),
    target.workspaceRoot ?? null,
  );
  if (config === undefined) return [];
  return buildModelOptions(config, null, undefined, target.projectId).filter((option) => {
    const { instanceId, model } = option.selection;
    // The server sends a text generator's work to it, even over a provider with the same id.
    if (textGeneratorForSelection(target.settings, instanceId) !== undefined) return false;
    const provider = config.providers.find((candidate) => candidate.instanceId === instanceId);
    return (
      provider !== undefined &&
      isProviderAvailable(provider) &&
      isProviderTextGenerationCapable(provider) &&
      provider.models.find((candidate) => candidate.slug === model)?.supportsTextGeneration !==
        false
    );
  });
}

/**
 * Models every target can run for text generation, as the first target lists them. A model
 * counts only when each target has it on an instance with the same id and driver.
 */
export function textGenerationModelChoices(
  targets: readonly ScopedMobileSettingsTarget[],
  catalog: ProviderCatalog,
): readonly ModelOption[] {
  const [first, ...rest] = targets.map((target) => textGenerationChoicesFor(target, catalog));
  if (first === undefined) return [];
  return first.filter((option) =>
    rest.every((choices) =>
      choices.some(
        (choice) => choice.key === option.key && choice.providerDriver === option.providerDriver,
      ),
    ),
  );
}

function ownSelection(target: ScopedMobileSettingsTarget): ModelSelection | null {
  const saved =
    target.projectId === null
      ? target.settings
      : target.environment.serverConfig.settings.projectSettingsOverrides[target.projectId];
  const selection =
    saved?.textGenerationModelSelection ?? target.settings.textGenerationModelSelection;
  return followsThreadTextGeneration({
    ...target.settings,
    textGenerationModelSelection: selection,
    textGenerationFollowsThread:
      saved?.textGenerationFollowsThread ?? target.settings.textGenerationFollowsThread,
  }) && followsThreadTextGeneration(target.settings)
    ? null
    : selection;
}

/** A saved selection no choice lists, named from whatever the first target still knows. */
function savedSelectionLabel(
  target: ScopedMobileSettingsTarget,
  selection: ModelSelection,
  catalog: ProviderCatalog,
) {
  const generator = textGeneratorForSelection(target.settings, selection.instanceId);
  const provider = serverConfigForCwd(
    catalog.get(target.environment.environmentId),
    target.workspaceRoot ?? null,
  )?.providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model =
    provider?.models.find((candidate) => candidate.slug === selection.model)?.name ??
    selection.model;
  const source =
    generator?.label ??
    provider?.displayName ??
    target.settings.providerInstances[selection.instanceId]?.displayName ??
    selection.instanceId;
  return `${model} · ${source}`;
}

export function textGenerationModelState(
  targets: readonly ScopedMobileSettingsTarget[],
  choices: readonly ModelOption[],
  catalog: ProviderCatalog,
): TextGenerationModelState {
  const [first, ...rest] = targets;
  if (first === undefined) return { kind: "mixed" };
  const selection = ownSelection(first);
  const uniform = rest.every((target) => {
    const other = ownSelection(target);
    return selection === null ? other === null : other !== null && Equal.equals(other, selection);
  });
  if (!uniform) return { kind: "mixed" };
  if (selection === null) return { kind: "thread" };
  const choice = choices.find(
    (option) =>
      option.selection.instanceId === selection.instanceId &&
      option.selection.model === selection.model,
  );
  return {
    kind: "model",
    selection,
    label: choice
      ? `${choice.label} · ${choice.providerLabel}`
      : savedSelectionLabel(first, selection, catalog),
    available: choice !== undefined,
  };
}

export function textGenerationModelValue(state: TextGenerationModelState): string {
  if (state.kind === "thread") return "Same as the thread";
  if (state.kind === "mixed") return "Mixed";
  return state.available ? state.label : `${state.label} (unavailable)`;
}

export type TextGenerationModelPick =
  | { readonly kind: "thread" }
  | { readonly kind: "model"; readonly option: ModelOption };

/**
 * The writes for a pick, after checking it against the targets as they are now: the same
 * destinations the picker opened with, each still writable, unmanaged, and able to run the model.
 */
export function planTextGenerationModelSave(input: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly catalog: ProviderCatalog;
  readonly openedTargetsKey: string;
  readonly targetsKey: string;
  readonly projectSelected: boolean;
  readonly pick: TextGenerationModelPick;
  readonly canWrite: (environmentId: EnvironmentId) => boolean;
}):
  | { readonly writes: ReturnType<typeof planMobileScopedSettingsPatch> }
  | { readonly error: string } {
  const { targets, pick } = input;
  if (targets.length === 0 || input.targetsKey !== input.openedTargetsKey) {
    return { error: "The selected environments or project changed. Choose the model again." };
  }
  if (!targets.every((target) => input.canWrite(target.environment.environmentId))) {
    return { error: "This connection can’t change settings on every selected environment." };
  }
  const managed = managedSettingReason(targets, ...TEXT_GENERATION_MODEL_KEYS);
  if (managed !== undefined) return { error: managed };
  if (pick.kind === "thread") {
    // Project resolution drops the default selection when its provider is disabled.
    // Inheriting a non-default selection would make the follow-thread flag ineffective.
    if (
      targets.some((target) => {
        const settings = target.environment.serverConfig.settings;
        return (
          target.projectId !== null &&
          !Equal.equals(
            settings.textGenerationModelSelection,
            DEFAULT_TEXT_GENERATION_MODEL_SELECTION,
          ) &&
          !resolveTextGenerationSelectionEnabled(
            settings,
            target.projectId,
            DEFAULT_TEXT_GENERATION_MODEL_SELECTION.instanceId,
          )
        );
      })
    ) {
      return {
        error:
          "This project cannot follow the thread with its current provider settings. Choose an available model or use the project defaults.",
      };
    }
    return {
      writes: planMobileScopedSettingsPatch(targets, input.projectSelected, SAME_AS_THREAD_PATCH),
    };
  } else {
    const choices = textGenerationModelChoices(targets, input.catalog);
    const choice = choices.find(
      (option) =>
        option.key === pick.option.key && option.providerDriver === pick.option.providerDriver,
    );
    if (!choice) {
      return { error: `${pick.option.label} is no longer available on every selected target.` };
    }
    return {
      writes: planMobileScopedSettingsPatch(targets, input.projectSelected, (target) => {
        const saved = ownSelection(target);
        return {
          textGenerationFollowsThread: false,
          textGenerationModelSelection:
            saved === null
              ? choice.selection
              : withStoredThreadModelOptions(choice.selection, saved),
        };
      }),
    };
  }
}
