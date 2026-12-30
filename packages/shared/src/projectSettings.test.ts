import {
  DEFAULT_SERVER_SETTINGS,
  type McpServerConfig,
  type ServerSettings,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createModelSelection } from "./model.ts";
import {
  clearProjectSettingsOverrides,
  hasProjectSettingsOverrides,
  resolveNewThreadEnvMode,
  resolveProjectSettings,
  resolveSendEnvMode,
  resolveWorktreeCleanup,
  worktreeCleanupDays,
  worktreeCleanupRules,
} from "./projectSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");

describe("resolveSendEnvMode", () => {
  // regression: #21404 non-git projects send from the current checkout, git repos keep their mode
  it.each(["local", "worktree"] as const)(
    "uses local for non-git projects requesting %s",
    (mode) => {
      expect(
        resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: false, worktreeProvider: "weave" }),
      ).toBe("local");
    },
  );

  it.each(["local", "worktree"] as const)("preserves %s for git repositories", (mode) => {
    expect(
      resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: true, worktreeProvider: "weave" }),
    ).toBe(mode);
    expect(
      resolveSendEnvMode({ requestedEnvMode: mode, isGitRepo: true, worktreeProvider: "xwing" }),
    ).toBe(mode);
  });

  it("sends from the checkout when worktreeProvider is off", () => {
    expect(
      resolveSendEnvMode({
        requestedEnvMode: "worktree",
        isGitRepo: true,
        worktreeProvider: "off",
      }),
    ).toBe("local");
  });
});

describe("resolveProjectSettings", () => {
  it("ignores an override left undefined by a forward-compatible decode", () => {
    const resolved = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        defaultRuntimeMode: "full-access",
        projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: undefined } as never },
      },
      projectId,
    );
    expect(resolved.settings.defaultRuntimeMode).toBe("full-access");
    expect(resolved.sources.defaultRuntimeMode).toBe("environment");
    expect(
      hasProjectSettingsOverrides({
        projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: undefined } as never },
      }),
    ).toBe(false);
  });

  it("applies overrides per key and reports their source", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      defaultAutoPull: true,
      sidebarAutoSettleAfterDays: 3,
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: false, sidebarAutoSettleAfterDays: null },
      },
    });
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.settings.defaultAutoPull).toBe(false);
    expect(resolved.settings.sidebarAutoSettleAfterDays).toBeNull();
    expect(resolved.settings.defaultThreadEnvMode).toBe(settings.defaultThreadEnvMode);
    expect(resolved.sources.defaultAutoPull).toBe("project");
    expect(resolved.sources.sidebarAutoSettleAfterDays).toBe("project");
    expect(resolved.sources.defaultThreadEnvMode).toBe("environment");
    expect(resolveProjectSettings(settings, otherProjectId).settings.defaultAutoPull).toBe(true);
  });

  it("honours the aggregate's own fields only until the server has folded them", () => {
    const aggregateModel = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
    const project = {
      defaultModelSelection: aggregateModel,
      defaultThreadEnvMode: "local" as const,
    };
    const unfolded = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: false },
      projectId,
      project,
    );
    expect(unfolded.settings.defaultModelSelection).toEqual(aggregateModel);
    expect(unfolded.settings.defaultThreadEnvMode).toBe("local");
    expect(unfolded.sources.defaultModelSelection).toBe("project");
    const overridden = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsFolded: false,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "worktree" } },
      },
      projectId,
      project,
    );
    expect(overridden.settings.defaultThreadEnvMode).toBe("worktree");
    const folded = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true },
      projectId,
      project,
    );
    expect(folded.settings.defaultModelSelection).toBeNull();
    expect(folded.sources.defaultModelSelection).toBe("environment");
  });

  it("keeps the environment default model when the override's provider is disabled", () => {
    const disabledSelection = createModelSelection(ProviderInstanceId.make("claudeAgent"), "opus");
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      providerInstances: {
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
        },
      },
      projectSettingsOverrides: { [projectId]: { defaultModelSelection: disabledSelection } },
    });
    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.settings.defaultModelSelection).toBeNull();
    expect(resolved.sources.defaultModelSelection).toBe("environment");
  });

  // regression: #17556 a hidden project default silently became the catalog's first model
  it.each([
    ["hidden", ["gpt-5.6-terra", "gpt-5.6-sol"], [], "gpt-6.1-sol", "environment"],
    ["visible", ["gpt-5.6-terra"], [], "gpt-5.6-sol", "project"],
    ["custom", ["gpt-5.6-sol"], ["gpt-5.6-sol"], "gpt-5.6-sol", "project"],
  ] as const)(
    "resolves a %s project default model against the environment default",
    (_visibility, hiddenModels, customModels, expectedModel, expectedSource) => {
      const codex = ProviderInstanceId.make("codex");
      const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
        defaultModelSelection: createModelSelection(codex, "gpt-6.1-sol"),
        providerInstances: {
          [codex]: { driver: ProviderDriverKind.make("codex"), config: { customModels } },
        },
        providerModelPreferences: { [codex]: { hiddenModels, modelOrder: [] } },
        projectSettingsOverrides: {
          [projectId]: { defaultModelSelection: createModelSelection(codex, "gpt-5.6-sol") },
        },
      });
      const resolved = resolveProjectSettings(settings, projectId);
      expect(resolved.settings.defaultModelSelection?.model).toBe(expectedModel);
      expect(resolved.sources.defaultModelSelection).toBe(expectedSource);
      expect(resolved.overrides.defaultModelSelection?.model).toBe("gpt-5.6-sol");
    },
  );

  it("lets a project turn off following the thread for its own text generation", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: { [projectId]: { textGenerationFollowsThread: false } },
    };
    expect(resolveProjectSettings(settings, projectId).settings.textGenerationFollowsThread).toBe(
      false,
    );
    expect(
      resolveProjectSettings(settings, otherProjectId).settings.textGenerationFollowsThread,
    ).toBe(true);
  });
});

