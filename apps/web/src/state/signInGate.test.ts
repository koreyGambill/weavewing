import { BearerConnectionTarget } from "@weave/client-runtime/connection";
import { EnvironmentId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import * as Auth from "../environments/primary/auth";
import {
  forgetConfirmedSignIn,
  hasConfirmedSignIn,
  rememberConfirmedSignIn,
  stuckNoteAtom,
} from "../environments/primary/confirmedSignIns";
import {
  __resetEarlyStartForTests,
  confirmingSignInAtom,
  mayOpenConnections,
} from "../environments/primary/earlyStart";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as Shell from "./shell";
import { isRefusedAtom, localSignInsAtom } from "./localSignIns";
import { environmentPresentations } from "./presentation";
import { environmentSession } from "./session";
import { resolveAuthGate, startConfirmedSignInNotes, startSignInGate } from "./signInGate";
import { environmentThreadShells } from "./threads";

/** Another one for each test, as the app remembers what it knows of a machine. */
let home = EnvironmentId.make("environment-home");
let homes = 0;
const start = new URL("http://localhost/");
const refusal = { status: "requires-auth", auth: null } as const;

/** What this device saved, and what a sign-in will answer. */
function setUp(options: {
  readonly desktop?: boolean;
  readonly home?: EnvironmentId | null;
  readonly threads?: number;
  readonly setUpDone?: boolean;
}) {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  vi.stubGlobal("localStorage", storage);
  const bridge = {
    getLocalEnvironmentEnabled: () => true,
    getHostEnvironmentId: async () => (options.home === undefined ? home : options.home),
    getLocalEnvironmentBootstraps: () => [],
  };
  vi.stubGlobal("window", { location: start, desktopBridge: bridge });
  rememberConfirmedSignIn(home);
  if (options.desktop === false) vi.stubGlobal("window", { location: start });
  __resetEarlyStartForTests();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: options.setUpDone === false ? null : "2026-01-01T00:00:00.000Z",
  });
  const threads = options.threads ?? 1;
  vi.spyOn(Shell.environmentShell, "stateValueAtom").mockReturnValue(
    Atom.make({ snapshot: threads === 0 ? Option.none() : Option.some({}) }) as never,
  );
  vi.spyOn(Shell, "allEnvironmentShellsBootstrappedAtom", "get").mockReturnValue(
    Atom.make(true) as never,
  );
  vi.spyOn(environmentThreadShells, "threadRefsAtom", "get").mockReturnValue(
    Atom.make(Array.from({ length: threads }, () => ({}))) as never,
  );
  type SignIn = Awaited<ReturnType<typeof Auth.resolveInitialServerAuthGateState>>;
  let answer = (_: SignIn) => {};
  let fail = (_: Error) => {};
  const signIn = vi.spyOn(Auth, "resolveInitialServerAuthGateState").mockReturnValue(
    new Promise<SignIn>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    }),
  );
  const connected = vi.fn();
  void mayOpenConnections().then(connected);
  const askedAgain = new Promise<void>((resolve) => startSignInGate(resolve));
  return { answer, fail, signIn, connected, askedAgain, storage };
}

const confirming = () => appAtomRegistry.get(confirmingSignInAtom);
/** Whether a promise is still open once everything that can run now has run. */
async function isOpen(promise: Promise<unknown>) {
  let open = true;
  void promise.finally(() => (open = false));
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
  return open;
}

beforeEach(() => {
  home = EnvironmentId.make(`environment-home-${homes++}`);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("asks the sign-in only once, however often a page is opened meanwhile", async () => {
  const { answer, signIn, connected, askedAgain } = setUp({});
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  expect(confirming()).toBe(true);
  expect(connected).not.toHaveBeenCalled();

  answer({ status: "authenticated" });
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
  expect(signIn).toHaveBeenCalledOnce();
  expect(confirming()).toBe(false);
  expect(connected).toHaveBeenCalledOnce();
});

it("forgets the machine at a refusal, and opens no connection", async () => {
  const { answer, signIn, connected, askedAgain } = setUp({});
  await resolveAuthGate(start);
  answer(refusal);
  await askedAgain;
  expect(hasConfirmedSignIn(home)).toBe(false);
  expect(await resolveAuthGate(start)).toBe(refusal);
  expect(signIn).toHaveBeenCalledOnce();
  expect(connected).not.toHaveBeenCalled();
});

const refuse = () => {
  throw new Error("The storage takes nothing");
};

it("deletes every note when the storage takes no shorter list", async () => {
  const { answer, askedAgain, storage } = setUp({});
  rememberConfirmedSignIn(EnvironmentId.make("environment-wsl"));
  await resolveAuthGate(start);
  storage.setItem = refuse;
  answer(refusal);
  await askedAgain;
  expect(hasConfirmedSignIn(home)).toBe(false);
  expect(appAtomRegistry.get(stuckNoteAtom)).toBe(false);
  expect(await resolveAuthGate(start)).toBe(refusal);
});

it("takes the list away and says that it may show again when the storage keeps the note", async () => {
  const { answer, askedAgain, storage } = setUp({});
  const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
  const stop = startConfirmedSignInNotes();
  await resolveAuthGate(start);
  storage.setItem = refuse;
  storage.removeItem = refuse;
  answer(refusal);
  await askedAgain;
  expect(await resolveAuthGate(start)).toBe(refusal);
  expect(confirming()).toBe(false);
  expect(toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "The saved thread list may show again", timeout: 0 }),
  );
  stop();
  appAtomRegistry.set(stuckNoteAtom, false);
});

