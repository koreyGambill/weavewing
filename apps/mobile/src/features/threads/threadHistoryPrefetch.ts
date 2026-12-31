/**
 * How one request for an earlier history page ended. `busy` means another load already
 * held history; `skipped` means the runtime had nothing to load.
 */
export type ThreadHistoryLoadOutcome = "loaded" | "failed" | "busy" | "skipped";

/** `missing` means the history does not hold the entry; `stopped`, that the reader ended it. */
export type ThreadHistoryJumpOutcome = ThreadHistoryLoadOutcome | "missing" | "stopped";

/** What the feed shows above its oldest loaded row. */
export type ThreadHistoryPrefetchStatus = "idle" | "loading" | "failed" | "paused" | "offline";

export interface ThreadHistoryPrefetchSnapshot {
  readonly hasMoreHistory: boolean;
  /** The page cursor; a load that leaves it unchanged did not advance. */
  readonly cursor: string | null;
  /** The shared history state's own loading flag, which a jump's load also sets. */
  readonly loading: boolean;
  readonly failed: boolean;
  /** False while the environment is unreachable, when a page could only fail. */
  readonly connected: boolean;
  /** True until the list has placed its rows, or while a jump owns history loading. */
  readonly suspended: boolean;
  /** Scroll distance from the top of the content, header and top inset included. */
  readonly distanceFromStart: number;
  readonly viewportLength: number;
  /** The settled first window holds few messages to read, so one page loads at any distance. */
  readonly warmUp?: boolean;
}

/** The controller's state for the thread it last saw; replaced, never mutated. */
export interface ThreadHistoryPrefetchState {
  readonly threadKey: string | null;
  readonly inFlight: boolean;
  readonly pause: "budget" | "stalled" | "failed" | null;
  /** A page has loaded in this thread, so the status row keeps its place. */
  readonly loadedPage: boolean;
}

/** Load once fewer than this many screens of content remain above the viewport. */
const THREAD_HISTORY_PREFETCH_SCREENS = 1.5;
/** Pages loaded to fill a short feed before the reader scrolls; the button takes over after. */
export const THREAD_HISTORY_LOADS_WITHOUT_SCROLL = 3;

const INITIAL_STATE: ThreadHistoryPrefetchState = {
  threadKey: null,
  inFlight: false,
  pause: null,
  loadedPage: false,
};

/** The row's status: a running load wins over an earlier failure, so Retry shows progress. */
export function threadHistoryPrefetchStatus(
  state: ThreadHistoryPrefetchState,
  threadKey: string,
  history: Pick<
    ThreadHistoryPrefetchSnapshot,
    "hasMoreHistory" | "loading" | "failed" | "connected"
  >,
): ThreadHistoryPrefetchStatus {
  const current = state.threadKey === threadKey;
  if (history.loading || (current && state.inFlight)) return "loading";
  if (history.hasMoreHistory && !history.connected) return "offline";
  if (history.failed) return "failed";
  if (!history.hasMoreHistory) return "idle";
  if (current && state.pause === "failed") return "failed";
  if (current && state.pause !== null) return "paused";
  return "idle";
}

/**
 * Decides when the feed loads its next earlier page as the reader nears the top.
 * One request at a time; a failure waits for `loadNow`, and short or stuck feeds pause.
 * Read its state through `subscribe` and `getState`, as `useSyncExternalStore` does.
 */
export class ThreadHistoryPrefetchController {
  private state = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private requestToken = 0;
  private inFlightToken: number | null = null;
  private loadsWithoutScroll = 0;
  private cursorAtLastLoad: string | null = null;
  private warmed = false;
  /** The connection dropped since the last page settled, so a failed one is worth one more try. */
  private outage = false;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getState = () => this.state;