describe("resolveProjectSettings with a weave.json", () => {
  it("walks project override, environment value, file, then built-in for file-backed keys", () => {
    const file = { defaultThreadEnvMode: "worktree" as const };
    const fromOverride = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } },
      },
      projectId,
      null,
      file,
    );
    expect(fromOverride.settings.defaultThreadEnvMode).toBe("local");
    expect(fromOverride.sources.defaultThreadEnvMode).toBe("project");

    const fromEnvironment = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "local" },
      projectId,
      null,
      file,
    );
    expect(fromEnvironment.settings.defaultThreadEnvMode).toBe("local");
    expect(fromEnvironment.sources.defaultThreadEnvMode).toBe("environment");

    const fromFile = resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, file);
    expect(fromFile.settings.defaultThreadEnvMode).toBe("worktree");
    expect(fromFile.sources.defaultThreadEnvMode).toBe("weave.json");

    const builtIn = resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, null);
    expect(builtIn.settings.defaultThreadEnvMode).toBe("local");
    expect(builtIn.sources.defaultThreadEnvMode).toBe("environment");
    const nullOverride = resolveProjectSettings(
      {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: null } as never },
      },
      projectId,
      null,
      file,
    );
    expect(nullOverride.settings.defaultThreadEnvMode).toBe("worktree");
    expect(nullOverride.sources.defaultThreadEnvMode).toBe("weave.json");
    expect(
      resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, {}).sources
        .defaultThreadEnvMode,
    ).toBe("environment");
  });
});

