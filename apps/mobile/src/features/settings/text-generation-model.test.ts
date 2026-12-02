import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_TEXT_GENERATION_MODEL_SELECTION,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  ProviderInstanceId,
  type ServerConfig,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { SettingsTarget } from "./settings-environment-filter";
import {
  resolveMobileSettingsTargets,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";
import {
  planTextGenerationModelSave,
  SAME_AS_THREAD_PATCH,
  textGenerationModelChoices,
  textGenerationModelState,
  textGenerationModelValue,
} from "./text-generation-model";

const firstId = "first" as EnvironmentId;
const secondId = "second" as EnvironmentId;
const project = "project" as ProjectId;
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const opencode = ProviderInstanceId.make("opencode");

type ModelFixture = {
  readonly slug: string;
  readonly name?: string;
  readonly supportsTextGeneration?: boolean;
};

function provider(
  instanceId: string,
  driver: string,
  models: readonly (string | ModelFixture)[],
  extra: Record<string, unknown> = {},
) {
  return {
    instanceId,
    driver,
    displayName: driver === "codex" ? "Codex" : "Claude",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: models.map((model) => {
      const fixture = typeof model === "string" ? { slug: model } : model;
      return { name: fixture.slug, isCustom: false, capabilities: null, ...fixture };
    }),
    ...extra,
  };
}

function environment(
  environmentId: EnvironmentId,
  providers: readonly ReturnType<typeof provider>[],
  settings: Partial<ServerSettings> = {},
  managedPolicy?: unknown,
): SettingsTarget {
  return {
    environmentId,
    label: environmentId === firstId ? "First" : "Second",
    serverConfig: {
      settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
      providers,
      ...(managedPolicy === undefined ? {} : { managedPolicy }),
      environment: { capabilities: { projectSettingsOverrides: true } },
    },
  } as unknown as SettingsTarget;
}

const standardProviders = [
  provider("codex", "codex", ["gpt-mini", "gpt-large"]),
  provider("claudeAgent", "claudeAgent", ["haiku"]),
];

function keys(environments: readonly SettingsTarget[], projectId: ProjectId | null = null) {
  return choicesFor(targetsFor(environments, projectId)).map((option) => option.key);
}

function targetsFor(environments: readonly SettingsTarget[], projectId: ProjectId | null = null) {
  return resolveMobileSettingsTargets(
    environments,
    projectId === null
      ? null
      : environments.map((entry) => ({ environmentId: entry.environmentId, id: projectId })),
  );
}

// Fixtures keep providers on the target's config; the app reads them from the full config atom.
function catalogOf(targets: readonly ScopedMobileSettingsTarget[]) {
  return new Map(
    targets.map((target) => [
      target.environment.environmentId,
      target.environment.serverConfig as unknown as ServerConfig,
    ]),
  );
}

const choicesFor = (targets: readonly ScopedMobileSettingsTarget[]) =>
  textGenerationModelChoices(targets, catalogOf(targets));

const stateFor = (targets: readonly ScopedMobileSettingsTarget[]) =>
  textGenerationModelState(targets, choicesFor(targets), catalogOf(targets));

const explicit = (selection: ModelSelection): Partial<ServerSettings> => ({
  textGenerationFollowsThread: false,
  textGenerationModelSelection: selection,
});

describe("text generation model choices", () => {
  it("waits for checkout model discovery before offering an OpenCode model", () => {
    const workspaceRoot = "/fixture/checkout";
    const checkoutModel = provider("opencode", "opencode", ["checkout-model"]).models[0];
    const targetFor = (extra: Record<string, unknown>) =>
      environment(firstId, [provider("opencode", "opencode", ["machine-model"], extra)], {
        providerInstances: {
          ...DEFAULT_SERVER_SETTINGS.providerInstances,
          [opencode]: {
            ...DEFAULT_SERVER_SETTINGS.providerInstances[opencode]!,
            enabled: true,
          },
        },
      });
    const scoped = (target: SettingsTarget) =>
      resolveMobileSettingsTargets(
        [target],
        [{ environmentId: firstId, id: project, workspaceRoot }],
      );
    const catalog = (targets: ReturnType<typeof scoped>) =>
      new Map(
        [...catalogOf(targets)].map(([id, config]) => [
          id,
          {
            ...config,
            environment: {
              ...config.environment,
              capabilities: {
                ...config.environment.capabilities,
                providerWorkspaceSnapshotsOnDemand: true,
              },
            },
          },
        ]),
      );
    const choices = (target: SettingsTarget) => {
      const targets = scoped(target);
      return textGenerationModelChoices(targets, catalog(targets)).map((option) => option.key);
    };
    const pending = { cwd: workspaceRoot, models: [checkoutModel], modelsPending: true };
    expect(choices(targetFor({}))).toEqual([]);
    expect(choices(targetFor({ workspaceSnapshots: [pending] }))).toEqual([]);
    expect(
      choices(
        targetFor({
          workspaceSnapshots: [{ ...pending, modelsPending: false, slashCommandsPending: true }],
        }),
      ),
    ).toEqual(["opencode:checkout-model"]);
    const scan = {
      cwd: workspaceRoot,
      checkedAt: "2026-01-01T00:00:00.000Z",
      slashCommands: [],
      skills: [],
    };
    const settled = scoped(targetFor({ workspaceSnapshots: [scan] }));
    const [option] = textGenerationModelChoices(settled, catalog(settled));
    expect(option?.key).toBe("opencode:machine-model");
    if (option === undefined) throw new Error("Machine model missing after checkout discovery");

    const failed = targetFor({ workspaceSnapshots: [{ ...scan, slashCommandsPending: true }] });
    const targets = scoped(failed);
    const targetsKey = `${firstId}:${project}`;
    expect.soft(choices(failed)).toEqual([]);
    expect(
      planTextGenerationModelSave({
        targets,
        catalog: catalog(targets),
        targetsKey,
        openedTargetsKey: targetsKey,
        projectSelected: true,
        pick: { kind: "model", option },
        canWrite: () => true,
      }),
    ).toHaveProperty("error");
  });

  it("offers only models every selected environment lists on the same instance and driver", () => {
    expect(
      keys([
        environment(firstId, standardProviders),
        environment(secondId, [
          provider("codex", "codex", ["gpt-mini"]),
          // Same id, different driver: the server would run something else here.
          provider("claudeAgent", "opencode", ["haiku"]),
        ]),
      ]),
    ).toEqual(["codex:gpt-mini"]);
  });

  it("offers nothing while a selected environment's catalog has not loaded", () => {
    const targets = targetsFor([
      environment(firstId, standardProviders),
      environment(secondId, standardProviders),
    ]);
    const firstOnly = new Map([...catalogOf(targets)].slice(0, 1));
    expect(textGenerationModelChoices(targets, firstOnly)).toEqual([]);
    expect(textGenerationModelChoices(targets.slice(0, 1), firstOnly)).toHaveLength(3);
  });

  it("drops providers and models that cannot write text", () => {
    expect(
      keys([
        environment(firstId, [
          provider("codex", "codex", [
            "gpt-mini",
            { slug: "gpt-realtime", supportsTextGeneration: false },
          ]),
          provider("claudeAgent", "claudeAgent", ["haiku"], { supportsTextGeneration: false }),
        ]),
      ]),
    ).toEqual(["codex:gpt-mini"]);
  });

  it("drops unavailable, signed-out and uninstalled providers", () => {
    expect(
      keys([
        environment(firstId, [
          provider("codex", "codex", ["gpt-mini"], { availability: "unavailable" }),
          provider("claudeAgent", "claudeAgent", ["haiku"], {
            auth: { status: "unauthenticated" },
          }),
        ]),
      ]),
    ).toEqual([]);
    expect(
      keys([
        environment(firstId, [provider("codex", "codex", ["gpt-mini"], { installed: false })]),
      ]),
    ).toEqual([]);
  });

  it("drops a provider the project turns off and a driver the managed policy disallows", () => {
    const projectOff = environment(firstId, standardProviders, {
      projectSettingsOverrides: {
        [project]: { providerInstances: { [codex]: { enabled: false } } },
      },
    } as Partial<ServerSettings>);
    expect(keys([projectOff], project)).toEqual(["claudeAgent:haiku"]);
    expect(keys([projectOff])).toEqual(["codex:gpt-mini", "codex:gpt-large", "claudeAgent:haiku"]);

    const policy = {
      organization: "Example Corp",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: ["codex"] } },
    };
    expect(keys([environment(firstId, standardProviders, {}, policy)])).toEqual([
      "codex:gpt-mini",
      "codex:gpt-large",
    ]);
  });

  it("drops a provider instance a text generator with the same id replaces", () => {
    expect(
      keys([
        environment(firstId, standardProviders, {
          textGenerators: {
            [codex]: {
              kind: "openaiCompatible",
              baseUrl: "https://api.openai.com/v1",
              apiKey: "",
              enabled: true,
            },
          },
        } as Partial<ServerSettings>),
      ]),
    ).toEqual(["claudeAgent:haiku"]);
  });
});

