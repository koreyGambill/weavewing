import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts";
import { it } from "@effect/vitest";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";

interface MenuItem {
  readonly label?: string;
  readonly click?: () => void;
}
const native = vi.hoisted(() => ({
  trays: [] as Array<{ title: string; menu: ReadonlyArray<MenuItem>; menus: number }>,
  cards: [] as Array<{
    html: string;
    visible: boolean;
    sounds: number;
    click: (path: string) => void;
  }>,
  /** What loading a page and playing its sound come to. */
  load: async (): Promise<void> => undefined,
  play: async (): Promise<void> => undefined,
}));
vi.mock("electron", () => ({
  Tray: class {
    entry = { title: "", menu: [] as ReadonlyArray<MenuItem>, menus: 0 };
    constructor() {
      native.trays.push(this.entry);
    }
    setTitle(title: string) {
      this.entry.title = title;
    }
    setContextMenu(menu: ReadonlyArray<MenuItem>) {
      this.entry.menu = menu;
      this.entry.menus += 1;
    }
    destroy() {
      native.trays.splice(native.trays.indexOf(this.entry), 1);
    }
  },
  BrowserWindow: class {
    static getAllWindows = () => native.cards;
    static getFocusedWindow = () => null;
    entry = this as unknown as (typeof native.cards)[number];
    html = "";
    visible = false;
    sounds = 0;
    navigate = (_event: { preventDefault: () => void }, _url: string): void => undefined;
    webContents = {
      setWindowOpenHandler: () => undefined,
      on: (_event: string, listener: typeof this.navigate) => {
        this.navigate = listener;
      },
      executeJavaScript: async (code: string) => {
        if (code.includes("offsetHeight")) return 300;
        if (!code.includes("play()")) return undefined;
        this.sounds += 1;
        return native.play();
      },
    };
    constructor() {
      native.cards.push(this.entry);
    }
    click = (path: string) =>
      this.navigate({ preventDefault: () => undefined }, `https://reminder.invalid/${path}`);
    loadURL = async (url: string) => {
      const html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
      await native.load();
      this.html = html;
    };
    setAlwaysOnTop = () => undefined;
    setVisibleOnAllWorkspaces = () => undefined;
    setBounds = () => undefined;
    getBounds = () => ({ x: 0, y: 0, width: 520, height: 300 });
    showInactive = () => {
      this.visible = true;
    };
    isVisible = () => this.visible;
    isDestroyed = () => !native.cards.includes(this.entry);
    destroy = () => {
      native.cards.splice(native.cards.indexOf(this.entry), 1);
    };
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
  },
  Menu: { buildFromTemplate: (items: ReadonlyArray<MenuItem>) => items },
  nativeImage: {
    createEmpty: () => ({ addRepresentation: () => undefined, setTemplateImage: () => undefined }),
  },
}));

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { installNextEvents } from "./DesktopNextEvents.ts";

const MINUTE_MS = 60_000;

const event = (title: string, start: number) => ({
  id: `office/${title}/single`,
  title,
  start: start * MINUTE_MS,
  end: (start + 15) * MINUTE_MS,
  tentative: false,
  private: false,
  calendar: "Office",
  color: "#3b82f6",
  meetingUrl: `https://meet.google.com/abc-defg-hij?${encodeURIComponent(title)}`,
});
const choose = (label: string) =>
  native.trays[0]!.menu.find((item) => item.label?.startsWith(label))!.click!();

/** What the card on screen says, line by line; empty without a visible card. */
const cardLines = () =>
  native.cards
    .filter(({ visible }) => visible)
    .flatMap(({ html }) =>
      [...html.matchAll(/<(?:h1|p|a)\b[^>]*>([^<]*)</g)].map(([, text]) => text!),
    );
const cardTitles = () =>
  native.cards
    .filter(({ visible }) => visible)
    .flatMap(({ html }) => [...html.matchAll(/<h1>([^<]*)/g)].map(([, title]) => title!));

const color = "rgb(20, 20, 28)";
const look = {
  silenced: [],
  theme: {
    dark: true,
    background: color,
    foreground: color,
    muted: color,
    border: color,
    primary: color,
    primaryForeground: color,
  },
  sound: "data:audio/mpeg;base64,aGVsbG8=",
};