describe("resolveNewThreadEnvMode", () => {
  const worktreeEnvironment = resolveProjectSettings(
    { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "worktree" },
    projectId,
    null,
    null,
  );
  const newProject = {
    projectSettings: worktreeEnvironment,
    workspaceRoot: "/data/projects/pinball-stats",
    newProjectsRoot: "/data/projects/",
    projectHasThreads: false,
  };

  it("starts a new project's first thread in its checkout", () => {
    expect(resolveNewThreadEnvMode(newProject)).toBe("local");
    expect(
      resolveNewThreadEnvMode({
        ...newProject,
        workspaceRoot: "C:\\Data\\Projects\\Pinball-Stats",
        newProjectsRoot: "c:/data/projects",
      }),
    ).toBe("local");
  });

  it("starts in the checkout when a saved worktree default meets worktreeProvider off", () => {
    const off = resolveProjectSettings(
      { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "worktree", worktreeProvider: "off" },
      projectId,
      null,
      null,
    );
    expect(
      resolveNewThreadEnvMode({ ...newProject, projectSettings: off, projectHasThreads: true }),
    ).toBe("local");
  });

  it("keeps the configured default once the project has a thread or is not a new project", () => {
    expect(resolveNewThreadEnvMode({ ...newProject, projectHasThreads: true })).toBe("worktree");
    expect(resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects" })).toBe(
      "worktree",
    );
    expect(
      resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects/a/nested" }),
    ).toBe("worktree");
    expect(resolveNewThreadEnvMode({ ...newProject, workspaceRoot: "/data/projects-old/a" })).toBe(
      "worktree",
    );
    expect(resolveNewThreadEnvMode({ ...newProject, newProjectsRoot: undefined })).toBe("worktree");
  });

  it("lets a project override, or a weave.json the environment defers to, keep worktree mode", () => {
    for (const projectSettings of [
      resolveProjectSettings(
        {
          ...DEFAULT_SERVER_SETTINGS,
          projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "worktree" } },
        },
        projectId,
        null,
        null,
      ),
      resolveProjectSettings(DEFAULT_SERVER_SETTINGS, projectId, null, {
        defaultThreadEnvMode: "worktree",
      }),
    ]) {
      expect(resolveNewThreadEnvMode({ ...newProject, projectSettings })).toBe("worktree");
    }
  });
});

describe("projectSettingsOverrides patches", () => {
  it("replaces a project's entry, removes it with null, and drops empty entries", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
        [otherProjectId]: { defaultAutoPull: false },
      },
    });
    expect(hasProjectSettingsOverrides(first)).toBe(true);
    const replaced = applyServerSettingsPatch(first, {
      projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: false } },
    });
    expect(replaced.projectSettingsOverrides[projectId]).toEqual({
      enableAgentBrowserAccess: false,
    });
    expect(replaced.projectSettingsOverrides[otherProjectId]).toEqual({ defaultAutoPull: false });
    const emptied = applyServerSettingsPatch(replaced, {
      projectSettingsOverrides: { [projectId]: {} },
    });
    expect(emptied.projectSettingsOverrides[projectId]).toBeUndefined();
    const removed = applyServerSettingsPatch(replaced, {
      projectSettingsOverrides: { [projectId]: null },
    });
    expect(removed.projectSettingsOverrides).toEqual({
      [otherProjectId]: { defaultAutoPull: false },
    });
    expect(hasProjectSettingsOverrides(DEFAULT_SERVER_SETTINGS)).toBe(false);
  });

  it("derives the legacy per-key maps from the generic record", () => {
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
        [otherProjectId]: { defaultProjectScripts: [] },
      },
    });
    expect(settings.projectAutoPullOverrides).toEqual({ [projectId]: true });
    expect(settings.projectAgentBrowserAccessOverrides).toEqual({ [projectId]: false });
    expect(settings.projectScriptOverrides).toEqual({ [otherProjectId]: [] });
  });

  it("translates legacy per-key patches into the generic record", () => {
    const written = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectAutoPullOverrides: { [projectId]: true },
      projectAgentBrowserAccessOverrides: { [projectId]: false, [otherProjectId]: true },
    });
    expect(written.projectSettingsOverrides).toEqual({
      [projectId]: { defaultAutoPull: true, enableAgentBrowserAccess: false },
      [otherProjectId]: { enableAgentBrowserAccess: true },
    });
    const cleared = applyServerSettingsPatch(written, {
      projectAgentBrowserAccessOverrides: { [projectId]: null, [otherProjectId]: null },
    });
    expect(cleared.projectSettingsOverrides).toEqual({ [projectId]: { defaultAutoPull: true } });
  });

  it("lets a canonical entry win over a legacy map for the same project", () => {
    const current = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
    });
    const next = applyServerSettingsPatch(current, {
      projectSettingsOverrides: { [projectId]: { defaultThreadEnvMode: "local" } },
      projectAutoPullOverrides: { [projectId]: true, [otherProjectId]: false },
    });
    expect(next.projectSettingsOverrides).toEqual({
      [projectId]: { defaultThreadEnvMode: "local" },
      [otherProjectId]: { defaultAutoPull: false },
    });
  });
});

