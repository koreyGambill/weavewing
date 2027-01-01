import { EnvironmentId, type SettingsProblem } from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  presentations: null as unknown,
  reread: vi.fn(),
  canCheck: true,
}));

vi.mock("react-native", () => ({
  Pressable: (props: { children: ReactNode; onPress: () => void; accessibilityLabel: string }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children: ReactNode }) => <p>{props.children}</p>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button type="button" aria-label={props.label} onClick={props.onPress} />
  ),
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: (props: { children: ReactNode }) => props.children,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { children: ReactNode }) => <section>{props.children}</section>,
}));
vi.mock("../../components/ui/useLargeText", () => ({ useLargeText: () => false }));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    get presentationsAtom() {
      return harness.presentations;
    },
  },
}));
vi.mock("../../state/server", () => ({ serverEnvironment: { rereadSettings: {} } }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => harness.canCheck }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => harness.reread }));

import { RegistryContext } from "@effect/atom-react";
import { SettingsProblemEntry } from "./SettingsProblemEntry";

const problem = { path: "/home/me/settings.json", isKept: true } as const;
const computer = (label: string, settingsProblems: ReadonlyArray<SettingsProblem>) => ({
  entry: { enabled: true, target: { label } },
  connection: { phase: "connected" },
  serverConfig: { settingsProblems, availableEditors: [] },
});
const show = (studio: ReadonlyArray<SettingsProblem>) =>
  new Map([
    [EnvironmentId.make("studio"), computer("Studio", studio)],
    [EnvironmentId.make("attic"), computer("Attic", [])],
  ]);

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let set: (studio: ReadonlyArray<SettingsProblem>) => Promise<void>;
const press = (label: string) =>
  act(async () => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click());

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  harness.canCheck = true;
  const registry = AtomRegistry.make();
  const presentations = Atom.make(show([problem]));
  harness.presentations = presentations;
  set = (studio) => act(async () => registry.set(presentations, show(studio)));
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <SettingsProblemEntry />
      </RegistryContext.Provider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const title = "Weavewing's settings on Studio can't be read";

it("names the computer, its file and what applies, and goes once the file is repaired", async () => {
  await press(title);
  expect(host.querySelector("section")?.textContent).toContain(problem.path);
  expect(host.querySelector("section")?.textContent).toContain("the last settings apply");
  await set([]);
  expect(host.textContent).toBe("");
});

it("says what a check found", async () => {
  await press(title);
  harness.reread.mockResolvedValueOnce({ _tag: "Success" });
  await press("Check again");
  expect(harness.reread).toHaveBeenCalledWith({ environmentId: "studio", input: {} });
  expect(host.textContent).toContain("It still can't be read.");
  harness.reread.mockResolvedValueOnce({ _tag: "Failure" });
  await press("Check again");
  expect(host.textContent).toContain("The check failed. Try again.");
});

it("offers no check on a connection that may not change settings", async () => {
  harness.canCheck = false;
  await press(title);
  expect(host.querySelector("section")?.textContent).toContain(problem.path);
  expect(host.querySelector('[aria-label="Check again"]')).toBeNull();
});