/** The installed announcements, on a Mac whose windows are all closed unless told otherwise. */
const install = Effect.fnUntraced(function* (platform: NodeJS.Platform = "darwin") {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  native.load = async () => undefined;
  native.play = async () => undefined;
  yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
  // Lets a card finish drawing, and a second pass, after which it listens to clicks.
  const settle = Effect.promise(() => vi.advanceTimersByTimeAsync(1_000));
  const minutes = Effect.fnUntraced(function* (count: number) {
    for (let minute = 0; minute < count; minute += 1) {
      yield* TestClock.adjust(MINUTE_MS);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(MINUTE_MS));
    }
  });
  const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
  const opened: unknown[] = [];
  let windowsAsked = 0;
  const layer = Layer.mergeAll(
    DesktopIpc.layerTest({
      handle: (channel, handler) => void handlers.set(channel, handler),
      removeHandler: (channel) => void handlers.delete(channel),
      on: vi.fn(),
      removeAllListeners: vi.fn(),
    }),
    Layer.mock(DesktopAssets.DesktopAssets)({
      iconPaths: Effect.succeed({ ico: Option.none(), icns: Option.none(), png: Option.none() }),
    }),
    Layer.mock(ElectronShell.ElectronShell)({
      openExternal: (url) => Effect.sync(() => opened.push(url) > 0),
    }),
    ElectronWindow.layer,
    Layer.mock(DesktopWindow.DesktopWindow)({
      activate: Effect.sync(() => void (windowsAsked += 1)),
    }),
    DesktopClientSettings.layerTest(
      Option.some({ ...DEFAULT_CLIENT_SETTINGS, showNextEvent: true }),
    ),
  );
  const context = yield* Layer.build(layer).pipe(
    Effect.provideService(HostProcess.Platform, platform),
  );
  yield* installNextEvents().pipe(
    Effect.provide(context),
    Effect.provideService(HostProcess.Platform, platform),
  );
  const send = (input: object) =>
    Effect.promise(() =>
      Promise.resolve(
        handlers.get("desktop:set-next-events")!(
          { sender: { id: 1 } },
          { showNext: true, joined: [], reminder: null, ...input },
        ),
      ),
    );
  const settings = Context.get(context, DesktopClientSettings.DesktopClientSettings).get.pipe(
    Effect.map(Option.getOrThrow),
  );
  const windows = Context.get(context, ElectronWindow.ElectronWindow);
  return { minutes, settle, send, settings, opened, windows, windowsAsked: () => windowsAsked };
});

it.effect("announces in a Mac's menu bar with every window closed, for an hour", () =>
  Effect.gen(function* () {
    const { minutes, send, settings, opened, windowsAsked } = yield* install();
    expect(yield* send({ events: [event("Q&A", 53), event("Review", 90)] })).toBe(false);
    expect(native.trays).toMatchObject([{ title: "Q&A in 53m" }]);
    expect(native.trays[0]!.menu[0]!.label).toBe("Q&&A");
    yield* minutes(1);
    // The text counts on by itself, and the menu a user may be reading stays the same one.
    expect(native.trays).toMatchObject([{ title: "Q&A in 52m", menus: 1 }]);
    choose("Join on meet.google.com");
    choose("Open Calendar");
    expect(opened).toEqual(["https://meet.google.com/abc-defg-hij?Q%26A"]);
    expect(windowsAsked()).toBe(1);

    // The window that opens for it learns what it was opened for, once.
    const list = { events: [event("Review", 90)] };
    expect(yield* send(list)).toBe(true);
    expect(yield* send(list)).toBe(false);
    yield* minutes(60);
    expect(native.trays).toMatchObject([{ title: "Review in 29m" }]);
    yield* minutes(1);
    expect(native.trays).toEqual([]);

    yield* send(list);
    choose("Turn Off");
    expect(native.trays).toEqual([]);
    expect((yield* settings).showNextEvent).toBe(false);
    for (const meetingUrl of ["https://", "https://zoom.us.example.com/j/1", "vscode://file"]) {
      yield* send({ events: [{ ...event("Review", 90), meetingUrl }] });
      expect(native.trays).toMatchObject([{ title: "Review in 28m" }]);
      expect(native.trays[0]!.menu.some((item) => item.label?.startsWith("Join"))).toBe(false);
    }
  }).pipe(Effect.scoped),
);

