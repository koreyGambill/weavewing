// @effect-diagnostics globalTimers:off - The menu bar's clock outlives every window's fiber.
import {
  DesktopNextEvents,
  type DesktopNextEventAction,
  type UpcomingEvent,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import { addSilenced, meetingKey, unjoinedFirst } from "@weave/shared/nextEvent";
import * as Electron from "electron";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import { APP_BASE_NAME } from "../app/DesktopBranding.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { NEXT_EVENT_ACTION_CHANNEL, SET_NEXT_EVENTS_CHANNEL } from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { meetingReminder, seriesOf, SNOOZE_MS, type ReminderCard } from "./meetingReminder.ts";
import { menuBarEntry, type MenuBarRow } from "./menuBarEntry.ts";
import { MENU_BAR_ICON } from "./menuBarIcon.ts";
import { ReminderWindow, reminderWindowOptions } from "./reminderWindow.ts";

const MINUTE_MS = 60_000;
/** How long the last list holds with no window open to bring a newer one. */
const LIST_HOLDS_MS = 60 * MINUTE_MS;

function menuBarIcon(): Electron.NativeImage {
  const icon = Electron.nativeImage.createEmpty();
  icon.addRepresentation({ scaleFactor: 1, dataURL: MENU_BAR_ICON[1] });
  icon.addRepresentation({ scaleFactor: 2, dataURL: MENU_BAR_ICON[2] });
  icon.setTemplateImage(true);
  return icon;
}

/** The entry in the menu bar of a Mac. It exists only while there is an event to announce. */
class MenuBar {
  private tray: Electron.Tray | null = null;
  private title = "";
  private rows = "";
  private readonly onRow: (row: MenuBarRow) => void;

  constructor(onRow: (row: MenuBarRow) => void) {
    this.onRow = onRow;
  }

  show(entry: ReturnType<typeof menuBarEntry>): void {
    if (entry === null) {
      this.tray?.destroy();
      this.tray = null;
      this.title = "";
      this.rows = "";
      return;
    }
    this.tray ??= new Electron.Tray(menuBarIcon());
    if (entry.title !== this.title) {
      this.title = entry.title;
      this.tray.setTitle(entry.title, { fontType: "monospacedDigit" });
    }
    // A new menu closes the one being read, so an unchanged one stays.
    const rows = JSON.stringify(entry.rows);
    if (rows === this.rows) return;
    this.rows = rows;
    this.tray.setContextMenu(
      Electron.Menu.buildFromTemplate(
        entry.rows.map((row) =>
          row.type === "separator"
            ? row
            : {
                // A single ampersand would mark a shortcut letter and vanish.
                label: row.label.replaceAll("&", "&&"),
                enabled: row.type !== "text",
                click: () => this.onRow(row),
              },
        ),
      ),
    );
  }
}

/**
 * Announces the next event from the main process, so it appears once, and stays while every window
 * is closed. The windows only bring the list.
 */
export const installNextEvents = Effect.fn("desktop.nextEvents.install")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const shell = yield* ElectronShell.ElectronShell;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const platform = yield* HostProcess.Platform;
  const { png } = yield* (yield* DesktopAssets.DesktopAssets).iconPaths;
  const clock = yield* Clock.Clock;
  const context = yield* Effect.context<never>();
  const run = Effect.runForkWith(context);
  const runSync = Effect.runSyncWith(context);

  let list: (DesktopNextEvents & { readonly receivedAt: number }) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let calendarAskedFor = false;

  const act = Effect.fn("desktop.nextEvents.act")(
    function* (action: DesktopNextEventAction) {
      const window = yield* electronWindow.main;
      if (Option.isSome(window) && !window.value.isDestroyed()) {
        window.value.webContents.send(NEXT_EVENT_ACTION_CHANNEL, action);
        if (action.type === "open-calendar") yield* desktopWindow.activate;
      } else if (action.type === "open-calendar") {
        // The new window asks for it once it is ready to show it.
        calendarAskedFor = true;
        yield* desktopWindow.activate;
      } else {
        const settings = yield* clientSettings.get;
        if (Option.isNone(settings) || action.type === "joined") return;
        yield* clientSettings.set({
          ...settings.value,
          ...(action.type === "turn-off"
            ? { showNextEvent: false }
            : { silencedMeetings: addSilenced(settings.value.silencedMeetings, action.series) }),
        });
      }
    },
    Effect.catchCause((cause) => Effect.logWarning("Could not carry out a menu bar choice", cause)),
  );

  const joined = new Set<string>();
  const dismissed = new Set<string>();
  const silenced = new Set<string>();
  const snoozed: Record<string, number> = {};
  let card: ReminderCard | null = null;

  const join = (event: UpcomingEvent) => {
    const key = meetingKey(event);
    joined.add(key);
    run(shell.openExternal(event.meetingUrl));
    run(act({ type: "joined", key }));
    update();
  };

  const menuBar = new MenuBar((row) => {
    if (row.type === "join") join(row.event);
    if (row.type === "turn-off") {
      if (list) list = { ...list, showNext: false };
      update();
    }
    if (row.type === "turn-off" || row.type === "open-calendar") run(act({ type: row.type }));
  });

  const watched = new WeakSet<Electron.BrowserWindow>();
  /** Off the Mac the app ends with its last workspace, so the card must not outlive that. */
  const endWithWorkspace = Effect.gen(function* () {
    const window = Option.getOrNull(yield* electronWindow.main);
    if (platform === "darwin" || window === null || watched.has(window)) return;
    watched.add(window);
    window.once("closed", () => {
      list = null;
      update();
    });
  });

  const reminderWindow = new ReminderWindow(
    platform,
    {
      appName: APP_BASE_NAME,
      icon: Option.match(png, {
        onNone: () => null,
        onSome: (path) =>
          Electron.nativeImage.createFromPath(path).resize({ width: 36, height: 36 }).toDataURL(),
      }),
    },
    () => runSync(electronWindow.create(reminderWindowOptions(platform), { auxiliary: true })),
    (action, shown) => {
      const chosen = "index" in action ? shown[action.index] : undefined;
      if (action.type === "snooze") {
        const until = clock.currentTimeMillisUnsafe() + SNOOZE_MS;
        for (const event of shown) snoozed[meetingKey(event)] = until;
      } else if (action.type === "silence") {
        if (!chosen) return;
        silenced.add(seriesOf(chosen));
        dismissed.add(meetingKey(chosen));
        run(act({ type: "silence", series: seriesOf(chosen) }));
      } else {
        for (const event of shown) dismissed.add(meetingKey(event));
        if (chosen) return join(chosen);
      }
      update();
    },
  );

  const update = () => {
    clearTimeout(timer);
    const now = clock.currentTimeMillisUnsafe();
    if (list !== null && now - list.receivedAt > LIST_HOLDS_MS) list = null;
    menuBar.show(
      list?.showNext ? menuBarEntry(unjoinedFirst(list.events, joined, now), now) : null,
    );
    const look = list?.reminder ?? null;
    const reminder = meetingReminder(
      look && list ? list.events : [],
      {
        answered: new Set([...joined, ...dismissed]),
        snoozed,
        silenced: new Set([...silenced, ...(look?.silenced ?? [])]),
        card,
      },
      now,
    );
    card = reminder.card;
    if (look && card) {
      reminderWindow
        .show(reminder, now, look)
        .catch((cause: unknown) =>
          run(Effect.logWarning("Could not draw or sound a reminder", cause)),
        );
    } else reminderWindow.close();
    if (list === null) return;
    const nextMinute = now - (now % MINUTE_MS) + MINUTE_MS;
    timer = setTimeout(update, Math.min(nextMinute, reminder.nextAt ?? Infinity) - now);
  };

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: SET_NEXT_EVENTS_CHANNEL,
      payload: Schema.NullOr(DesktopNextEvents),
      result: Schema.Boolean,
      handler: Effect.fn("desktop.nextEvents.setNextEvents")(function* (input) {
        yield* endWithWorkspace;
        // Kept here, because a window that is opened anew knows nothing of them.
        for (const key of input?.joined ?? []) joined.add(key);
        // The window's list is the whole truth, so "Remind me of all again" also counts here.
        silenced.clear();
        list = input && { ...input, receivedAt: clock.currentTimeMillisUnsafe() };
        update();
        const openCalendar = calendarAskedFor;
        calendarAskedFor = false;
        return openCalendar;
      }),
    }),
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      list = null;
      update();
    }),
  );
});
