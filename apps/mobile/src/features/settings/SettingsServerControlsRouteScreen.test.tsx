import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    branchNaming: { onChange: (_patch: ServerSettingsPatch) => {} },
    titleInstructions: {
      value: null as string | null,
      savedValues: [] as readonly string[],
      disabled: false,
      footer: undefined as string | undefined,
      trailing: null as ReactNode,
      onChange: (_patch: ServerSettingsPatch) => Promise.resolve(false),
    },
    updateSettings: vi.fn(),
    alert: vi.fn(),
    targets: [] as ReturnType<typeof environment>[],
    readOnly: new Set<string>(),
    projectSelected: false,
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Alert: { alert: mocks.alert },
  Pressable: ({
    children,
    disabled,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button disabled={disabled} onClick={onPress} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => AsyncResult.success({}),
  useAtomSet: () => () => {},
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  updateMobilePreferencesAtom: {},
}));
vi.mock("./components/AutoSettleDaysField", () => ({ AutoSettleDaysField: () => null }));
vi.mock("./components/SourceControlSignInSection", () => ({
  SourceControlSignInSection: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () =>
    new Set(
      mocks.targets
        .map((target) => target.environmentId)
        .filter((environmentId) => !mocks.readOnly.has(environmentId)),
    ),
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { updateSettings: {} } }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));
vi.mock("../threads/thread-settings-options", () => ({
  RUNTIME_MODE_CHOICES: [],
  withManagedRuntimeModeLimits: (choices: readonly unknown[]) => choices,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({
    title: "Filter",
    icon: "line.3.horizontal.decrease.circle",
    items: [],
  }),
}));
vi.mock("./components/DatabaseStorageNotice", () => ({ DatabaseStorageNotice: () => null }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: () => null }));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    value: boolean | null;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-checked={value ?? "mixed"}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    >
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsRow", () => ({ SettingsRow: () => null }));
vi.mock("./SettingsTextGenerationModelRouteScreen", () => ({
  TextGenerationModelRow: () => null,
}));
vi.mock("./components/BranchNamingSettings", () => ({
  BranchNamingSettings: (props: { onChange: (patch: ServerSettingsPatch) => void }) => {
    mocks.branchNaming.onChange = props.onChange;
    return null;
  },
}));
vi.mock("./components/ThreadTitleInstructionsSettings", () => ({
  ThreadTitleInstructionsSettings: (props: typeof mocks.titleInstructions) => {
    mocks.titleInstructions = props;
    return null;
  },
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    projectGroups: [
      {
        key: "project",
        label: "Project",
        members: mocks.targets.map((target) => ({
          project: { environmentId: target.environmentId, id: "project" },
        })),
      },
    ],
    selectedProjectKey: mocks.projectSelected ? "project" : null,
  }),
}));

import {
  SettingsThreadsRouteScreen,
  SettingsWorktreesRouteScreen,
} from "./SettingsServerControlsRouteScreen";