describe("resolveWorktreeCleanup", () => {
  it("inherits machine rules, disables one project and keeps custom rules isolated", () => {
    const machine = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: {
        worktreeAfterDays: 8,
        worktreeSettledAfterDays: 2,
        worktreeKeepWhen: "any-local-files",
        worktreeOnDelete: true,
        logsAfterDays: 3,
      },
    });
    const inherited = resolveWorktreeCleanup(machine, projectId);
    expect(inherited).toMatchObject({
      worktreeSettledAfterDays: 2,
      worktreeKeepWhen: "any-local-files",
    });
    const off = applyServerSettingsPatch(machine, {
      projectSettingsOverrides: {
        [projectId]: { worktreeCleanup: { mode: "off" } },
      },
    });
    expect(resolveWorktreeCleanup(off, projectId)).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnDelete: false,
      worktreeOnMerge: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "any-local-files",
    });
    expect(resolveWorktreeCleanup(off, otherProjectId)).toEqual(inherited);
    const custom = applyServerSettingsPatch(off, {
      projectSettingsOverrides: {
        [projectId]: {
          worktreeCleanup: {
            mode: "custom",
            rules: { ...inherited, worktreeAfterDays: 15, worktreeSettledAfterDays: 0 },
          },
        },
      },
    });
    expect(resolveWorktreeCleanup(custom, projectId).worktreeAfterDays).toBe(15);
    expect(resolveWorktreeCleanup(custom, projectId).worktreeSettledAfterDays).toBe(0);
    expect(resolveWorktreeCleanup(custom, otherProjectId)).toEqual(inherited);
    expect(custom.storageCleanup.logsAfterDays).toBe(3);
    const reset = applyServerSettingsPatch(custom, {
      projectSettingsOverrides: {
        [projectId]: clearProjectSettingsOverrides(custom, projectId, ["worktreeCleanup"]),
      },
    });
    expect(resolveWorktreeCleanup(reset, projectId)).toEqual(inherited);
  });
  it.each([
    ["the looser rules one computer had", { worktreeAfterDays: 7, worktreeSettledAfterDays: 1 }, 7],
    ["merged worktrees at once", { worktreeOnMerge: true }, 7],
    ["unchanged worktrees at once", { worktreeUnchanged: true }, 7],
    ["a longer wait after settling", { worktreeSettledAfterDays: 30 }, 30],
    ["a longer quiet time", { worktreeAfterDays: 90, worktreeSettledAfterDays: 1 }, 90],
    ["deleted threads only", { worktreeOnDelete: true }, null],
    ["nothing", {}, null],
  ] as const)("reads saved rules for %s as the one rule", (_name, saved, days) => {
    expect(worktreeCleanupDays({ ...worktreeCleanupRules(null), ...saved })).toBe(days);
  });
  it("completes partial machine custom rules and preserves them across edits", () => {
    const initial = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      storageCleanup: { worktreeAfterDays: 8, worktreeSettledAfterDays: 0, worktreeOnDelete: true },
    });
    const custom = applyServerSettingsPatch(initial, {
      worktreeCleanup: { mode: "custom", rules: { worktreeOnMerge: true } },
    });
    const edited = applyServerSettingsPatch(custom, {
      worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 15 } },
    });
    expect(resolveWorktreeCleanup(edited, null)).toEqual({
      worktreeAfterDays: 15,
      worktreeSettledAfterDays: 0,
      worktreeOnDelete: true,
      worktreeOnMerge: true,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
    });
    expect(
      resolveWorktreeCleanup(applyServerSettingsPatch(edited, { worktreeCleanup: null }), null)
        .worktreeAfterDays,
    ).toBe(8);
  });
});

