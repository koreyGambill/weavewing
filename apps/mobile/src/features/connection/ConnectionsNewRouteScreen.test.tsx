import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { buildTrustedPairingInvite } from "@t3tools/shared/remote";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    // The app-wide error slot other features (composer sends, branch refreshes) write to.
    pendingConnectionError: null as string | null,
    connectPress: vi.fn(),
    paired: new Set<EnvironmentId>(),
    openURL: vi.fn(async () => {}),
    tailnet: null as { entry: ConnectionCatalogEntry; enabled: boolean } | null,
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Pressable: Children,
  Linking: { openSettings: vi.fn(), openURL: harness.openURL },
  StyleSheet: { absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  RadialGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: vi.fn() },
  useIsFocused: () => true,
  useNavigation: () => ({ canGoBack: () => true, goBack: vi.fn(), dispatch: vi.fn() }),
  useRoute: () => ({ name: "ConnectionsNew" }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: false, isSignedIn: false }) }));
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [null, vi.fn()],
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: vi.fn(async () => {}),
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({
    children,
    title,
    footer,
  }: {
    children?: ReactNode;
    title?: string;
    footer?: string;
  }) => (
    <section>
      {title}
      {children}
      {footer}
    </section>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    onChangeText,
  }: {
    accessibilityLabel: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      onInput={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    actions,
  }: {
    children?: ReactNode;
    actions: ReadonlyArray<{ accessibilityLabel: string; disabled: boolean; onPress: () => void }>;
  }) => (
    <>
      {actions.map((action) => (
        <button
          key={action.accessibilityLabel}
          aria-label={action.accessibilityLabel}
          disabled={action.disabled}
          onClick={action.onPress}
        />
      ))}
      {children}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: vi.fn(),
  openSettings: vi.fn(),
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => false,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: {},
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments:
      harness.tailnet === null
        ? [...harness.paired].map((environmentId) => ({
            environmentId,
            entry: { enabled: false },
          }))
        : [
            {
              entry: harness.tailnet.entry,
              connection: { phase: "connected" },
              serverConfig: { settings: { tailnetConnect: { enabled: harness.tailnet.enabled } } },
            },
          ],
  }),
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  setPendingConnectionError: (message: string | null) => {
    harness.pendingConnectionError = message;
  },
  useRemoteConnections: () => ({
    connectionPairingUrl: "",
    connectedEnvironments: [],
    pairingConnectionError: harness.pendingConnectionError,
    onChangeConnectionPairingUrl: vi.fn(),
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

it("does not show another feature's error as a pairing failure", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = "Could not send the message.";
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));

  expect(container.textContent).not.toContain("Could not send the message.");
  expect(container.textContent).toContain("For machines on your local network or tailnet.");

  act(() => root.unmount());
  // Leaving the form must not wipe an error that belongs to another screen.
  expect(harness.pendingConnectionError).toBe("Could not send the message.");
});

it("opens the existing pairing page only for a host that offers Tailnet pairing", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  const identity = {
    connectionId: "laptop-direct",
    environmentId: EnvironmentId.make("laptop"),
    label: "Laptop",
  };
  harness.tailnet = {
    enabled: false,
    entry: {
      enabled: true,
      target: new BearerConnectionTarget(identity),
      profile: Option.some(
        new BearerConnectionProfile({
          ...identity,
          httpBaseUrl: "http://laptop.example.ts.net:3773/",
          wsBaseUrl: "ws://laptop.example.ts.net:3773/",
        }),
      ),
    },
  };
  harness.openURL.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    expect(container.querySelector("button:not([aria-label])")).toBeNull();
    harness.tailnet.enabled = true;
    act(() =>
      root.render(
        <ConnectionsNewRouteScreen key="tailnet-enabled" route={{ params: undefined }} />,
      ),
    );
    const findComputers = container.querySelector<HTMLButtonElement>("button:not([aria-label])");
    expect(findComputers?.textContent).toBe("Find computers on Tailscale");
    await act(async () => findComputers?.click());
    expect(harness.openURL).toHaveBeenCalledExactlyOnceWith(
      "http://laptop.example.ts.net:3773/tailnet",
    );
  } finally {
    act(() => root.unmount());
    harness.tailnet = null;
  }
});

it("confirms a multi-computer invitation and retries only computers that need pairing", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  const laptop = EnvironmentId.make("laptop");
  const desktop = EnvironmentId.make("desktop");
  const server = EnvironmentId.make("server");
  harness.paired.add(laptop);
  let serverReachable = false;
  harness.connectPress.mockImplementation(async (_url: string, id: EnvironmentId) => {
    if (id === server && !serverReachable) return { ok: false, error: "Server is unreachable." };
    harness.paired.add(id);
    return { ok: true, error: null };
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
    const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    address.value = buildTrustedPairingInvite([
      {
        environmentId: laptop,
        label: "Laptop",
        origin: "https://laptop.example.test",
        credential: "laptop-code",
      },
      {
        environmentId: desktop,
        label: "Desktop",
        origin: "https://desktop.example.test",
        credential: "desktop-code",
      },
      {
        environmentId: server,
        label: "Server",
        origin: "https://server.example.test",
        credential: "server-code",
      },
    ]);
    act(() => address.dispatchEvent(new Event("input", { bubbles: true })));
    expect(container.textContent).toContain("Pair with these computers");
    expect(container.textContent).toContain("https://laptop.example.test · Already paired");
    expect(harness.connectPress).not.toHaveBeenCalled();

    const confirm = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Pair computers"]')!.click();
    await act(async () => confirm());
    expect(container.textContent).toContain("Server is unreachable.");
    expect(harness.connectPress).toHaveBeenNthCalledWith(
      1,
      "https://desktop.example.test/#token=desktop-code",
      desktop,
      true,
    );
    expect(harness.connectPress).toHaveBeenNthCalledWith(
      2,
      "https://server.example.test/#token=server-code",
      server,
      true,
    );

    serverReachable = true;
    await act(async () => confirm());
    expect(container.textContent).not.toContain("Server is unreachable.");
    expect(container.textContent).toContain("https://server.example.test · Already paired");
    expect(harness.connectPress).toHaveBeenCalledTimes(3);
    expect(harness.connectPress).toHaveBeenLastCalledWith(
      "https://server.example.test/#token=server-code",
      server,
      true,
    );
  } finally {
    act(() => root.unmount());
    harness.paired.clear();
    harness.connectPress.mockReset();
  }
});