function environment(environmentId: string, label: string) {
  return {
    environmentId,
    label,
    connection: { phase: "connected" },
    serverConfig: {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultAutoPull: false,
        sidebarAutoSettleOnMerge: false,
      },
      environment: {
        capabilities: { projectSettingsOverrides: true, threadAutoSettlement: true },
      },
    },
  };
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.targets = [environment("local", "Local")];
  mocks.projectSelected = false;
  mocks.readOnly = new Set();
  mocks.alert.mockReset();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("SettingsServerControlsRouteScreen", () => {
  it("writes incoming message summaries at environment scope only", async () => {
    const summariesSwitch = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
        (button) => button.textContent === "Summarize incoming messages",
      );

    act(() => root.render(<SettingsThreadsRouteScreen />));
    expect(summariesSwitch()?.getAttribute("aria-checked")).toBe("false");
    await act(async () => summariesSwitch()?.click());
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { patch: { incomingCardSummaries: true } },
    });

    mocks.projectSelected = true;
    act(() => root.render(<SettingsThreadsRouteScreen key="project" />));
    expect(summariesSwitch()?.disabled).toBe(true);
  });

  it("sends a draft saved during a pending write once that write settles", async () => {
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsWorktreesRouteScreen />));

    act(() => mocks.branchNaming.onChange({ branchNamingMode: "custom" }));
    act(() => mocks.branchNaming.onChange({ branchNameInstructions: "Use issue IDs." }));
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    await act(async () => pending.resolve(AsyncResult.success(undefined)));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        patch: { branchNamingMode: "custom", branchNameInstructions: "Use issue IDs." },
      },
    });
  });

  it("holds auto-settle changes until a pending project override write settles", async () => {
    mocks.projectSelected = true;
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsThreadsRouteScreen />));
    const toggle = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
        (button) => button.textContent === label,
      )!;

    act(() => toggle("Agent browser access").click());
    act(() => toggle("Auto-settle merged threads").click());

    // Both rewrite the whole project override, so a second write planned now would drop the first.
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    await act(async () => pending.resolve(AsyncResult.success(undefined)));
  });

  it("disables auto-settle when a selected environment cannot save settings", () => {
    const remote = environment("remote", "Remote");
    // Auto-settle rows skip a server without auto-settlement, but the page still saves to it.
    remote.serverConfig.environment.capabilities.threadAutoSettlement = false;
    mocks.targets = [environment("local", "Local"), remote];
    mocks.readOnly = new Set(["remote"]);
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const autoSettle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (button) => button.textContent === "Auto-settle merged threads",
    )!;
    expect(autoSettle.disabled).toBe(true);
  });

  it("saves thread title instructions into the project override and keeps its other keys", async () => {
    mocks.projectSelected = true;
    const local = environment("local", "Local");
    local.serverConfig.settings = {
      ...local.serverConfig.settings,
      threadTitleInstructions: "Environment rule.",
      projectSettingsOverrides: { project: { defaultAutoPull: true } },
    } as typeof local.serverConfig.settings;
    mocks.targets = [local];
    act(() => root.render(<SettingsThreadsRouteScreen />));

    expect(mocks.titleInstructions.value).toBe("Environment rule.");
    await act(async () => {
      expect(
        await mocks.titleInstructions.onChange({ threadTitleInstructions: "Project rule." }),
      ).toBe(true);
    });

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: {
        patch: {
          projectSettingsOverrides: {
            project: { defaultAutoPull: true, threadTitleInstructions: "Project rule." },
          },
        },
      },
    });
  });

  it("removes a project's thread title instructions with Use defaults", () => {
    mocks.projectSelected = true;
    const local = environment("local", "Local");
    local.serverConfig.settings = {
      ...local.serverConfig.settings,
      projectSettingsOverrides: {
        project: { defaultAutoPull: true, threadTitleInstructions: "Project rule." },
      },
    } as typeof local.serverConfig.settings;
    mocks.targets = [local];
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const useDefaults = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    act(() => useDefaults.click());

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { patch: { projectSettingsOverrides: { project: { defaultAutoPull: true } } } },
    });
  });

  it("removes a project's text generation model with Use defaults", () => {
    mocks.projectSelected = true;
    const local = environment("local", "Local");
    local.serverConfig.settings = {
      ...local.serverConfig.settings,
      projectSettingsOverrides: {
        project: {
          defaultAutoPull: true,
          textGenerationFollowsThread: false,
          textGenerationModelSelection: { instanceId: "claudeAgent", model: "haiku" },
        },
      },
    } as typeof local.serverConfig.settings;
    mocks.targets = [local];
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const useDefaults = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Use defaults",
    )!;
    act(() => useDefaults.click());

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { patch: { projectSettingsOverrides: { project: { defaultAutoPull: true } } } },
    });
  });

  it("passes mixed thread title instructions as null so the editor shows Mixed", () => {
    const remote = environment("remote", "Remote");
    remote.serverConfig.settings = {
      ...remote.serverConfig.settings,
      threadTitleInstructions: "Remote rule.",
    };
    mocks.targets = [environment("local", "Local"), remote];
    act(() => root.render(<SettingsThreadsRouteScreen />));

    expect(mocks.titleInstructions.value).toBeNull();
    expect(mocks.titleInstructions.trailing).not.toBeNull();
  });

  it("locks thread title instructions without write access", () => {
    mocks.readOnly = new Set(["local"]);
    act(() => root.render(<SettingsThreadsRouteScreen />));
    expect(mocks.titleInstructions.disabled).toBe(true);
  });

  it("locks thread title instructions under a managed policy", () => {
    const managed = environment("local", "Local");
    (managed.serverConfig as Record<string, unknown>).managedPolicy = {
      organization: "Example Corp",
      lockedSettings: ["threadTitleInstructions"],
    };
    mocks.targets = [managed];
    act(() => root.render(<SettingsThreadsRouteScreen />));
    expect(mocks.titleInstructions.disabled).toBe(true);
    expect(mocks.titleInstructions.footer).toBe("Managed by Example Corp.");
  });

  it("holds a thread title save while another settings write is pending", async () => {
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const toggle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (button) => button.textContent === "Agent browser access",
    )!;
    act(() => toggle.click());
    expect(mocks.titleInstructions.disabled).toBe(true);

    await act(async () => pending.resolve(AsyncResult.success(undefined)));
    expect(mocks.titleInstructions.disabled).toBe(false);
  });
});
