import type { DesktopReminder } from "@weave/contracts";
import * as Electron from "electron";

import type { Reminder, ReminderEvent } from "./meetingReminder.ts";
import {
  parseReminderAction,
  reminderCardHtml,
  REMINDER_WIDTH,
  startedAgo,
  type ReminderAction,
} from "./reminderCard.ts";

/** The card appears under a hand that may just be clicking something else. */
const DEAF_MS = 500;
/** From the top of the screen, as a share of the height that is left. */
const TOP_SHARE = 0.25;

/** The events are those the card named when it was clicked. */
type OnAction = (action: ReminderAction, events: ReadonlyArray<ReminderEvent>) => void;

export const reminderWindowOptions = (
  platform: NodeJS.Platform,
): Electron.BrowserWindowConstructorOptions => ({
  width: REMINDER_WIDTH,
  height: 300,
  show: false,
  frame: false,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  skipTaskbar: true,
  alwaysOnTop: true,
  focusable: false,
  acceptFirstMouse: true,
  ...(platform === "darwin" ? { type: "panel" as const } : {}),
  webPreferences: {
    autoplayPolicy: "no-user-gesture-required",
    backgroundThrottling: false,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  },
});

/** One card above every app. It never takes the keyboard, so nobody's typing ends up in it. */
export class ReminderWindow {
  private window: Electron.BrowserWindow | null = null;
  /** What the page shows, or is being drawn to show. */
  private content = "";
  private events: ReadonlyArray<ReminderEvent> = [];
  /** Null while the page is being drawn, when a click could mean the old one. */
  private drawnAt: number | null = null;
  private soundDue = false;
  private readonly platform: NodeJS.Platform;
  private readonly brand: { readonly appName: string; readonly icon: string | null };
  private readonly createWindow: () => Electron.BrowserWindow;
  private readonly onAction: OnAction;

  constructor(
    platform: NodeJS.Platform,
    brand: { readonly appName: string; readonly icon: string | null },
    createWindow: () => Electron.BrowserWindow,
    onAction: OnAction,
  ) {
    this.platform = platform;
    this.brand = brand;
    this.createWindow = createWindow;
    this.onAction = onAction;
  }

  close(): void {
    this.window?.destroy();
    this.window = null;
    this.content = "";
    this.soundDue = false;
  }

  /** After a failure the next call starts over with a new window, and still owes the sound. */
  async show(
    { events, sound }: Reminder,
    now: number,
    { theme, sound: audio }: DesktopReminder,
  ): Promise<void> {
    this.soundDue ||= sound;
    const window = (this.window ??= this.prepare());
    const { webContents } = window;
    const content = JSON.stringify([events, theme, audio]);
    const isCurrent = () => this.window === window && this.content === content;
    try {
      if (content !== this.content) {
        this.content = content;
        this.drawnAt = null;
        const html = reminderCardHtml(events, now, { theme, sound: audio }, this.brand);
        await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const height: number = await webContents.executeJavaScript("document.body.offsetHeight");
        if (!isCurrent()) return;
        this.place(window, height);
        this.events = events;
        this.drawnAt = performance.now();
      } else {
        const texts = JSON.stringify(events.map(({ start }) => startedAgo(start, now)));
        await webContents.executeJavaScript(
          `document.querySelectorAll(".since").forEach((line, i) => (line.textContent = ${texts}[i]))`,
        );
      }
    } catch (error) {
      // A newer card interrupts the drawing of an older one, which is no failure.
      if (!isCurrent()) return;
      const { soundDue } = this;
      this.close();
      this.soundDue = soundDue;
      throw error;
    }
    if (!this.soundDue || !isCurrent() || this.drawnAt === null) return;
    this.soundDue = false;
    if (audio !== null)
      await webContents.executeJavaScript(`document.querySelector("audio").play()`);
  }

  private place(window: Electron.BrowserWindow, height: number): void {
    if (window.isVisible()) {
      window.setBounds({ ...window.getBounds(), height });
      return;
    }
    const { workArea } = Electron.screen.getDisplayNearestPoint(
      Electron.screen.getCursorScreenPoint(),
    );
    window.setBounds({
      x: Math.round(workArea.x + (workArea.width - REMINDER_WIDTH) / 2),
      y: Math.round(workArea.y + Math.max(0, workArea.height - height) * TOP_SHARE),
      width: REMINDER_WIDTH,
      height,
    });
    window.showInactive();
  }

  private prepare(): Electron.BrowserWindow {
    const window = this.createWindow();
    // Above full-screen apps too, where a meeting is missed most easily.
    window.setAlwaysOnTop(true, "screen-saver");
    if (this.platform === "darwin") {
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        // Electron's temporary UIElement transformation would remove the app from the Dock.
        skipTransformProcessType: true,
      });
    }
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      const action = parseReminderAction(url);
      if (action && this.drawnAt !== null && performance.now() - this.drawnAt >= DEAF_MS)
        this.onAction(action, this.events);
    });
    return window;
  }
}
