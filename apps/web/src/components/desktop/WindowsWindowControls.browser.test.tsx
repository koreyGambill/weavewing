import "../../index.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";

import type { DesktopBridge } from "@weave/contracts";

import { WindowsWindowControls } from "./WindowsWindowControls";

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");

function stubNavigatorPlatform(platform: string): Disposable {
  Object.defineProperty(navigator, "platform", {
    configurable: true,
    value: platform,
  });
  return {
    [Symbol.dispose]() {
      if (originalPlatformDescriptor) {
        Object.defineProperty(navigator, "platform", originalPlatformDescriptor);
      }
    },
  };
}

function stubDesktopBridge(bridge: Partial<DesktopBridge> | undefined): Disposable {
  const previous = window.desktopBridge;
  if (bridge === undefined) {
    delete window.desktopBridge;
  } else {
    window.desktopBridge = bridge as DesktopBridge;
  }
  return {
    [Symbol.dispose]() {
      if (previous === undefined) {
        delete window.desktopBridge;
      } else {
        window.desktopBridge = previous;
      }
    },
  };
}

function cleanDocumentClasses(): Disposable {
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("electron-windows-fullscreen");
    },
  };
}

describe("WindowsWindowControls", () => {
  it("renders nothing off Windows or without window control IPC", async () => {
    using _platform = stubNavigatorPlatform("MacIntel");
    using _bridge = stubDesktopBridge({
      closeWindow: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    });

    await using _rendered = await render(<WindowsWindowControls />);
    expect(document.querySelector("[data-windows-window-controls]")).toBeNull();
  });

  it("invokes window control IPC, reflects maximize state, and hides in fullscreen", async () => {
    using _classes = cleanDocumentClasses();
    let maximized = false;
    let maximizedListener: ((next: boolean) => void) | undefined;
    let fullscreenListener: ((next: boolean) => void) | undefined;
    const minimizeWindow = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const toggleMaximizeWindow = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const closeWindow = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    using _platform = stubNavigatorPlatform("Win32");
    using _bridge = stubDesktopBridge({
      minimizeWindow,
      toggleMaximizeWindow,
      closeWindow,
      getWindowMaximizedState: () => maximized,
      onWindowMaximizedStateChange: (listener) => {
        maximizedListener = listener;
        return () => {
          maximizedListener = undefined;
        };
      },
      getWindowFullscreenState: () => false,
      onWindowFullscreenStateChange: (listener) => {
        fullscreenListener = listener;
        return () => {
          fullscreenListener = undefined;
        };
      },
    });

    await using _rendered = await render(<WindowsWindowControls />);

    const minimize = page.getByRole("button", { name: "Minimize" });
    const maximize = page.getByRole("button", { name: "Maximize" });
    const close = page.getByRole("button", { name: "Close" });

    await expect.element(minimize).toBeVisible();
    await expect.element(maximize).toBeVisible();
    await expect.element(close).toBeVisible();

    await userEvent.click(minimize);
    await userEvent.click(maximize);
    await userEvent.click(close);

    expect(minimizeWindow).toHaveBeenCalledTimes(1);
    expect(toggleMaximizeWindow).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);

    maximized = true;
    maximizedListener?.(true);
    await expect.element(page.getByRole("button", { name: "Restore" })).toBeVisible();

    fullscreenListener?.(true);
    await expect.poll(() => document.querySelector("[data-windows-window-controls]")).toBeNull();
    expect(document.documentElement.classList.contains("electron-windows-fullscreen")).toBe(true);

    fullscreenListener?.(false);
    await expect.element(page.getByRole("button", { name: "Restore" })).toBeVisible();
    expect(document.documentElement.classList.contains("electron-windows-fullscreen")).toBe(false);
  });
});