describe("text generation model state", () => {
  it("shows a stored project model even when its disabled provider makes it fall back", () => {
    const value = environment(firstId, standardProviders, {
      ...explicit({ instanceId: claude, model: "haiku" }),
      projectSettingsOverrides: {
        [project]: {
          ...explicit({ instanceId: codex, model: "gpt-mini" }),
          providerInstances: { [codex]: { enabled: false } },
        },
      },
    } as Partial<ServerSettings>);
    expect(textGenerationModelValue(stateFor(targetsFor([value], project)))).toBe(
      "gpt-mini · Codex (unavailable)",
    );
  });

  it("reads the server default as Same as the thread", () => {
    const targets = targetsFor([environment(firstId, standardProviders)]);
    const state = stateFor(targets);
    expect(state).toEqual({ kind: "thread" });
    expect(textGenerationModelValue(state)).toBe("Same as the thread");
  });

  it("treats the default selection with follows-thread off as an explicit model", () => {
    const targets = targetsFor([
      environment(
        firstId,
        [provider("codex", "codex", [DEFAULT_TEXT_GENERATION_MODEL_SELECTION.model])],
        {
          textGenerationFollowsThread: false,
        },
      ),
    ]);
    expect(stateFor(targets)).toMatchObject({
      kind: "model",
      selection: DEFAULT_TEXT_GENERATION_MODEL_SELECTION,
      available: true,
    });
  });

  it("shows Mixed when one environment follows the thread and another picked a model", () => {
    const targets = targetsFor([
      environment(firstId, standardProviders),
      environment(secondId, standardProviders, explicit({ instanceId: claude, model: "haiku" })),
    ]);
    const state = stateFor(targets);
    expect(state).toEqual({ kind: "mixed" });
    expect(textGenerationModelValue(state)).toBe("Mixed");
  });

  it("names a matching explicit model by model and provider", () => {
    // Each environment decodes its own copy, so equal selections are separate objects.
    const targets = targetsFor([
      environment(firstId, standardProviders, explicit({ instanceId: claude, model: "haiku" })),
      environment(secondId, standardProviders, explicit({ instanceId: claude, model: "haiku" })),
    ]);
    expect(textGenerationModelValue(stateFor(targets))).toBe("haiku · Claude");
  });

  it("keeps an unknown saved model or text generator displayable and marks it unavailable", () => {
    const unknown = targetsFor([
      environment(
        firstId,
        standardProviders,
        explicit({ instanceId: codex, model: "gpt-retired" }),
      ),
    ]);
    expect(textGenerationModelValue(stateFor(unknown))).toBe("gpt-retired · Codex (unavailable)");

    const generatorId = ProviderInstanceId.make("openrouter");
    const generator = targetsFor([
      environment(firstId, standardProviders, {
        ...explicit({ instanceId: generatorId, model: "meta/llama" }),
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            label: "OpenRouter",
            baseUrl: "https://openrouter.ai/api/v1",
            apiKey: "",
            enabled: true,
          },
        },
      } as Partial<ServerSettings>),
    ]);
    const state = stateFor(generator);
    expect(state).toMatchObject({ kind: "model", available: false });
    expect(textGenerationModelValue(state)).toBe("meta/llama · OpenRouter (unavailable)");
  });
});

