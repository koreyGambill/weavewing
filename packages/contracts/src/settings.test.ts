import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClientSettingsPatch,
  ClientServerSettingsPatch,
  ClaudeSettings,
  CodexSettings,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  idleCompactionPatch,
  migrateSidebarRowItems,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";
import { CLAUDE_REMOVABLE_BUILTIN_TOOLS } from "./threadToolOverrides.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const serverSettingsWireCodec = Schema.toCodecJson(ServerSettings);
const encodeServerSettingsWire = Schema.encodeSync(serverSettingsWireCodec);
const decodeServerSettingsWire = Schema.decodeUnknownSync(serverSettingsWireCodec);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownSync(CodexSettings);

it("defaults initiatives on for older settings and preserves an explicit opt-out", () => {
  expect(decodeClientSettings({}).initiativesEnabled).toBe(true);
  const patch = decodeClientSettingsPatch({ initiativesEnabled: false });
  const stored = encodeClientSettings({ ...decodeClientSettings({}), ...patch });
  expect(decodeClientSettings(stored).initiativesEnabled).toBe(false);
});

it.each(["sidebarRowItems", "threadRowItems"] as const)(
  "migrates sidebar row visibility into %s without overwriting placements",
  (key) => {
    const migrated = migrateSidebarRowItems(
      {
        sidebarThreadRowItems: {
          terminals: false,
          environment: true,
          branchName: true,
          pullRequests: true,
          glyph: false,
          unknown: true,
        },
        [key]: { machine: "details" },
      },
      key,
    );
    expect(migrated).toEqual({
      [key]: { terminal: "hidden", machine: "details", glyph: "hidden" },
    });
    expect(migrateSidebarRowItems(migrated, key)).toBe(migrated);
  },
);

it("never settles threads by itself until the user turns a rule on", () => {
  const decode = Schema.decodeUnknownSync(ServerSettings);
  expect(decode({})).toMatchObject({
    sidebarAutoSettleAfterDays: null,
    sidebarAutoSettleOnMerge: false,
  });
  const chosen = { sidebarAutoSettleAfterDays: 7, sidebarAutoSettleOnMerge: true };
  expect(decode(chosen)).toMatchObject(chosen);
});

it("defaults the design documents folder and preserves environment overrides and resets", () => {
  let settings = decodeServerSettings({});
  expect(settings).toMatchObject({ designDocumentsDirectory: "" });
  for (const designDocumentsDirectory of ["/example/designs", ""]) {
    const patch = decodeClientServerSettingsPatch({
      designDocumentsDirectory: ` ${designDocumentsDirectory} `,
    });
    expect(patch).toEqual({ designDocumentsDirectory });
    settings = decodeServerSettingsWire(
      encodeServerSettingsWire({
        ...settings,
        designDocumentsDirectory:
          patch.designDocumentsDirectory ?? settings.designDocumentsDirectory,
      }),
    );
    expect(settings).toMatchObject({ designDocumentsDirectory });
  }
});

it("keeps remote media opt-in and accepts changes in both directions", () => {
  expect(decodeServerSettings({}).autoLoadRemoteMedia).toBe(false);
  for (const autoLoadRemoteMedia of [true, false]) {
    expect(decodeServerSettingsPatch({ autoLoadRemoteMedia })).toEqual({ autoLoadRemoteMedia });
    expect(decodeServerSettings({ autoLoadRemoteMedia }).autoLoadRemoteMedia).toBe(
      autoLoadRemoteMedia,
    );
  }
});

it("drops theme defaults from a client's settings patch", () => {
  expect(
    decodeClientServerSettingsPatch({
      newWorktreesStartFromOrigin: false,
      defaultTheme: "grove",
      defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
      defaultAppearance: "dark",
      defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
    }),
  ).toEqual({ newWorktreesStartFromOrigin: false });
});

describe("worktree provider setting", () => {
  it("keeps Weave worktrees for existing installations and rejects unknown providers", () => {
    expect(decodeServerSettings({}).worktreeProvider).toBe("weave");
    expect(decodeServerSettings({ worktreeProvider: "xwing" }).worktreeProvider).toBe("xwing");
    expect(decodeServerSettingsPatch({ worktreeProvider: "off" })).toEqual({
      worktreeProvider: "off",
    });
    expect(() => decodeServerSettingsPatch({ worktreeProvider: "docker" })).toThrow();
  });
});

