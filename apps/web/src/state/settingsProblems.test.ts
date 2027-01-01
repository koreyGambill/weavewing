import { EnvironmentId, type SettingsProblem } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { settingsNoticesAtom } from "./settingsProblems";

const PC = EnvironmentId.make("computer-pc");
const WSL = EnvironmentId.make("computer-wsl");
const ATTIC = EnvironmentId.make("computer-attic");
const damaged = { path: "/home/me/settings.json", isKept: false } as const;

const computer = (
  label: string,
  target: object,
  settingsProblems: ReadonlyArray<SettingsProblem>,
  phase = "connected",
) => ({
  entry: { enabled: true, target: { label, ...target } },
  connection: { phase },
  serverConfig: { settingsProblems, availableEditors: ["vscode"] },
});
const pc = (problems: ReadonlyArray<SettingsProblem> = []) =>
  computer(
    "Windows",
    { _tag: "PrimaryConnectionTarget", httpBaseUrl: "http://localhost/" },
    problems,
  );
const wsl = (problems: ReadonlyArray<SettingsProblem>, phase?: string) =>
  computer(
    "WSL (Ubuntu)",
    { _tag: "BearerConnectionTarget", connectionId: "local:wsl:default" },
    problems,
    phase,
  );
const attic = (problems: ReadonlyArray<SettingsProblem>) =>
  computer("Attic", { _tag: "BearerConnectionTarget", connectionId: "bearer:attic" }, problems);

type Computers = ReadonlyArray<readonly [EnvironmentId, ReturnType<typeof computer>]>;
function setUp(computers: Computers) {
  vi.stubGlobal("window", { desktopBridge: {} });
  const known = Atom.make(new Map(computers));
  vi.spyOn(environmentPresentations, "presentationsAtom", "get").mockReturnValue(known as never);
  const stop = appAtomRegistry.mount(settingsNoticesAtom);
  // It may still follow the computers of the test before.
  appAtomRegistry.refresh(settingsNoticesAtom);
  return {
    notices: () => appAtomRegistry.get(settingsNoticesAtom),
    set: (next: Computers) => appAtomRegistry.set(known, new Map(next)),
    [Symbol.dispose]: stop,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("names each computer whose settings can't be read, and opens a file only on this one", () => {
  using app = setUp([
    [PC, pc()],
    [WSL, wsl([damaged])],
    [ATTIC, attic([damaged])],
  ]);
  expect(
    app.notices().map(({ environmentId, title, path, editors }) => ({
      environmentId,
      title,
      path,
      editors,
    })),
  ).toEqual([
    {
      environmentId: WSL,
      title: "Weavewing's settings on WSL (Ubuntu) can't be read",
      path: damaged.path,
      editors: ["vscode"],
    },
    {
      environmentId: ATTIC,
      title: "Weavewing's settings on Attic can't be read",
      path: damaged.path,
      editors: [],
    },
  ]);
});

it("keeps a computer's notice while it is away, and drops it once the file is repaired", () => {
  using app = setUp([
    [PC, pc()],
    [WSL, wsl([damaged])],
  ]);
  const before = app.notices();
  app.set([
    [PC, pc()],
    [WSL, wsl([], "reconnecting")],
  ]);
  expect(app.notices()).toEqual(before);
  app.set([
    [PC, pc()],
    [WSL, wsl([])],
  ]);
  expect(app.notices()).toEqual([]);
});

it("names no computer while there is one, and says when reading isn't allowed", () => {
  using app = setUp([[PC, pc([{ ...damaged, isForbidden: true }])]]);
  const [notice] = app.notices();
  expect(notice).toMatchObject({ title: "Weavewing's settings can't be read", editors: [] });
  expect(notice!.description).toMatch(
    /^Weavewing isn't allowed to read the file\. Until you change that, new threads and automations ask/,
  );
});

it("says after a start that everything else is at its defaults, too", () => {
  using app = setUp([[PC, pc([damaged])]]);
  expect(app.notices()[0]!.description).toMatch(
    /All other settings are at their defaults, so accounts you switched off can be used again\.$/,
  );
  app.set([[PC, pc([{ ...damaged, isKept: true }])]]);
  expect(app.notices()[0]!.description).not.toContain("defaults");
});

it("says that a file is missing, and what a restart would do", () => {
  using app = setUp([[PC, pc([{ ...damaged, isKept: true, isMissing: true }])]]);
  expect(app.notices()[0]).toMatchObject({
    editors: [],
    description:
      "The file is missing. Until you put it back, the last settings apply and no change can be saved. If it's still missing after a restart, the defaults apply.",
  });
});
