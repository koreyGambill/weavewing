import type { DesktopReminder } from "@weave/contracts";
import * as Electron from "electron";

import type { Reminder } from "./meetingReminder.ts";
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

/** One card above every app. It never takes the keyboard, so nobody's typing ends up in it. */
export class ReminderWindow {
  private window: Electron.BrowserWindow | null = null;
  private keys = "";
  private shownAt = Infinity;
  private readonly platform: NodeJS.Platform;
  private readonly brand: { readonly appName: string; readonly icon: string | null };
  private readonly onAction: (action: ReminderAction) => void;

  constructor(
    platform: NodeJS.Platform,
    brand: { readonly appName: string; readonly icon: string | null },
    onAction: (action: ReminderAction) => void,
  ) {
    this.platform = platform;
    this.brand = brand;
    this.onAction = onAction;
  }

  close(): void {
    this.window?.destroy();
    this.window = null;
    this.keys = "";
  }

  async show({ events, card, sound }: Reminder, now: number, look: DesktopReminder): Promise<void> {
    if (card === null) return this.close();
    const window = (this.window ??= this.create());
    const { webContents } = window;
    const keys = JSON.stringify(card.keys);
    if (keys !== this.keys) {
      this.keys = keys;
      this.shownAt = Infinity;
      const html = reminderCardHtml(events, now, look, this.brand);
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const height: number = await webContents.executeJavaScript("document.body.offsetHeight");
      if (window.isDestroyed()) return;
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
      this.shownAt = performance.now();
    } else {
      const texts = JSON.stringify(events.map(({ start }) => startedAgo(start, now)));
      await webContents.executeJavaScript(
        `document.querySelectorAll(".since").forEach((line, i) => (line.textContent = ${texts}[i]))`,
      );
    }
    if (sound) await webContents.executeJavaScript(`document.querySelector("audio").play()`);
  }

  private create(): Electron.BrowserWindow {
    const window = new Electron.BrowserWindow({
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
      ...(this.platform === "darwin" ? { type: "panel" as const } : {}),
      webPreferences: {
        autoplayPolicy: "no-user-gesture-required",
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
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
      if (action && performance.now() - this.shownAt >= DEAF_MS) this.onAction(action);
    });
    return window;
  }
}