describe("storage cleanup settings", () => {
  it("keeps worktree cleanup disabled while bounding browser artifacts and logs to 14 days", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: 14,
      logsAfterDays: 14,
    });
    expect(
      decodeServerSettings({
        storageCleanup: { browserArtifactsAfterDays: null, logsAfterDays: null },
      }).storageCleanup,
    ).toMatchObject({
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("accepts partial custom patches but requires complete stored project rules", () => {
    expect(
      decodeServerSettingsPatch({
        worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } },
      }),
    ).toEqual({ worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } });
    expect(() =>
      decodeServerSettings({
        projectSettingsOverrides: {
          project: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } },
        },
      }),
    ).toThrow();
    expect(
      decodeServerSettings({
        projectSettingsOverrides: {
          project: {
            worktreeCleanup: {
              mode: "custom",
              rules: {
                worktreeAfterDays: null,
                worktreeOnMerge: false,
                worktreeOnDelete: false,
                worktreeUnchanged: false,
              },
            },
          },
        },
      }).projectSettingsOverrides[ProjectId.make("project")]?.worktreeCleanup,
    ).toMatchObject({
      mode: "custom",
      rules: { worktreeSettledAfterDays: null, worktreeKeepWhen: "uncommitted-changes" },
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings usage price overrides", () => {
  const prices = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };

  it("rejects empty model IDs and incomplete input/output pricing", () => {
    for (const usagePriceOverrides of [
      { " ": prices },
      { "example-model": { inputCostPerMillionTokens: 2 } },
      { "example-model": { outputCostPerMillionTokens: 8 } },
    ]) {
      expect(() => decodeServerSettingsPatch({ usagePriceOverrides })).toThrow();
    }
  });

  it("ignores an invalid model filter without dropping the other settings", () => {
    const valid = { include: [{ provider: "newer-provider", model: "orbit-1" }] };
    expect(decodeServerSettings({ usageModelFilter: valid }).usageModelFilter).toEqual(valid);
    const settings = decodeServerSettings({
      usageModelFilter: { exclude: [{ model: "" }] },
      usageModelAliases: { "drift-9": "orbit-1" },
    });
    expect(settings.usageModelFilter).toBeUndefined();
    expect(settings.usageModelAliases).toEqual({ "drift-9": "orbit-1" });
  });
});

it("drops a hand-edited non-string hidden tag and keeps the rest of the settings", () => {
  const settings = decodeServerSettings({
    hiddenThreadTags: ["private", 123],
    hideTaggedThreads: true,
  });
  expect(settings.hiddenThreadTags).toEqual(["private"]);
  expect(settings.hideTaggedThreads).toBe(true);
});

describe("ServerSettings secret providers", () => {
  const onePassword = (account: string) => ({
    kind: "one_password",
    label: "Personal",
    config: { account },
  });

  it("keeps an unknown kind or a longer label from invalidating the rest of the settings", () => {
    const openbao = { kind: "openbao", label: "V".repeat(65), config: { address: "https://x" } };
    const decoded = decodeServerSettings({
      worktreesDirectory: "/work",
      secretProviders: { vault: openbao, personal: onePassword("my.1password.com") },
    });
    expect(decoded.worktreesDirectory).toBe("/work");
    expect(encodeServerSettings(decoded).secretProviders).toEqual({
      vault: openbao,
      personal: onePassword("my.1password.com"),
    });
  });

  it("accepts slug ids and null removals but no id that is not a slug", () => {
    expect(
      decodeServerSettingsPatch({
        secretProviders: { "1password": onePassword("my.1password.com"), work: null },
      }).secretProviders,
    ).toEqual({ "1password": onePassword("my.1password.com"), work: null });
    for (const id of ["", "My Vault", "a/b", "-vault"]) {
      expect(() =>
        decodeServerSettingsPatch({ secretProviders: { [id]: onePassword("my.1password.com") } }),
      ).toThrow();
    }
    expect(() =>
      decodeServerSettingsPatch({
        secretProviders: { work: { ...onePassword("my.1password.com"), label: "V".repeat(65) } },
      }),
    ).toThrow();
  });

  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("reads the mode from the legacy switch, in either form servers saved it", () => {
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: true }))).toBe(
      "beforeCacheExpires",
    );
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: "off" }))).toBe("off");
    expect(globalIdleCompaction(decodeServerSettings({}))).toBe("off");
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: false }))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });

  it("patches the field the server reads", () => {
    expect(
      idleCompactionPatch({ compactIdleThreads: false, idleCompaction: "onReturn" }, "off"),
    ).toEqual({
      idleCompaction: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: "onReturn" }, "off")).toEqual({
      compactIdleThreads: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: false }, "beforeCacheExpires")).toEqual({
      compactIdleThreads: true,
    });
  });
});