it("takes the list away even when something fails on the way", async () => {
  const { answer, askedAgain, storage } = setUp({});
  await resolveAuthGate(start);
  // Reading it is never expected to fail; whatever does, the list must not stay.
  using _failing = vi.spyOn(appAtomRegistry, "set").mockImplementation(refuse);
  using report = vi.spyOn(console, "error").mockReturnValue(undefined);
  storage.setItem = refuse;
  answer(refusal);
  await askedAgain;
  expect(await resolveAuthGate(start)).toBe(refusal);
  expect(report).toHaveBeenCalledOnce();
});

it("keeps the note when no server answers, and reports that as before", async () => {
  const { fail, connected, askedAgain } = setUp({});
  await resolveAuthGate(start);
  fail(new Error("No answer"));
  await askedAgain;
  await expect(resolveAuthGate(start)).rejects.toThrow("No answer");
  expect(hasConfirmedSignIn(home)).toBe(true);
  // The error page waits for a connection to come back.
  expect(connected).toHaveBeenCalledOnce();
});

it.each([
  ["nothing readable was saved", { threads: 0 }],
  ["another server lies in the app's home", { home: EnvironmentId.make("environment-other") }],
  ["no server has run there yet", { home: null }],
  ["the page is open in a browser", { desktop: false }],
  ["the setup was never finished", { setUpDone: false }],
] as const)("waits for the sign-in as before when %s", async (_, options) => {
  const { answer } = setUp(options);
  const gate = resolveAuthGate(start);
  expect(await isOpen(gate)).toBe(true);
  expect(confirming()).toBe(false);
  answer({ status: "authenticated" });
  expect(await gate).toEqual({ status: "authenticated" });
});

it("never shows a saved list on the pairing page", async () => {
  const { answer } = setUp({});
  const gate = resolveAuthGate(new URL("http://localhost/pair"));
  expect(await isOpen(gate)).toBe(true);
  answer(refusal);
  expect(await gate).toBe(refusal);
});

it("notes which machines of the app confirmed the sign-in, and forgets one that refuses", () => {
  setUp({ home: null });
  const wsl = EnvironmentId.make(`${home}-wsl`);
  const starting = EnvironmentId.make(`${home}-starting`);
  const remote = EnvironmentId.make(`${home}-remote`);
  const entry = (
    environmentId: EnvironmentId,
    connectionId: string,
  ): { target: BearerConnectionTarget; starting?: true } => ({
    target: new BearerConnectionTarget({ environmentId, label: "Machine", connectionId }),
  });
  const session = (scopes: ReadonlyArray<string>) =>
    AsyncResult.success({ authenticated: true, scopes, permissions: scopes });
  const answers = new Map([
    [home, Atom.make(session(["orchestration:read"]))],
    [wsl, Atom.make(session(["orchestration:read"]))],
    [starting, Atom.make(session(["orchestration:read"]))],
    [remote, Atom.make(session(["orchestration:read"]))],
  ]);
  vi.spyOn(environmentCatalog, "catalogValueAtom", "get").mockReturnValue(
    Atom.make({
      isReady: true,
      entries: new Map([
        [home, entry(home, "local:primary")],
        [wsl, entry(wsl, "local:wsl:default")],
        [starting, { ...entry(starting, "local:wsl:other"), starting: true }],
        [remote, entry(remote, "laptop")],
      ]),
    }) as never,
  );
  const presentations = Atom.make(new Map<EnvironmentId, { connection: { phase: string } }>());
  vi.spyOn(environmentPresentations, "presentationsAtom", "get").mockReturnValue(
    presentations as never,
  );
  vi.spyOn(environmentSession, "sessionStateAtom").mockImplementation(
    (id) => answers.get(id) as never,
  );
  forgetConfirmedSignIn(home);
  appAtomRegistry.refresh(localSignInsAtom);
  const stop = startConfirmedSignInNotes();
  expect([home, wsl, starting, remote].map(hasConfirmedSignIn)).toEqual([true, true, false, false]);
  expect(appAtomRegistry.get(isRefusedAtom(wsl))).toBe(false);
  appAtomRegistry.set(answers.get(wsl)!, session([]));
  expect([home, wsl].map(hasConfirmedSignIn)).toEqual([true, false]);
  expect(appAtomRegistry.get(isRefusedAtom(wsl))).toBe(true);
  // An answer from before the refusal, while a new attempt runs, brings nothing back.
  appAtomRegistry.set(answers.get(wsl)!, session(["orchestration:read"]));
  expect(appAtomRegistry.get(isRefusedAtom(wsl))).toBe(true);
  expect(hasConfirmedSignIn(wsl)).toBe(false);
  appAtomRegistry.set(presentations, new Map([[wsl, { connection: { phase: "connected" } }]]));
  expect(appAtomRegistry.get(isRefusedAtom(wsl))).toBe(false);
  expect(hasConfirmedSignIn(wsl)).toBe(true);
  stop();
});