describe("text generation model save", () => {
  const plan = (
    environments: readonly SettingsTarget[],
    pick: Parameters<typeof planTextGenerationModelSave>[0]["pick"],
    options: {
      readonly projectId?: ProjectId | null;
      readonly writable?: (environmentId: EnvironmentId) => boolean;
      readonly openedTargetsKey?: string;
    } = {},
  ) => {
    const targets = targetsFor(environments, options.projectId ?? null);
    const targetsKey = targets
      .map((target) => `${target.environment.environmentId}:${target.projectId}`)
      .join(",");
    return planTextGenerationModelSave({
      targets,
      catalog: catalogOf(targets),
      targetsKey,
      openedTargetsKey: options.openedTargetsKey ?? targetsKey,
      projectSelected: (options.projectId ?? null) !== null,
      pick,
      canWrite: options.writable ?? (() => true),
    });
  };
  const modelPick = (environments: readonly SettingsTarget[], key: string) => {
    const option = choicesFor(targetsFor(environments)).find((choice) => choice.key === key);
    if (!option) throw new Error(`missing choice ${key}`);
    return { kind: "model" as const, option };
  };

  it("writes the whole selection with follows-thread off to each environment", () => {
    const environments = [
      environment(firstId, standardProviders),
      environment(secondId, standardProviders),
    ];
    const patch = {
      textGenerationFollowsThread: false,
      textGenerationModelSelection: { instanceId: codex, model: "gpt-mini" },
    };
    expect(plan(environments, modelPick(environments, "codex:gpt-mini"))).toEqual({
      writes: [
        { environmentId: firstId, patch },
        { environmentId: secondId, patch },
      ],
    });
  });

  it("restores the server default for Same as the thread", () => {
    const environments = [
      environment(firstId, standardProviders, explicit({ instanceId: claude, model: "haiku" })),
    ];
    expect(plan(environments, { kind: "thread" })).toEqual({
      writes: [{ environmentId: firstId, patch: SAME_AS_THREAD_PATCH }],
    });
    expect(SAME_AS_THREAD_PATCH).toEqual({
      textGenerationModelSelection: DEFAULT_TEXT_GENERATION_MODEL_SELECTION,
      textGenerationFollowsThread: true,
    });
  });

  it("keeps saved options when the saved model is picked again, and drops them for another model", () => {
    const saved = {
      instanceId: codex,
      model: "gpt-mini",
      options: [{ id: "reasoningEffort", value: "low" }],
    };
    const environments = [environment(firstId, standardProviders, explicit(saved))];
    expect(plan(environments, modelPick(environments, "codex:gpt-mini"))).toMatchObject({
      writes: [{ patch: { textGenerationModelSelection: saved } }],
    });
    expect(plan(environments, modelPick(environments, "codex:gpt-large"))).toMatchObject({
      writes: [
        { patch: { textGenerationModelSelection: { instanceId: codex, model: "gpt-large" } } },
      ],
    });
  });

  it("keeps each target's own options when re-picking the same model", () => {
    const low = {
      instanceId: codex,
      model: "gpt-mini",
      options: [{ id: "reasoningEffort", value: "low" }],
    };
    const high = { ...low, options: [{ id: "reasoningEffort", value: "high" }] };
    const environments = [
      environment(firstId, standardProviders, explicit(low)),
      environment(secondId, standardProviders, explicit(high)),
    ];
    expect(plan(environments, modelPick(environments, "codex:gpt-mini"))).toMatchObject({
      writes: [
        { patch: { textGenerationModelSelection: low } },
        { patch: { textGenerationModelSelection: high } },
      ],
    });
  });

  it("refuses an ineffective follow-thread reset with a disabled project default provider", () => {
    const value = environment(firstId, standardProviders, {
      ...explicit({ instanceId: claude, model: "haiku" }),
      projectSettingsOverrides: {
        [project]: { providerInstances: { [codex]: { enabled: false } } },
      },
    } as Partial<ServerSettings>);
    expect(plan([value], { kind: "thread" }, { projectId: project })).toHaveProperty("error");
  });

  it("writes a project's override and keeps its unrelated override keys", () => {
    const environments = [
      environment(firstId, standardProviders, {
        projectSettingsOverrides: {
          [project]: { threadTitleInstructions: "Lead with the ticket." },
        },
      } as Partial<ServerSettings>),
    ];
    expect(
      plan(environments, modelPick(environments, "claudeAgent:haiku"), { projectId: project }),
    ).toEqual({
      writes: [
        {
          environmentId: firstId,
          patch: {
            projectSettingsOverrides: {
              [project]: {
                threadTitleInstructions: "Lead with the ticket.",
                textGenerationFollowsThread: false,
                textGenerationModelSelection: { instanceId: claude, model: "haiku" },
              },
            },
          },
        },
      ],
    });
  });

  it("refuses when an environment lost settings write access", () => {
    const environments = [
      environment(firstId, standardProviders),
      environment(secondId, standardProviders),
    ];
    expect(
      plan(
        environments,
        { kind: "thread" },
        { writable: (environmentId) => environmentId === firstId },
      ),
    ).toEqual({ error: "This connection can’t change settings on every selected environment." });
  });

  it("refuses when the selected targets changed after the picker opened", () => {
    const environments = [environment(firstId, standardProviders)];
    expect(
      plan(environments, { kind: "thread" }, { openedTargetsKey: "first:null,second:null" }),
    ).toEqual({
      error: "The selected environments or project changed. Choose the model again.",
    });
  });

  it("refuses when a managed policy locks the text generation model", () => {
    const environments = [
      environment(
        firstId,
        standardProviders,
        {},
        {
          organization: "Example Corp",
          lockedSettings: ["textGenerationModelSelection"],
        },
      ),
    ];
    expect(plan(environments, { kind: "thread" })).toEqual({ error: "Managed by Example Corp." });
  });

  it("refuses a model the destination no longer offers", () => {
    const opened = [environment(firstId, standardProviders)];
    const pick = modelPick(opened, "claudeAgent:haiku");
    const now = [
      environment(firstId, [
        ...standardProviders.slice(0, 1),
        provider("claudeAgent", "claudeAgent", ["haiku"], { auth: { status: "unauthenticated" } }),
      ]),
    ];
    expect(plan(now, pick)).toEqual({
      error: "haiku is no longer available on every selected target.",
    });
  });

  it("refuses a pick when the same instance and model now have a different driver", () => {
    const pick = modelPick([environment(firstId, standardProviders)], "claudeAgent:haiku");
    const now = [environment(firstId, [provider("claudeAgent", "codex", ["haiku"])])];
    expect(plan(now, pick)).toEqual({
      error: "haiku is no longer available on every selected target.",
    });
  });
});
