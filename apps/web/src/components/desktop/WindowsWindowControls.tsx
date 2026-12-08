import { useEffect, useSyncExternalStore } from "react";

import { useUsesCustomWindowsTitlebar } from "../../lib/windowControlsOverlay";

const WINDOWS_FULLSCREEN_CLASS_NAME = "electron-windows-fullscreen";

let maximizedSnapshot: boolean | null = null;
let fullscreenSnapshot: boolean | null = null;

function subscribeWindowMaximized(onChange: () => void): () => void {
  const bridge = window.desktopBridge;
  if (
    typeof bridge?.getWindowMaximizedState !== "function" ||
    typeof bridge.onWindowMaximizedStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowMaximizedStateChange((maximized) => {
    maximizedSnapshot = maximized;
    onChange();
  });
  maximizedSnapshot = bridge.getWindowMaximizedState();
  return () => {
    unsubscribe();
    maximizedSnapshot = null;
  };
}

function readWindowMaximized(): boolean {
  if (maximizedSnapshot === null) {
    const getWindowMaximizedState = window.desktopBridge?.getWindowMaximizedState;
    maximizedSnapshot =
      typeof getWindowMaximizedState === "function" ? getWindowMaximizedState() : false;
  }
  return maximizedSnapshot;
}

function subscribeWindowFullscreen(onChange: () => void): () => void {
  const bridge = window.desktopBridge;
  if (
    typeof bridge?.getWindowFullscreenState !== "function" ||
    typeof bridge.onWindowFullscreenStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowFullscreenStateChange((fullscreen) => {
    fullscreenSnapshot = fullscreen;
    onChange();
  });
  fullscreenSnapshot = bridge.getWindowFullscreenState();
  return () => {
    unsubscribe();
    fullscreenSnapshot = null;
  };
}

function readWindowFullscreen(): boolean {
  if (fullscreenSnapshot === null) {
    const getWindowFullscreenState = window.desktopBridge?.getWindowFullscreenState;
    fullscreenSnapshot =
      typeof getWindowFullscreenState === "function" ? getWindowFullscreenState() : false;
  }
  return fullscreenSnapshot;
}

export function WindowsWindowControls() {
  const enabled = useUsesCustomWindowsTitlebar();
  const maximized = useSyncExternalStore(
    subscribeWindowMaximized,
    readWindowMaximized,
    () => false,
  );
  const fullscreen = useSyncExternalStore(
    subscribeWindowFullscreen,
    readWindowFullscreen,
    () => false,
  );

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Synchronizes the document class so topbar insets collapse during Windows fullscreen.
  useEffect(() => {
    if (!enabled) return;
    document.documentElement.classList.toggle(WINDOWS_FULLSCREEN_CLASS_NAME, fullscreen);
    return () => {
      document.documentElement.classList.remove(WINDOWS_FULLSCREEN_CLASS_NAME);
    };
  }, [enabled, fullscreen]);

  if (!enabled || fullscreen) {
    return null;
  }

  return (
    <div
      data-windows-window-controls=""
      role="group"
      aria-label="Window controls"
      className="pointer-events-auto fixed top-[var(--workspace-controls-top)] right-[var(--workspace-windows-controls-right,0.5rem)] z-[60] flex h-[var(--workspace-topbar-height)] items-center gap-0.5 [-webkit-app-region:no-drag]"
    >
      <button
        type="button"
        aria-label="Minimize"
        onClick={() => void window.desktopBridge?.minimizeWindow?.()}
        className="flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <svg
          viewBox="0 0 10 10"
          className="size-2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.15}
          aria-hidden="true"
        >
          <path d="M1.5 5.25h7" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={maximized ? "Restore" : "Maximize"}
        onClick={() => void window.desktopBridge?.toggleMaximizeWindow?.()}
        className="flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <svg
          viewBox="0 0 10 10"
          className="size-2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.15}
          aria-hidden="true"
        >
          {maximized ? (
            <>
              <path d="M3.25 2.75v-.5a.5.5 0 0 1 .5-.5h4a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-.5" />
              <rect x="1.75" y="3.25" width="5" height="5" rx="0.75" />
            </>
          ) : (
            <rect x="1.75" y="1.75" width="6.5" height="6.5" rx="1" />
          )}
        </svg>
      </button>
      <button
        type="button"
        aria-label="Close"
        onClick={() => void window.desktopBridge?.closeWindow?.()}
        className="flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-destructive hover:text-destructive-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <svg
          viewBox="0 0 10 10"
          className="size-2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.15}
          aria-hidden="true"
        >
          <path d="M2 2l6 6M8 2L2 8" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
