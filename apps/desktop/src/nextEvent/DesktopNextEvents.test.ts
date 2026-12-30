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
import type { Reminder } from "./meetingReminder.ts";
import type { ReminderAction } from "./reminderCard.ts";

const reminder = vi.hoisted(() => ({
  titles: [] as ReadonlyArray<string>,
  sounds: 0,
  act: (_action: ReminderAction): void => undefined,
}));
vi.mock("./reminderWindow.ts", () => ({
  ReminderWindow: class {
    constructor(_platform: unknown, _brand: unknown, act: typeof reminder.act) {
      reminder.act = act;
    }
    async show({ events, sound }: Reminder) {
      reminder.titles = events.map(({ title }) => title);
      if (sound) reminder.sounds += 1;
    }
    close() {
      reminder.titles = [];
    }
  },
}));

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

/** The installed announcements on a Mac whose windows are all closed. */
const install = Effect.fnUntraced(function* () {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
  const minutes = Effect.fnUntraced(function* (count: number) {
    for (let minute = 0; minute < count; minute += 1) {
      yield* TestClock.adjust(MINUTE_MS);
      vi.advanceTimersByTime(MINUTE_MS);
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
    Layer.mock(ElectronWindow.ElectronWindow)({ main: Effect.succeedNone }),
    Layer.mock(DesktopWindow.DesktopWindow)({
      activate: Effect.sync(() => void (windowsAsked += 1)),
    }),
    DesktopClientSettings.layerTest(
      Option.some({ ...DEFAULT_CLIENT_SETTINGS, showNextEvent: true }),
    ),
  );
  const context = yield* Layer.build(layer);
  yield* installNextEvents().pipe(
    Effect.provide(context),
    Effect.provideService(HostProcess.Platform, "darwin"),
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
  return { minutes, send, settings, opened, windowsAsked: () => windowsAsked };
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
    const { minutes, send, settings, opened } = yield* install();
    const color = "rgb(20, 20, 28)";
    const theme = {
      dark: true,
      background: color,
      foreground: color,
      muted: color,
      border: color,
      primary: color,
      primaryForeground: color,
    };
    const look = { silenced: [], theme, sound: "data:audio/mpeg;base64,aGVsbG8=" };
    const events = [event("Standup", 2), event("Budget", 2), event("Retro", 6)];
    yield* send({ events, reminder: look });
    yield* minutes(1);
    expect(reminder).toMatchObject({ titles: [], sounds: 0 });
    yield* minutes(1);
    expect(reminder).toMatchObject({ titles: ["Standup", "Budget"], sounds: 1 });
    reminder.act({ type: "snooze" });
    expect(reminder.titles).toEqual([]);
    yield* minutes(1);
    expect(reminder).toMatchObject({ titles: ["Standup", "Budget"], sounds: 2 });

    expect(native.trays).toMatchObject([{ title: "Standup +1 now" }]);
    reminder.act({ type: "join", index: 0 });
    expect(reminder.titles).toEqual([]);
    expect(opened).toEqual(["https://meet.google.com/abc-defg-hij?Standup"]);
    expect(native.trays).toMatchObject([{ title: "Budget now" }]);

    yield* minutes(3);
    expect(reminder.titles).toEqual(["Retro"]);
    reminder.act({ type: "silence", index: 0 });
    expect(reminder.titles).toEqual([]);
    expect((yield* settings).silencedMeetings).toEqual(["office/Retro"]);

    const unsafe = { ...look, theme: { ...theme, muted: "red; } body { display: none" } };
    expect((yield* Effect.exit(send({ events, reminder: unsafe })))._tag).toBe("Failure");
  }).pipe(Effect.scoped),
);