it("keeps project speech vocabulary on its originating project and clears it to inherit", () => {
  const words = [{ term: "Effect", aliases: ["a fact"] }];
  const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
    projectSettingsOverrides: { [projectId]: { speechProjectCustomWords: words } },
  });
  expect(resolveProjectSettings(settings, projectId).settings.speechProjectCustomWords).toEqual(
    words,
  );
  expect(
    resolveProjectSettings(settings, otherProjectId).settings.speechProjectCustomWords,
  ).toEqual([]);
  const cleared = clearProjectSettingsOverrides(settings, projectId, ["speechProjectCustomWords"]);
  const restored = applyServerSettingsPatch(settings, {
    projectSettingsOverrides: { [projectId]: cleared },
  });
  expect(resolveProjectSettings(restored, projectId).settings.speechProjectCustomWords).toEqual([]);
});

const linear: McpServerConfig = {
  enabled: true,
  transport: { type: "http", url: "https://mcp.linear.app/mcp", headers: [] },
};
const supabase: McpServerConfig = {
  enabled: true,
  transport: {
    type: "stdio",
    command: "npx",
    args: ["-y", "@supabase/mcp-server-supabase"],
    env: [{ name: "SUPABASE_ACCESS_TOKEN", value: "env-token", sensitive: true }],
  },
};

describe("project tools overrides", () => {
  it("merges servers per name so environment servers still reach the project", () => {
    const projectSupabase: McpServerConfig = {
      enabled: true,
      transport: { type: "stdio", command: "npx", args: ["--project-ref", "project-db"], env: [] },
    };
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: { linear, supabase, sentry: linear },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            // Replaces the environment's server of the same name.
            supabase: projectSupabase,
            // Switches an inherited server off without restating it.
            sentry: { enabled: false },
            // A switch for a server the environment no longer has is ignored,
            // including names an object inherits.
            removed: { enabled: true },
            constructor: { enabled: true },
            playwright: {
              enabled: true,
              transport: { type: "stdio", command: "npx", args: ["@playwright/mcp"], env: [] },
            },
          },
        },
      },
    } satisfies ServerSettings;

    const resolved = resolveProjectSettings(settings, projectId);

    expect(resolved.sources.mcpServers).toBe("project");
    expect(resolved.settings.mcpServers).toEqual({
      linear,
      supabase: projectSupabase,
      sentry: { ...linear, enabled: false },
      playwright: {
        enabled: true,
        transport: { type: "stdio", command: "npx", args: ["@playwright/mcp"], env: [] },
      },
    });
  });

  it("turns skills off and back on per project over the environment list", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      disabledSkills: ["grill-me", "Prepare-PR"],
      projectSettingsOverrides: {
        [projectId]: { disabledSkills: { "prepare-pr": false, "expo-deployment": true } },
      },
    } satisfies ServerSettings;

    expect(resolveProjectSettings(settings, projectId).settings.disabledSkills).toEqual([
      "expo-deployment",
      "grill-me",
    ]);
    expect(
      resolveProjectSettings(
        applyServerSettingsPatch(settings, { projectSettingsOverrides: { [projectId]: null } }),
        projectId,
      ).settings.disabledSkills,
    ).toEqual(settings.disabledSkills);
    expect(resolveProjectSettings(settings, null).settings.disabledSkills).toEqual([
      "grill-me",
      "Prepare-PR",
    ]);
  });
});