describe("ClientSettings notifications", () => {
  it("requires opt-in when existing settings omit notification preferences", () => {
    expect(decodeClientSettings({}).notificationMode).toBe("off");
    expect(decodeClientSettings({}).inAppNotificationsEnabled).toBe(false);
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("inAppNotificationsEnabled");
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("notificationMode");
  });
});

// Views saved in a preview build still carry filters.
it("keeps the saved sidebar views it can read, without the filters they once had", () => {
  const content = {
    group: "arcs",
    folders: true,
    density: "compact",
    order: "recency",
    fields: {},
    filters: {
      projects: [],
      computers: [],
      automation: "show",
      remoteSubagents: "show",
      label: null,
      arc: null,
    },
  };
  const { filters: _, ...layout } = content;
  const good = { id: "good", name: "Good", content };
  const newer = { id: "newer", name: "Newer", content: { ...content, group: "planet" } };
  const views = [good, newer];
  const read = (appliedId: string) =>
    decodeClientSettings({ sidebarSavedViews: { views, appliedId } }).sidebarSavedViews;
  const kept = [{ ...good, content: layout }];
  expect(read("good")).toEqual({ views: kept, appliedId: "good" });
  expect(read("newer")).toEqual({ views: kept, appliedId: null });
});

// The list and view as versions before the choice existed read them.
const literals = <const Values extends readonly string[]>(...values: Values) =>
  Schema.Literals(values);
const Changes = Schema.Record(Schema.String, Schema.Boolean);
const older = {
  group: literals("arcs", "none", "project", "computer", "provider", "model", "label"),
  folders: Schema.Boolean,
  density: literals("compact", "detailed"),
  order: literals("recency", "fixed"),
  labelHeadings: Schema.optional(Schema.Array(Schema.String)),
};
const decodeOlderList = Schema.decodeUnknownSync(
  Schema.Struct({
    ...older,
    newThreads: literals("top", "bottom"),
    changes: Schema.Struct({ compact: Changes, detailed: Changes }),
  }),
);
const decodeOlderView = Schema.decodeUnknownSync(Schema.Struct({ ...older, fields: Changes }));

