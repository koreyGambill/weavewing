import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  expoConfig: {
    extra: {
      appVariant: "development",
      relay: { url: null as string | null },
      eas: {
        observe: { endpointUrl: null as string | null },
      },
    },
  },
  configure: vi.fn(),
  dispatchEvents: vi.fn(async () => {}),
  reportError: vi.fn(),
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

afterEach(() => {
  vi.unstubAllGlobals();
  testState.configure.mockReset();
  testState.dispatchEvents.mockReset();
  testState.reportError.mockReset();
});

const mobileRoot = NodePath.resolve(import.meta.dirname, "../../..");

it("patches Android expo-observe to skip ObservabilityManager when projectId is missing and compiles it from source", () => {
  const observeModulePath = NodePath.join(
    mobileRoot,
    "node_modules/expo-observe/android/src/main/java/expo/modules/observe/ObserveModule.kt",
  );
  const source = NodeFS.readFileSync(observeModulePath, "utf8");

  expect(source).not.toContain("private lateinit var observabilityManager: ObservabilityManager");
  expect(source).toContain("private var observabilityManager: ObservabilityManager? = null");
  expect(source).toContain("val manifest = getManifest(constants)");
  expect(source).toContain("val projectId = manifest?.projectId");
  expect(source).toContain("if (!projectId.isNullOrBlank())");
  expect(source).toContain("observabilityManager?.scheduleBackgroundDispatch()");
  expect(source).toContain("observabilityManager?.dispatchUnsentMetrics()");
  expect(source).toContain("observabilityManager?.dispatchUnsentLogs()");
  expect(source).toContain("observabilityManager?.dispatchUnsentSpans()");

  const packageJson = JSON.parse(
    NodeFS.readFileSync(NodePath.join(mobileRoot, "package.json"), "utf8"),
  ) as {
    readonly expo?: {
      readonly autolinking?: {
        readonly buildFromSource?: ReadonlyArray<string>;
      };
    };
  };
  expect(packageJson.expo?.autolinking?.buildFromSource).toContain("expo-observe");
});

it("keeps crash reporting disabled without throwing when relay URL and eas.projectId are absent", async () => {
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
  await expect(observe.setCrashReportsEnabled(false)).resolves.toBeUndefined();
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