it.effect("reminds of a meeting until it is answered, and keeps the other of two in view", () =>
  Effect.gen(function* () {
    const { minutes, settle, send, settings, opened } = yield* install();
    const events = [event("Standup", 2), event("Budget", 2), event("Retro", 6)];
    yield* send({ events, reminder: look });
    yield* minutes(1);
    expect(native.cards).toEqual([]);
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual(["Standup", "Budget"]);
    expect(native.cards[0]!.sounds).toBe(1);
    native.cards[0]!.click("snooze");
    expect(native.cards).toEqual([]);
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual(["Standup", "Budget"]);
    expect(native.cards[0]!.sounds).toBe(1);

    expect(native.trays).toMatchObject([{ title: "Standup +1 now" }]);
    native.cards[0]!.click("join/0");
    expect(native.cards).toEqual([]);
    expect(opened).toEqual(["https://meet.google.com/abc-defg-hij?Standup"]);
    expect(native.trays).toMatchObject([{ title: "Budget now" }]);

    yield* minutes(3);
    yield* settle;
    expect(cardTitles()).toEqual(["Retro"]);
    native.cards[0]!.click("silence/0");
    expect(native.cards).toEqual([]);
    expect((yield* settings).silencedMeetings).toEqual(["office/Retro"]);

    const unsafe = { ...look, theme: { ...look.theme, muted: "red; } body { display: none" } };
    expect((yield* Effect.exit(send({ events, reminder: unsafe })))._tag).toBe("Failure");
  }).pipe(Effect.scoped),
);

it.effect("draws the card again when a meeting turns private, with its time and nothing else", () =>
  Effect.gen(function* () {
    const { minutes, settle, send } = yield* install();
    yield* send({ events: [event("Doctor", 1)], reminder: look });
    yield* minutes(1);
    yield* settle;
    expect(cardLines()).toContain("Doctor");
    const hidden = {
      ...event("Doctor", 1),
      title: "Private event",
      private: true,
      tentative: true,
    };
    yield* send({ events: [hidden], reminder: look });
    yield* settle;
    expect(cardLines()).toEqual([
      "Starting now",
      "Private event",
      expect.stringMatching(/^[^·]+$/),
      "Join",
      "Don’t remind me of this event",
      "Snooze for a minute",
      "Dismiss",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("joins the meeting the card names, also when its link changes under the pointer", () =>
  Effect.gen(function* () {
    const { minutes, settle, send, opened } = yield* install();
    yield* send({ events: [event("Standup", 1)], reminder: look });
    yield* minutes(1);
    yield* settle;
    let finish = () => {};
    native.load = () => new Promise((resolve) => (finish = resolve));
    const at = (meetingUrl: string) => ({
      events: [{ ...event("Standup", 1), meetingUrl }],
      reminder: look,
    });
    yield* send(at("https://zoom.us/j/1"));
    const finishFirst = finish;
    native.cards[0]!.click("join/0");
    expect(opened).toEqual([]);
    yield* send(at("https://whereby.com/standup"));
    finish();
    yield* settle;
    finishFirst();
    yield* settle;
    native.cards[0]!.click("join/0");
    expect(opened).toEqual(["https://whereby.com/standup"]);
  }).pipe(Effect.scoped),
);

it.effect("still reminds when the sound fails, and tries a card again that did not load", () =>
  Effect.gen(function* () {
    const { minutes, settle, send } = yield* install();
    native.load = () => Promise.reject(new Error("no page"));
    native.play = () => Promise.reject(new Error("no audio"));
    yield* send({ events: [event("Standup", 1)], reminder: look });
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual([]);
    native.load = async () => undefined;
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual(["Standup"]);
    expect(native.cards[0]!.sounds).toBe(1);

    yield* send({ events: [event("Retro", 3)], reminder: { ...look, sound: null } });
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual(["Retro"]);
  }).pipe(Effect.scoped),
);

it.effect("never lets the card pass for a workspace window", () =>
  Effect.gen(function* () {
    const { minutes, settle, send, windows } = yield* install("linux");
    let close = () => {};
    const workspace = {
      isDestroyed: () => false,
      once: (_event: "closed", listener: () => void) => (close = listener),
    };
    yield* windows.setMain(workspace as never);
    yield* send({ events: [event("Standup", 1)], reminder: look });
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual(["Standup"]);
    yield* windows.clearMain(Option.none());
    expect(yield* windows.currentMainOrFirst).toEqual(Option.none());
    // Without this, the card would keep the app running after its last workspace closed.
    close();
    expect(native.cards).toEqual([]);
    yield* minutes(1);
    expect(native.cards).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("remembers a joined meeting when a window comes back without knowing it", () =>
  Effect.gen(function* () {
    const { minutes, settle, send } = yield* install();
    const events = [event("Standup", 1)];
    yield* send({ events, reminder: look, joined: [`${events[0]!.id}@${MINUTE_MS}`] });
    yield* send({ events, reminder: look, joined: [] });
    yield* minutes(1);
    yield* settle;
    expect(cardTitles()).toEqual([]);
  }).pipe(Effect.scoped),
);