  /** Starts a load when the snapshot calls for one; returns whether it did. */
  evaluate(
    threadKey: string,
    snapshot: ThreadHistoryPrefetchSnapshot,
    load: () => Promise<ThreadHistoryLoadOutcome>,
  ): boolean {
    this.selectThread(threadKey);
    if (!snapshot.connected) {
      this.outage = true;
      return false;
    }
    if (this.outage && !this.state.inFlight && !snapshot.loading && !snapshot.suspended) {
      this.outage = false;
      if (snapshot.failed || this.state.pause === "failed")
        return this.loadNow(threadKey, snapshot, load);
    }
    // A jump or a reconnect can finish history or move past the page that failed.
    const movedPastPage =
      (this.state.pause === "stalled" || this.state.pause === "failed") &&
      snapshot.cursor !== this.cursorAtLastLoad;
    if (!snapshot.failed && !snapshot.loading && (!snapshot.hasMoreHistory || movedPastPage)) {
      if (!snapshot.hasMoreHistory) this.loadsWithoutScroll = 0;
      this.cursorAtLastLoad = null;
      this.update({ pause: null });
    }
    if (
      this.state.inFlight ||
      this.state.pause !== null ||
      snapshot.loading ||
      snapshot.failed ||
      snapshot.suspended ||
      !snapshot.hasMoreHistory ||
      snapshot.cursor === null ||
      snapshot.viewportLength <= 0
    ) {
      return false;
    }
    const warming = snapshot.warmUp === true && !this.warmed;
    if (
      !warming &&
      snapshot.distanceFromStart > snapshot.viewportLength * THREAD_HISTORY_PREFETCH_SCREENS
    ) {
      return false;
    }
    if (this.cursorAtLastLoad !== null && snapshot.cursor === this.cursorAtLastLoad) {
      this.update({ pause: "stalled" });
      return false;
    }
    if (this.loadsWithoutScroll >= THREAD_HISTORY_LOADS_WITHOUT_SCROLL) {
      this.update({ pause: "budget" });
      return false;
    }
    this.loadsWithoutScroll += 1;
    this.warmed = true;
    this.start(snapshot.cursor, load);
    return true;
  }

  /** A reader's scroll re-arms the pages a feed may load without scrolling. */
  noteUserScroll(threadKey: string): void {
    this.selectThread(threadKey);
    this.loadsWithoutScroll = 0;
    if (this.state.pause === "budget") this.update({ pause: null });
  }

  /** Loads on the reader's request, as a retry or past a pause; returns whether it started. */
  loadNow(
    threadKey: string,
    snapshot: Pick<ThreadHistoryPrefetchSnapshot, "loading" | "cursor">,
    load: () => Promise<ThreadHistoryLoadOutcome>,
  ): boolean {
    this.selectThread(threadKey);
    if (this.state.inFlight || snapshot.loading) return false;
    this.loadsWithoutScroll = 0;
    this.cursorAtLastLoad = null;
    this.start(snapshot.cursor, load);
    return true;
  }

  /** Forgets the previous thread's request, pause and counters when the key changes. */
  selectThread(threadKey: string): void {
    if (threadKey === this.state.threadKey) return;
    this.inFlightToken = null;
    this.loadsWithoutScroll = 0;
    this.cursorAtLastLoad = null;
    this.warmed = false;
    this.outage = false;
    this.state = { ...INITIAL_STATE, threadKey };
    this.notify();
  }

  private update(patch: Partial<ThreadHistoryPrefetchState>) {
    const next = { ...this.state, ...patch };
    if (
      next.inFlight === this.state.inFlight &&
      next.pause === this.state.pause &&
      next.loadedPage === this.state.loadedPage
    ) {
      return;
    }
    this.state = next;
    this.notify();
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  private start(cursor: string | null, load: () => Promise<ThreadHistoryLoadOutcome>) {
    const token = ++this.requestToken;
    this.inFlightToken = token;
    this.update({ inFlight: true, pause: null });
    const settle = (outcome: ThreadHistoryLoadOutcome) => {
      // A thread switch owns the controller now.
      if (this.inFlightToken !== token) return;
      this.inFlightToken = null;
      switch (outcome) {
        case "loaded":
          this.cursorAtLastLoad = cursor;
          this.update({ inFlight: false, loadedPage: true });
          return;
        case "busy":
          // Another load held history: this attempt does not count, and only that
          // load advancing the cursor lets prefetch continue.
          this.loadsWithoutScroll = Math.max(0, this.loadsWithoutScroll - 1);
          this.cursorAtLastLoad = cursor;
          this.update({ inFlight: false });
          return;
        case "skipped":
          this.cursorAtLastLoad = cursor;
          this.update({ inFlight: false, pause: "stalled" });
          return;
        case "failed":
          this.cursorAtLastLoad = cursor;
          this.update({ inFlight: false, pause: "failed" });
          return;
      }
    };
    void load().then(settle, () => settle("failed"));
  }
}
