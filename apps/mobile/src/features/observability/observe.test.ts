import { afterEach, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  expoConfig: {
    extra: {
      appVariant: "development",
      relay: { url: null as string | null },
      eas: {
        projectId: undefined as string | undefined,
        observe: { endpointUrl: null as string | null },
      },
    },
  },
  configure: vi.fn(),
  dispatchEvents: vi.fn(async () => {}),
  reportError: vi.fn(),
  loadPreferences: vi.fn(async () => ({ crashReportsEnabled: true })),
}));

vi.mock("expo-constants", () => ({
  default: {
    get expoConfig() {
      return testState.expoConfig;
    },
  },
}));

vi.mock("expo-observe", () => ({
  Observe: {
    configure: testState.configure,
    dispatchEvents: testState.dispatchEvents,
    reportError: testState.reportError,
  },
}));

vi.mock("../../persistence/imperative", () => ({
  loadPreferences: testState.loadPreferences,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  testState.expoConfig = {
    extra: {
      appVariant: "development",
      relay: { url: null },
      eas: {
        projectId: undefined,
        observe: { endpointUrl: null },
      },
    },
  };
  testState.configure.mockReset();
  testState.dispatchEvents.mockReset();
  testState.reportError.mockReset();
  testState.loadPreferences.mockReset().mockResolvedValue({ crashReportsEnabled: true });
});

it("keeps crash reporting unavailable when relay URL is absent", async () => {
  vi.stubGlobal("__DEV__", true);
  vi.resetModules();

  const observe = await import("./observe");

  expect(observe.crashReportingAvailable).toBe(false);
  expect(testState.dispatchEvents).not.toHaveBeenCalled();
  expect(testState.configure).toHaveBeenCalledWith({
    dispatchingEnabled: false,
    environment: "development",
  });

  testState.configure.mockClear();
  await expect(observe.setCrashReportsEnabled(true)).resolves.toBeUndefined();
  expect(testState.dispatchEvents).not.toHaveBeenCalled();
  expect(testState.configure).toHaveBeenCalledWith({
    dispatchingEnabled: false,
    environment: "development",
  });
});

it.each([undefined, "", "   "])(
  "keeps crash reporting unavailable when relay URL is set but eas.projectId is %j",
  async (projectId) => {
    vi.stubGlobal("__DEV__", true);
    testState.expoConfig = {
      extra: {
        appVariant: "development",
        relay: { url: "https://relay.example.com" },
        eas: {
          projectId,
          observe: { endpointUrl: "https://relay.example.com/v1/mobile/observe" },
        },
      },
    };
    vi.resetModules();

    const observe = await import("./observe");

    expect(observe.crashReportingAvailable).toBe(false);
    expect(testState.dispatchEvents).not.toHaveBeenCalled();
    expect(testState.configure).toHaveBeenCalledWith({
      dispatchingEnabled: false,
      environment: "development",
    });

    testState.configure.mockClear();
    await expect(observe.setCrashReportsEnabled(true)).resolves.toBeUndefined();
    expect(testState.dispatchEvents).not.toHaveBeenCalled();
    expect(testState.configure).toHaveBeenCalledWith({
      dispatchingEnabled: false,
      environment: "development",
    });
  },
);

it("enables crash reporting and dispatches when both relay URL and eas.projectId are configured", async () => {
  vi.stubGlobal("__DEV__", true);
  testState.expoConfig = {
    extra: {
      appVariant: "preview",
      relay: { url: "https://relay.example.com" },
      eas: {
        projectId: "00000000-0000-4000-8000-000000000000",
        observe: { endpointUrl: "https://relay.example.com/v1/mobile/observe" },
      },
    },
  };
  vi.resetModules();

  const observe = await import("./observe");
  expect(observe.crashReportingAvailable).toBe(true);

  testState.configure.mockClear();
  testState.dispatchEvents.mockClear();
  await observe.setCrashReportsEnabled(true);
  expect(testState.dispatchEvents).toHaveBeenCalledTimes(1);
  expect(testState.configure).toHaveBeenCalledWith({
    dispatchingEnabled: true,
    environment: "preview",
  });
});
