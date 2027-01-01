import { BearerConnectionTarget } from "@weave/client-runtime/connection";
import { EMPTY_SHELL_STATE } from "@weave/client-runtime/state/shell";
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
  mayOpenConnection,
  openConnections,
  slowSignInAtom,
  stopHoldingOthers,
  waitsForSignInAtom,
} from "../environments/primary/earlyStart";
import * as Settings from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as Shell from "./shell";
import { isRefusedAtom, localSignInsAtom } from "./localSignIns";
import { environmentPresentations } from "./presentation";
import * as Primary from "./primaryEnvironment";
import { environmentSession } from "./session";
import {
  __resetSignInGateForTests,
  resolveAuthGate,
  showSignInError,
  startConfirmedSignInNotes,
  startSignInGate,
} from "./signInGate";
import { environmentThreadShells, olderSettledThreads } from "./threads";

/** Another one for each test, as the app remembers what it knows of a machine. */
let home = EnvironmentId.make("environment-home");
let homes = 0;
const start = new URL("http://localhost/");
const refusal = { status: "requires-auth", auth: null, refused: true } as const;
/** The sign-in broke off, as when the server restarts in the middle. */
const failure = { status: "requires-auth", auth: null } as const;

/** What this device saved, and what a sign-in will answer. */
function setUp(options: {
  readonly desktop?: boolean;
  readonly home?: EnvironmentId | null | Promise<EnvironmentId | null>;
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
  let serverReady = () => {};
  const bridge = {
    onLocalEnvironmentReady: (listener: () => void) => {
      serverReady = listener;
      return () => {};
    },
    getLocalEnvironmentEnabled: () => true,
    getHostEnvironmentId: async () => (options.home === undefined ? home : options.home),
    getLocalEnvironmentBootstraps: () => [],
  };
  vi.stubGlobal("window", { location: start, desktopBridge: bridge });
  rememberConfirmedSignIn(home);
  if (options.desktop === false) vi.stubGlobal("window", { location: start });
  __resetEarlyStartForTests();
  __resetSignInGateForTests();
  Settings.__setClientSettingsForTests({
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
  void mayOpenConnection(null).then(connected);
  const askedAgain = new Promise<void>((resolve) => startSignInGate(resolve));
  return { answer, fail, signIn, connected, askedAgain, storage, serverReady: () => serverReady() };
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
  vi.useRealTimers();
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

it("opens the connections when a second sign-in succeeds after a refusal", async () => {
  const { answer, signIn, connected, askedAgain } = setUp({});
  await resolveAuthGate(start);
  answer(refusal);
  await askedAgain;
  await resolveAuthGate(start);
  expect(connected).not.toHaveBeenCalled();
  signIn.mockResolvedValue({ status: "authenticated" });
  expect(await resolveAuthGate(new URL("http://localhost/pair"))).toEqual({
    status: "authenticated",
  });
  await mayOpenConnection(null);
  expect(connected).toHaveBeenCalledOnce();
});

it("asks again behind the list when the server restarts in the middle of the sign-in", async () => {
  vi.useFakeTimers();
  const { fail, signIn, connected, askedAgain } = setUp({});
  await resolveAuthGate(start);
  signIn.mockResolvedValueOnce(failure).mockResolvedValue({ status: "authenticated" });
  fail(new Error("HTTP 500"));
  await vi.advanceTimersByTimeAsync(1_000);
  // The list still shows, and nothing may leave the page yet.
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  expect(connected).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
  expect(hasConfirmedSignIn(home)).toBe(true);
  expect(signIn).toHaveBeenCalledTimes(3);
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

it("keeps the list and the note for as long as no server answers", async () => {
  vi.useFakeTimers();
  const { fail, signIn, askedAgain } = setUp({});
  await resolveAuthGate(start);
  signIn.mockImplementation(() => Promise.reject(new Error("No answer")));
  fail(new Error("No answer"));
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  expect(hasConfirmedSignIn(home)).toBe(true);
  // After 1, 2 and 4 seconds, and then every five.
  expect(signIn.mock.calls.length).toBeGreaterThan(100);
  expect(signIn.mock.calls.length).toBeLessThan(130);

  signIn.mockResolvedValue({ status: "authenticated" });
  await vi.advanceTimersByTimeAsync(5_000);
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
});

/** Which of these computers may be contacted, and which still waits with Send. */
function watchLocks(other: EnvironmentId) {
  const opened = new Set<string>();
  const computers = {
    other: { environmentId: other, isPrimary: false },
    own: { environmentId: home, isPrimary: true },
    "own by another address": { environmentId: home, isPrimary: false },
    "a new one": null,
  };
  for (const [name, computer] of Object.entries(computers))
    void mayOpenConnection(computer).then(() => opened.add(name));
  const waits = (id: EnvironmentId) => appAtomRegistry.get(waitsForSignInAtom(id));
  return { opened, sendWaits: () => ({ own: waits(home), other: waits(other) }) };
}
const OTHER = EnvironmentId.make("environment-other-computer");

it("holds only this computer back once the sign-in is slow, until it is confirmed", async () => {
  vi.useFakeTimers();
  const { answer, askedAgain } = setUp({});
  await resolveAuthGate(start);
  const { opened, sendWaits } = watchLocks(OTHER);
  await vi.advanceTimersByTimeAsync(14_900);
  expect([...opened]).toEqual([]);
  expect(sendWaits()).toEqual({ own: true, other: true });
  await vi.advanceTimersByTimeAsync(100);
  expect(opened).toEqual(new Set(["other", "a new one"]));
  expect(sendWaits()).toEqual({ own: true, other: false });
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(opened.has("own")).toBe(false);
  expect(opened.has("own by another address")).toBe(false);

  answer({ status: "authenticated" });
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
  expect(opened.size).toBe(4);
  expect(sendWaits()).toEqual({ own: false, other: false });
  expect(appAtomRegistry.get(slowSignInAtom)).toBeNull();
});

it("takes only this computer's list at a refusal that comes late, and never opens it", async () => {
  vi.useFakeTimers();
  const { answer, askedAgain } = setUp({});
  rememberConfirmedSignIn(OTHER);
  await resolveAuthGate(start);
  const { opened } = watchLocks(OTHER);
  await vi.advanceTimersByTimeAsync(40_000);
  answer(refusal);
  await askedAgain;
  expect(await resolveAuthGate(start)).toBe(refusal);
  expect([home, OTHER].map(hasConfirmedSignIn)).toEqual([false, true]);
  expect(opened).toEqual(new Set(["other", "a new one"]));
});

it.each([
  ["the server failed", true, "HTTP 500"],
  ["nothing has answered at all", false, "The server isn't answering."],
])(
  "shows the error of a start without a list when the user asks and %s",
  async (_, failed, text) => {
    vi.useFakeTimers();
    const { fail, signIn, connected, askedAgain } = setUp({});
    await resolveAuthGate(start);
    signIn.mockReturnValue(new Promise(() => {}));
    if (failed) fail(new Error("HTTP 500"));
    await vi.advanceTimersByTimeAsync(500);
    showSignInError();
    await askedAgain;
    await expect(resolveAuthGate(start)).rejects.toThrow(text);
    expect(hasConfirmedSignIn(home)).toBe(true);
    // The error page waits for a connection to come back.
    expect(connected).toHaveBeenCalledOnce();
  },
);

it("recovers by itself and deletes the note at a refusal, also after the user saw the error", async () => {
  const { askedAgain, signIn } = setUp({});
  await resolveAuthGate(start);
  showSignInError();
  await askedAgain;
  const shown = await resolveAuthGate(start).catch((error: unknown) => error);
  // The page goes on asking for as long as this holds.
  expect(Auth.canSignInRecover(shown)).toBe(true);
  expect(hasConfirmedSignIn(home)).toBe(true);

  const rejected = new Auth.PrimaryEnvironmentRequestError({
    operation: "fetch-session-state",
    status: 401,
    cause: null,
  });
  expect(Auth.canSignInRecover(rejected)).toBe(false);
  signIn.mockRejectedValue(rejected);
  await expect(resolveAuthGate(start)).rejects.toThrow("HTTP 401");
  expect(hasConfirmedSignIn(home)).toBe(false);
});

it("deletes a note that was written after the page was loaded, when the server refuses", async () => {
  const { signIn } = setUp({});
  forgetConfirmedSignIn(home);
  __resetEarlyStartForTests();
  signIn.mockResolvedValue({ status: "authenticated" });
  await resolveAuthGate(start);
  rememberConfirmedSignIn(home);
  signIn.mockResolvedValue(refusal);
  await resolveAuthGate(start);
  await vi.waitFor(() => expect(hasConfirmedSignIn(home)).toBe(false));
});

it("wakes the blocked connection to this computer once a refused sign-in succeeds", async () => {
  const { signIn } = setUp({ home: null });
  vi.spyOn(Primary, "primaryEnvironmentIdAtom", "get").mockReturnValue(Atom.make(home));
  const retryNow = vi.spyOn(environmentCatalog.retryNow, "run").mockResolvedValue(null as never);
  signIn.mockResolvedValue({ status: "authenticated" });
  await resolveAuthGate(start);
  retryNow.mockClear();
  await resolveAuthGate(start);
  expect(retryNow).not.toHaveBeenCalled();
  signIn.mockResolvedValue(refusal);
  await resolveAuthGate(start);
  signIn.mockResolvedValue({ status: "authenticated" });
  await resolveAuthGate(start);
  await resolveAuthGate(start);
  expect(retryNow).toHaveBeenCalledOnce();
  expect(retryNow.mock.calls[0]?.[1]).toBe(home);
});

it("knows a saved connection to this computer, also before the desktop app has named it", async () => {
  vi.useFakeTimers();
  let name = (_: string) => {};
  setUp({});
  window.desktopBridge!.getHostEnvironmentId = () => new Promise((resolve) => (name = resolve));
  __resetEarlyStartForTests();
  const opened = vi.fn();
  void mayOpenConnection({ environmentId: home, isPrimary: false }).then(opened);
  name(home);
  await vi.advanceTimersByTimeAsync(0);
  stopHoldingOthers();
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).not.toHaveBeenCalled();
  openConnections();
  await vi.advanceTimersByTimeAsync(0);
  expect(opened).toHaveBeenCalledOnce();
});

it("tries at once when the desktop app reports its server", async () => {
  vi.useFakeTimers();
  const { fail, signIn, serverReady, askedAgain } = setUp({});
  await resolveAuthGate(start);
  signIn.mockResolvedValue({ status: "authenticated" });
  fail(new Error("HTTP 500"));
  await vi.advanceTimersByTimeAsync(0);
  expect(signIn).toHaveBeenCalledOnce();
  serverReady();
  await vi.advanceTimersByTimeAsync(0);
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
});

it("draws the page without a list once the sign-in is slow, with only this computer held back", async () => {
  vi.useFakeTimers();
  const { answer, signIn, askedAgain } = setUp({ threads: 0 });
  const gate = resolveAuthGate(start);
  const { opened, sendWaits } = watchLocks(OTHER);
  await vi.advanceTimersByTimeAsync(14_900);
  expect(await isOpen(gate)).toBe(true);
  expect([...opened]).toEqual([]);

  await vi.advanceTimersByTimeAsync(100);
  expect(await gate).toEqual({ status: "confirming" });
  expect(opened).toEqual(new Set(["other", "a new one"]));
  expect(sendWaits()).toEqual({ own: true, other: false });
  expect(appAtomRegistry.get(slowSignInAtom)).toBe("This computer");
  // Another page is opened at once, and asks nobody again.
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  expect(signIn).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(opened).toEqual(new Set(["other", "a new one"]));

  answer({ status: "authenticated" });
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
  expect(opened.size).toBe(4);
});

it("never opens this computer at a refusal that comes late to a page without a list", async () => {
  vi.useFakeTimers();
  const { answer, askedAgain } = setUp({ threads: 0 });
  const gate = resolveAuthGate(start);
  const { opened } = watchLocks(OTHER);
  await vi.advanceTimersByTimeAsync(40_000);
  await gate;
  answer(refusal);
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual(refusal);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened).toEqual(new Set(["other", "a new one"]));
  expect(hasConfirmedSignIn(home)).toBe(false);
});

it("lets no other computer go ahead by the clock when somebody has not finished the setup", async () => {
  vi.useFakeTimers();
  setUp({ threads: 0, setUpDone: false });
  void resolveAuthGate(start);
  const { opened } = watchLocks(OTHER);
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...opened]).toEqual([]);
  expect(appAtomRegistry.get(slowSignInAtom)).toBeNull();
});

it("stops the clock at a refusal, and lets no other computer go ahead", async () => {
  vi.useFakeTimers();
  const { answer } = setUp({ threads: 0 });
  const gate = resolveAuthGate(start);
  const { opened } = watchLocks(OTHER);
  await vi.advanceTimersByTimeAsync(10_000);
  const timers = vi.getTimerCount();
  answer(refusal);
  expect(await gate).toEqual(refusal);

  // The one that stays is the limit for reading a saved list.
  expect(vi.getTimerCount()).toBe(timers - 1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...opened]).toEqual([]);
  expect(appAtomRegistry.get(slowSignInAtom)).toBeNull();
});

it("lets none go ahead when the refusal comes before this computer has its name", async () => {
  vi.useFakeTimers();
  let nameHome = (_: EnvironmentId) => {};
  const named = new Promise<EnvironmentId>((resolve) => (nameHome = resolve));
  const { answer } = setUp({ threads: 0, home: named });
  const gate = resolveAuthGate(start);
  const { opened } = watchLocks(OTHER);
  // The clock has run out, and waits for the name.
  await vi.advanceTimersByTimeAsync(20_000);
  answer(refusal);
  expect(await gate).toEqual(refusal);

  nameHome(home);
  await vi.advanceTimersByTimeAsync(60_000);
  expect([...opened]).toEqual([]);
  expect(appAtomRegistry.get(slowSignInAtom)).toBeNull();
});

it("waits for a slow first sign-in as long as a start without a list", async () => {
  vi.useFakeTimers();
  const { answer, askedAgain } = setUp({});
  await resolveAuthGate(start);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  answer({ status: "authenticated" });
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
});

it("still asks again when a server that took long to start breaks off", async () => {
  vi.useFakeTimers();
  const { fail, signIn, askedAgain } = setUp({});
  await resolveAuthGate(start);
  await vi.advanceTimersByTimeAsync(25_000);
  signIn.mockResolvedValue({ status: "authenticated" });
  fail(new Error("HTTP 500"));
  await vi.advanceTimersByTimeAsync(0);
  expect(await resolveAuthGate(start)).toEqual({ status: "confirming" });
  await vi.advanceTimersByTimeAsync(1_000);
  await askedAgain;
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
});

it("takes a refusal that the sign-in throws for one, at the first answer", async () => {
  const { fail, signIn, connected, askedAgain } = setUp({});
  await resolveAuthGate(start);
  fail(
    new Auth.PrimaryEnvironmentRequestError({
      operation: "fetch-session-state",
      status: 401,
      cause: null,
    }),
  );
  await askedAgain;
  await expect(resolveAuthGate(start)).rejects.toThrow("HTTP 401");
  expect(signIn).toHaveBeenCalledOnce();
  expect(hasConfirmedSignIn(home)).toBe(false);
  // Neither this computer nor WSL is contacted behind the error page.
  expect(await isOpen(mayOpenConnection(null))).toBe(true);
  expect(connected).not.toHaveBeenCalled();

  // "Try again" on that page.
  signIn.mockResolvedValue({ status: "authenticated" });
  expect(await resolveAuthGate(start)).toEqual({ status: "authenticated" });
  await mayOpenConnection(null);
  expect(connected).toHaveBeenCalledOnce();
});

it.each([
  ["throws", (page: ReturnType<typeof setUp>) => page.fail(new Error("No answer"))],
  ["only fails", (page: ReturnType<typeof setUp>) => page.answer(failure)],
])(
  "opens the connections when the check on the pairing page %s, and shows no list after it",
  async (_, end) => {
    const page = setUp({});
    const gate = resolveAuthGate(new URL("http://localhost/pair")).catch(() => null);
    expect(await isOpen(gate)).toBe(true);
    expect(page.connected).not.toHaveBeenCalled();
    end(page);
    await gate;
    await mayOpenConnection(null);
    expect(page.connected).toHaveBeenCalledOnce();
    expect(hasConfirmedSignIn(home)).toBe(true);
    page.signIn.mockReturnValue(new Promise(() => {}));
    expect(await isOpen(resolveAuthGate(start))).toBe(true);
    expect(confirming()).toBe(false);
  },
);

it("keeps the connections shut when the pairing page is refused", async () => {
  const { answer, connected } = setUp({});
  answer(refusal);
  await resolveAuthGate(new URL("http://localhost/pair"));
  expect(await isOpen(mayOpenConnection(null))).toBe(true);
  expect(connected).not.toHaveBeenCalled();
  expect(hasConfirmedSignIn(home)).toBe(false);
});

it("never shows a saved list on the pairing page", async () => {
  const { answer } = setUp({});
  const gate = resolveAuthGate(new URL("http://localhost/pair"));
  expect(await isOpen(gate)).toBe(true);
  answer(refusal);
  expect(await gate).toBe(refusal);
});

/** Machines of the app and one other, with what each server and connection says. */
function setUpMachines() {
  setUp({ home: null });
  forgetConfirmedSignIn(home);
  const wsl = EnvironmentId.make(`${home}-wsl`);
  const starting = EnvironmentId.make(`${home}-starting`);
  const remote = EnvironmentId.make(`${home}-remote`);
  const entry = (
    environmentId: EnvironmentId,
    connectionId: string,
  ): { target: BearerConnectionTarget; starting?: true } => ({
    target: new BearerConnectionTarget({ environmentId, label: "Machine", connectionId }),
  });
  type Session = AsyncResult.AsyncResult<object, unknown>;
  const sessions = new Map(
    [home, wsl, starting, remote].map((id) => [id, Atom.make<Session>(AsyncResult.initial(true))]),
  );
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
  const phases = Atom.make(new Map<EnvironmentId, { connection: { phase: string } }>());
  vi.spyOn(environmentPresentations, "presentationsAtom", "get").mockReturnValue(phases as never);
  vi.spyOn(environmentSession, "sessionStateAtom").mockImplementation(
    (id) => sessions.get(id) as never,
  );
  appAtomRegistry.refresh(localSignInsAtom);
  return {
    wsl,
    starting,
    remote,
    says: (id: EnvironmentId, session: Session) => appAtomRegistry.set(sessions.get(id)!, session),
    phase: (id: EnvironmentId, phase: string) =>
      appAtomRegistry.set(phases, new Map([[id, { connection: { phase } }]])),
    stop: startConfirmedSignInNotes(),
  };
}

const grants = (...scopes: ReadonlyArray<string>) =>
  AsyncResult.success({ authenticated: true, scopes, permissions: scopes });
const reads = grants("orchestration:read");
const isHidden = (id: EnvironmentId) => appAtomRegistry.get(isRefusedAtom(id));

it("notes which machines of the app confirmed the sign-in", () => {
  const { wsl, starting, remote, says, stop } = setUpMachines();
  for (const id of [home, wsl, starting, remote]) says(id, reads);
  expect([home, wsl, starting, remote].map(hasConfirmedSignIn)).toEqual([true, true, false, false]);
  stop();
});

it("leaves a deleted note deleted while the machine says nothing new", () => {
  const { wsl, says, stop } = setUpMachines();
  says(wsl, reads);
  // WSL has moved to another port and rejected the new sign-in.
  forgetConfirmedSignIn(wsl);
  says(home, reads);
  expect(hasConfirmedSignIn(home)).toBe(true);
  expect(hasConfirmedSignIn(wsl)).toBe(false);
  stop();
});

it("counts no older threads of a machine that refused the saved list", () => {
  const { wsl, says, stop } = setUpMachines();
  const shell = {
    ...EMPTY_SHELL_STATE,
    snapshot: Option.some({
      threads: [],
      olderSettled: {
        before: "2026-01-01T00:00:00.000Z",
        counts: [{ projectId: "project", count: 3 }],
      },
    }),
  };
  vi.spyOn(Shell.environmentShell, "stateAtom").mockReturnValue(
    Atom.make(AsyncResult.success(shell)) as never,
  );
  const older = () => appAtomRegistry.get(olderSettledThreads.olderSettledAtom(wsl));
  expect(older()?.counts.size).toBe(1);
  says(wsl, grants());
  expect(older()).toBeNull();
  stop();
});

it("hides a machine that refuses before it has confirmed, until it does", () => {
  const { wsl, says, phase, stop } = setUpMachines();
  rememberConfirmedSignIn(wsl);
  says(wsl, grants());
  expect(isHidden(wsl)).toBe(true);
  expect(hasConfirmedSignIn(wsl)).toBe(false);
  // An answer without a connection, while a new attempt runs, brings nothing back.
  says(wsl, reads);
  expect(isHidden(wsl)).toBe(true);
  phase(wsl, "connected");
  expect(isHidden(wsl)).toBe(false);
  expect(hasConfirmedSignIn(wsl)).toBe(true);
  stop();
});

it.each([
  ["before the first answer", false],
  ["after the access was confirmed", true],
] as const)(
  "never hides a machine that restarts, updates or is out of reach, %s",
  (_, confirmed) => {
    const { wsl, says, phase, stop } = setUpMachines();
    rememberConfirmedSignIn(wsl);
    if (confirmed) says(wsl, reads);
    for (const [state, session] of [
      ["reconnecting", null],
      ["offline", null],
      ["error", null],
      ["connecting", AsyncResult.fail(new TypeError("Failed to fetch"))],
      ["connecting", AsyncResult.fail({ _tag: "EnvironmentInternalError" })],
      ["available", AsyncResult.fail({ _tag: "EnvironmentTooManyAttemptsError" })],
      ["connected", AsyncResult.initial(true)],
    ] as const) {
      phase(wsl, state);
      if (session !== null) says(wsl, session);
      expect(isHidden(wsl)).toBe(false);
      expect(hasConfirmedSignIn(wsl)).toBe(true);
    }
    stop();
  },
);

it("keeps the threads when an access that was fine runs out, as after a long sleep", () => {
  const { wsl, says, phase, stop } = setUpMachines();
  says(wsl, reads);
  phase(wsl, "session-expired");
  // Only the next start waits for the sign-in again.
  expect(isHidden(wsl)).toBe(false);
  expect(hasConfirmedSignIn(wsl)).toBe(false);
  // The app has renewed it by itself.
  phase(wsl, "connected");
  expect(isHidden(wsl)).toBe(false);
  expect(hasConfirmedSignIn(wsl)).toBe(true);
  stop();
});

it.each([
  { result: refusal, opens: 0 },
  { result: { status: "authenticated" } as const, opens: 4 },
])(
  "opens no computer because this app's settings can't be read, until $result.status",
  async ({ result, opens }) => {
    vi.useFakeTimers();
    const { answer } = setUp({});
    vi.spyOn(Settings, "ensureClientSettingsHydrated").mockRejectedValue(new Error("damaged"));
    const gate = resolveAuthGate(start);
    const { opened } = watchLocks(OTHER);
    // The clock runs out meanwhile.
    await vi.advanceTimersByTimeAsync(60_000);
    expect([...opened]).toEqual([]);
    expect(confirming()).toBe(false);

    answer(result);
    expect(await gate).toEqual(result);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opened.size).toBe(opens);
    expect(appAtomRegistry.get(slowSignInAtom)).toBeNull();
  },
);