describe("a list whose threads follow recency around fixed folders", () => {
  const list = {
    group: "arcs",
    folders: true,
    density: "detailed",
    order: "fixed",
    newThreads: "top",
    changes: { compact: { time: false }, detailed: {} },
  };
  const { group, folders, density, order, changes } = list;
  const content = { group, folders, density, order, fields: changes.compact };

  it("reaches an older version as Fixed, with everything else as it was", () => {
    const encoded = encodeClientSettings(
      decodeClientSettings({
        sidebarList: { ...list, threadsByRecency: true },
        sidebarSavedViews: {
          views: [{ id: "mine", name: "Mine", content: { ...content, threadsByRecency: true } }],
          appliedId: "mine",
        },
      }),
    );
    expect(encoded.sidebarList).toMatchObject({ threadsByRecency: true });
    expect(decodeOlderList(encoded.sidebarList)).toEqual(list);
    const { views } = encoded.sidebarSavedViews as {
      readonly views: ReadonlyArray<{ readonly content: unknown }>;
    };
    const [view] = views;
    expect(view?.content).toMatchObject({ threadsByRecency: true });
    expect(decodeOlderView(view?.content)).toEqual(content);
  });

  it("reads what an older version wrote", () => {
    expect(decodeClientSettings({ sidebarList: list }).sidebarList).toEqual(list);
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const grok = ProviderDriverKind.make("grok");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: grok, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: {} })).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: grok, config: { enabled: true } })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings worktree defaults", () => {
  it("defaults the thread env mode to inherit and keeps stored values", () => {
    expect(decodeServerSettings({}).defaultThreadEnvMode).toBeNull();
    expect(decodeServerSettings({ defaultThreadEnvMode: "worktree" }).defaultThreadEnvMode).toBe(
      "worktree",
    );
    expect(
      decodeServerSettings({ defaultThreadEnvMode: "remote" }).defaultThreadEnvMode,
    ).toBeNull();
    expect(
      decodeServerSettingsPatch({ defaultThreadEnvMode: null }).defaultThreadEnvMode,
    ).toBeNull();
  });

  it("keeps an inherited thread env mode off the wire for older clients", () => {
    const encode = Schema.encodeSync(ServerSettings);
    expect("defaultThreadEnvMode" in encode(decodeServerSettings({}))).toBe(false);
    expect(
      encode(decodeServerSettings({ defaultThreadEnvMode: "worktree" })).defaultThreadEnvMode,
    ).toBe("worktree");
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    { legacy: " \t\n ", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

describe("ServerSettings environment icon", () => {
  it("decodes a kind from a newer server as null instead of failing the snapshot", () => {
    expect(decodeServerSettings({ environmentIcon: "toaster" }).environmentIcon).toBeNull();
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

// `deviceHosts` as it was decoded before Expo hosts existed: an SSH host needs a target.
const decodeOlderDeviceHostSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    deviceHosts: Schema.Array(Schema.Struct({ id: Schema.String, target: Schema.String })),
  }),
);

it("keeps Expo hosts out of the SSH host list servers and clients before Expo hosts decode", () => {
  const settings = decodeDeviceHostSettings({
    deviceHosts: [{ id: "mini", label: "Mac mini", target: "user@mini" }],
    easDeviceHosts: [{ kind: "eas", id: "eas", label: "Expo Simulators" }],
  });
  const wire = encodeServerSettings(settings);
  expect(decodeOlderDeviceHostSettings(wire).deviceHosts).toEqual([
    { id: "mini", target: "user@mini" },
  ]);
  expect(settings.easDeviceHosts.map((host) => host.id)).toEqual(["eas"]);
});

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("ServerSettings tile layouts", () => {
  it("seeds the built-in layout without turning on a default", () => {
    const settings = decodeServerSettings({});
    expect(settings.tileLayouts.map((layout) => layout.name)).toEqual(["Chat + Notes + Terminal"]);
    expect(settings.defaultTileLayoutId).toBeNull();
    expect(decodeServerSettings({ tileLayouts: [] }).tileLayouts).toEqual([]);
  });

  it("rejects out-of-range splits, empty tiles and oversized layouts", () => {
    const group = { kind: "group", areas: ["chat"] };
    const layout = (root: unknown) => ({ tileLayouts: [{ id: "x", name: "X", root }] });
    const split = (ratio: number) => ({
      kind: "split",
      axis: "horizontal",
      ratio,
      first: group,
      second: group,
    });
    expect(decodeServerSettingsPatch(layout(split(0.02))).tileLayouts?.[0]?.root).toEqual(
      split(0.02),
    );
    expect(() => decodeServerSettingsPatch(layout(split(1)))).toThrow();
    expect(() => decodeServerSettingsPatch(layout({ kind: "group", areas: [] }))).toThrow();
    expect(() =>
      decodeServerSettingsPatch(layout({ kind: "group", areas: ["unknown"] })),
    ).toThrow();
    // A view area stays out of `root`, which builds without views decode; `viewRoot` holds it.
    expect(() =>
      decodeServerSettingsPatch(layout({ kind: "group", areas: ["chat", "view:links"] })),
    ).toThrow();
    const withViews = {
      tileLayouts: [
        {
          id: "x",
          name: "X",
          root: { kind: "group", areas: ["chat"] },
          viewRoot: { kind: "group", areas: ["chat", "view:retired-view"] },
        },
      ],
    };
    expect(decodeServerSettingsPatch(withViews).tileLayouts?.[0]?.viewRoot).toEqual({
      kind: "group",
      areas: ["chat", "view:retired-view"],
    });
    expect(
      decodeServerSettingsPatch({
        tileLayouts: [
          { ...withViews.tileLayouts[0], viewRoot: { kind: "group", areas: ["view:"] } },
        ],
      }).tileLayouts?.[0]?.viewRoot,
    ).toBeUndefined();
    const deep = Array.from({ length: 16 }).reduce<unknown>(
      (node) => ({ kind: "split", axis: "vertical", ratio: 0.5, first: group, second: node }),
      group,
    );
    expect(() => decodeServerSettingsPatch(layout(deep))).toThrow();
    expect(
      decodeServerSettingsPatch({
        projectSettingsOverrides: { project: { defaultTileLayoutId: null } },
      }).projectSettingsOverrides?.[ProjectId.make("project")],
    ).toEqual({ defaultTileLayoutId: null });
  });

  it.each([
    { label: "an unknown area", viewRoot: { kind: "group", areas: ["chat", "future-area"] } },
    { label: "a malformed group", viewRoot: { kind: "group", areas: "chat" } },
    { label: "a non-object", viewRoot: "chat" },
  ])("omits a viewRoot with $label when sending settings to a client", ({ viewRoot }) => {
    const layout = { id: "fallback", name: "Fallback", root: { kind: "group", areas: ["chat"] } };
    const otherLayout = {
      id: "views",
      name: "Views",
      root: { kind: "group", areas: ["chat"] },
      viewRoot: { kind: "group", areas: ["chat", "view:links"] },
    };
    const settings = {
      continueThreadsAfterServerUpdate: false,
      defaultTileLayoutId: layout.id,
      tileLayouts: [layout, otherLayout],
    };
    const decoded = decodeServerSettings({
      ...settings,
      tileLayouts: [{ ...layout, viewRoot }, otherLayout],
    });
    const wire = encodeServerSettingsWire(decoded);
    expect(decoded.tileLayouts[0]).not.toHaveProperty("viewRoot");
    expect(wire).toStrictEqual(encodeServerSettingsWire(decodeServerSettings(settings)));
    expect(decodeServerSettingsWire(wire).tileLayouts).toStrictEqual([layout, otherLayout]);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope when a mutation sets or clears project defaults", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    for (const defaults of [
      { scripts: [] },
      { defaultModelSelection: null },
      { defaultThreadEnvMode: null },
      { autoPull: false },
    ]) {
      expect(
        requiredScopesForProjectMutation({
          type: "project.update",
          commandId,
          projectId,
          ...defaults,
        }),
      ).toEqual(["orchestration:operate", "settings:write"]);
    }
  });
});

describe("voice settings", () => {
  it("does not import voice consent from ordinary device preferences", () => {
    const imported = {
      voiceTranscriptionEnvironmentId: "env-1",
      voiceTranscriptionDestination: { kind: "environment", environmentId: "env-1" },
      speechPostProcessingEnabled: true,
    };
    expect(decodeClientSettings({}).speechSilenceFiltering).toBe(true);
    expect(decodeClientSettingsPatch({ speechSilenceFiltering: false })).toEqual({
      speechSilenceFiltering: false,
    });
    for (const key of Object.keys(imported)) {
      expect(decodeClientSettings(imported)).not.toHaveProperty(key);
      expect(decodeClientSettingsPatch(imported)).not.toHaveProperty(key);
    }
  });

  it("keeps the correction cue personal and project vocabulary on the environment", () => {
    expect(decodeClientSettings({}).speechCorrectionWord).toBe("");
    expect(() => decodeClientSettingsPatch({ speechCorrectionWord: "x".repeat(51) })).toThrow();
    expect(DEFAULT_SERVER_SETTINGS.speechProjectCustomWords).toEqual([]);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("speechProjectCustomWords");
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it("ignores a stored client setting this build removed and keeps the rest", () => {
  const settings = decodeClientSettings({ persistComposerContextStrip: true, wordWrap: false });
  expect("persistComposerContextStrip" in settings).toBe(false);
  expect(settings.wordWrap).toBe(false);
});

it("turns Claude's context rewind on unless a user turns it off", () => {
  expect(decodeClaudeSettings({}).contextRewind).toBe(true);
  expect(decodeClaudeSettings({ contextRewind: false }).contextRewind).toBe(false);
});

it("turns Codex's context rewind on unless a user turns it off", () => {
  expect(decodeCodexSettings({}).contextRewind).toBe(true);
  expect(decodeCodexSettings({ contextRewind: false }).contextRewind).toBe(false);
});

describe("Claude omitted built-in tools", () => {
  it("leaves out every removable tool, including the artifact tools, when nothing is saved", () => {
    expect(decodeClaudeSettings({}).omittedBuiltinTools).toEqual([
      "Artifact",
      "ArtifactData",
      "ArtifactComments",
      "Task",
      "Workflow",
      "ScheduleWakeup",
      "ReportFindings",
      "AskUserQuestion",
      "PushNotification",
      "CronCreate",
      "CronDelete",
      "CronList",
      "RemoteTrigger",
      "EnterWorktree",
      "ExitWorktree",
      "SendMessage",
      "ListAgents",
    ]);
  });

  it("keeps every built-in tool when an empty selection is saved", () => {
    expect(decodeClaudeSettings({ omittedBuiltinTools: [] }).omittedBuiltinTools).toEqual([]);
  });

  it("keeps a saved selection exactly", () => {
    expect(
      decodeClaudeSettings({ omittedBuiltinTools: ["Artifact", "Workflow"] }).omittedBuiltinTools,
    ).toEqual(["Artifact", "Workflow"]);
  });

  it("never lets ToolSearch, Skill or an unknown name through, and keeps the rest", () => {
    expect(
      decodeClaudeSettings({
        omittedBuiltinTools: ["ToolSearch", "Artifact", "Skill", "Bash", "Task", "Artifact"],
      }).omittedBuiltinTools,
    ).toEqual(["Artifact", "Task"]);
  });

  it("keeps valid names from a mixed array and reads any other shape as the default", () => {
    expect(
      decodeClaudeSettings({ omittedBuiltinTools: ["Artifact", 42] }).omittedBuiltinTools,
    ).toEqual(["Artifact"]);
    for (const malformed of ["Task", null, 7, { Task: true }]) {
      const decoded = decodeClaudeSettings({ launchArgs: "--x", omittedBuiltinTools: malformed });
      expect(decoded.omittedBuiltinTools).toEqual(decodeClaudeSettings({}).omittedBuiltinTools);
      expect(decoded.launchArgs).toBe("--x");
    }
  });

  it("defaults the claude.ai connectors to off and reads a stored inherit as off", () => {
    expect(decodeClaudeSettings({}).claudeAiConnectors).toBe("off");
    for (const old of ["inherit", "off"]) {
      expect(decodeClaudeSettings({ claudeAiConnectors: old }).claudeAiConnectors).toBe("off");
    }
    expect(decodeClaudeSettings({ claudeAiConnectors: "on" }).claudeAiConnectors).toBe("on");
  });

  it("offers the measured tools and neither ToolSearch nor Skill", () => {
    expect(CLAUDE_REMOVABLE_BUILTIN_TOOLS.map((tool) => tool.value)).toEqual([
      "Artifact",
      "ArtifactData",
      "ArtifactComments",
      "Task",
      "Workflow",
      "ScheduleWakeup",
      "ReportFindings",
      "AskUserQuestion",
      "PushNotification",
      "CronCreate",
      "CronDelete",
      "CronList",
      "RemoteTrigger",
      "EnterWorktree",
      "ExitWorktree",
      "SendMessage",
      "ListAgents",
    ]);
  });
});

describe("Tools settings wire format", () => {
  it("round-trips sparse tools settings and rejects overwriting Weave's own server", () => {
    const server = {
      enabled: true,
      transport: { type: "http", url: "https://example.com/mcp", headers: [] },
    };
    const input = {
      mcpServers: { docs: server },
      disabledSkills: ["review"],
      projectSettingsOverrides: {
        project: { mcpServers: { docs: { enabled: false } }, disabledSkills: { review: false } },
      },
    };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
    expect(decodeServerSettings({})).toMatchObject({ mcpServers: {}, disabledSkills: [] });
    expect(() => decodeServerSettingsPatch({ mcpServers: { weave: server } })).toThrow();
    expect(() => decodeServerSettings({ mcpServers: { weave: server } })).toThrow();
  });
});

describe("Wing tools settings", () => {
  it("keeps a detected Bitwing on until the user turns it off", () => {
    expect(decodeServerSettings({}).wingTools).toEqual({ bitwing: { enabled: true } });
    expect(decodeServerSettings({ wingTools: { bitwing: { enabled: false } } }).wingTools).toEqual({
      bitwing: { enabled: false },
    });
    const patch = { wingTools: { bitwing: { enabled: false } } };
    expect(decodeServerSettingsPatch(patch)).toEqual(patch);
    expect(() =>
      decodeServerSettingsPatch({ wingTools: { bitwing: { enabled: "no" } } }),
    ).toThrow();
  });
});

it("defaults follow-up behavior to auto and round-trips per-provider overrides", () => {
  expect(decodeClientSettings({})).toMatchObject({
    followUpBehavior: "auto",
    followUpBehaviorByProvider: {},
  });
  const patch = {
    followUpBehavior: "queue" as const,
    followUpBehaviorByProvider: {
      [ProviderInstanceId.make("antigravity")]: "steer" as const,
      [ProviderInstanceId.make("claudeAgent")]: "queue" as const,
    },
  };
  expect(decodeClientSettingsPatch(patch)).toEqual(patch);
  expect(encodeClientSettings(decodeClientSettings(patch))).toMatchObject(patch);
});
