import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { agentSetupHint, firstReadyAgentSelection } from "./firstReadyAgent.ts";

const agent = (
  driver: string,
  overrides: Partial<ServerProvider> = {},
  instanceId = driver,
): ServerProvider => ({
  driver: ProviderDriverKind.make(driver),
  instanceId: ProviderInstanceId.make(instanceId),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: null,
  checkedAt: "2026-12-28T12:00:00.000Z",
  models: [
    { slug: `${instanceId}-small`, name: "Small", isCustom: false, capabilities: null },
    {
      slug: `${instanceId}-main`,
      name: "Main",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
  ...overrides,
});
// Cursor is off until the user turns it on.
const SETTINGS = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [ProviderInstanceId.make("cursor")]: {
      driver: ProviderDriverKind.make("cursor"),
      enabled: true,
      config: {},
    },
  },
};
const first = (
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettings = SETTINGS,
  projectId: ProjectId | null = null,
) => firstReadyAgentSelection(providers, settings, projectId)?.instanceId ?? null;

const signedOut = { status: "warning", auth: { status: "unauthenticated" } } as const;

describe("firstReadyAgentSelection", () => {
  it.each([
    ["Codex before all others", [agent("cursor"), agent("claudeAgent"), agent("codex")], "codex"],
    [
      "Claude when Codex is signed out",
      [agent("codex", signedOut), agent("cursor"), agent("claudeAgent")],
      "claudeAgent",
    ],
    [
      "Claude when Codex is not checked yet",
      [
        agent("codex", { installed: false, status: "warning", auth: { status: "unknown" } }),
        agent("claudeAgent"),
      ],
      "claudeAgent",
    ],
    [
      "the next one when neither is ready",
      [agent("codex", signedOut), agent("claudeAgent", { status: "error" }), agent("cursor")],
      "cursor",
    ],
    [
      "an agent that needs no sign-in",
      [agent("codex", { auth: { status: "unknown" } }), agent("claudeAgent")],
      "codex",
    ],
    [
      "the standard account before an added one",
      [agent("codex", {}, "codex_work"), agent("codex")],
      "codex",
    ],
    ["nothing when none is ready", [agent("codex", signedOut)], null],
    ["nothing without agents", [], null],
  ])("picks %s", (_case, providers, expected) => {
    expect(first(providers)).toBe(expected);
  });

  it("starts with the agent's own default model", () => {
    expect(firstReadyAgentSelection([agent("codex")], DEFAULT_SERVER_SETTINGS, null)).toEqual({
      instanceId: "codex",
      model: "codex-main",
    });
  });

  it("skips an agent the project has turned off", () => {
    const projectId = ProjectId.make("shop");
    const settings = {
      ...SETTINGS,
      projectSettingsOverrides: {
        [projectId]: {
          providerInstances: { [ProviderInstanceId.make("codex")]: { enabled: false } },
        },
      },
    };
    const providers = [agent("codex"), agent("claudeAgent")];
    expect(first(providers, settings, projectId)).toBe("claudeAgent");
    expect(first(providers, settings)).toBe("codex");
  });
});

describe("agentSetupHint", () => {
  const signedOut = { status: "error", auth: { status: "unauthenticated" } } as const;

  it("names the agents that wait for a sign-in, and leaves out those that are off", () => {
    const off = agent("cursor", { ...signedOut, enabled: false });
    expect(agentSetupHint([off, agent("claudeAgent", signedOut), agent("codex", signedOut)])).toBe(
      "Sign in to Codex or Claude",
    );
    expect(agentSetupHint([off, agent("claudeAgent", signedOut)])).toBe("Sign in to Claude");
  });

  it("asks for a setup when no installed agent waits for a sign-in", () => {
    expect(agentSetupHint([agent("codex", { ...signedOut, installed: false })])).toBe(
      "Set up an agent",
    );
  });
});
