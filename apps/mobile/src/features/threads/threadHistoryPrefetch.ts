/** How one request for an earlier history page ended. */
export type ThreadHistoryLoadOutcome = "loaded" | "failed" | "skipped";

/** What the feed shows above its oldest loaded row. */
export type ThreadHistoryPrefetchStatus = "idle" | "loading" | "failed" | "paused";

export interface ThreadHistoryPrefetchSnapshot {
  readonly hasMoreHistory: boolean;
  /** The shared history state's own loading flag, which a jump's load also sets. */
  readonly loading: boolean;
  readonly failed: boolean;
  /** True while something else owns history loading, such as a jump to a message. */
  readonly suspended: boolean;
  /** Scroll distance from the top of the content, header included. */
  readonly distanceFromStart: number;
  readonly viewportLength: number;
  readonly rowCount: number;
}

/** Load once fewer than this many screens of content remain above the viewport. */
const THREAD_HISTORY_PREFETCH_SCREENS = 1.5;
/** Pages loaded to fill a short feed before the reader scrolls; the button takes over after. */
export const THREAD_HISTORY_LOADS_WITHOUT_SCROLL = 3;
/** Consecutive pages that add no rows before automatic loading stops. */
const THREAD_HISTORY_UNPRODUCTIVE_LOADS = 2;

/**
 * Decides when the feed loads its next earlier page as the reader nears the top.
 * One request at a time; a failure waits for `loadNow`, and short or stuck feeds pause.
 */
export class ThreadHistoryPrefetchController {
  private threadKey: string | null = null;
  private requestToken = 0;
  private inFlightToken: number | null = null;
  private loadsWithoutScroll = 0;
  private unproductiveLoads = 0;
  private rowsAtLastRequest: number | null = null;
  private pause: "budget" | "unproductive" | "failed" | null = null;

  constructor(private readonly onChange: () => void) {}

  /** Starts a load when the snapshot calls for one; returns whether it did. */
  evaluate(
    threadKey: string,
    snapshot: ThreadHistoryPrefetchSnapshot,
    load: () => Promise<ThreadHistoryLoadOutcome>,
  ): boolean {
    this.selectThread(threadKey);
    if (
      this.inFlightToken !== null ||
      snapshot.loading ||
      snapshot.failed ||
      snapshot.suspended ||
      !snapshot.hasMoreHistory ||
      this.pause !== null ||
      snapshot.viewportLength <= 0 ||
      snapshot.distanceFromStart > snapshot.viewportLength * THREAD_HISTORY_PREFETCH_SCREENS
    ) {
      return false;
    }
    if (this.rowsAtLastRequest !== null) {
      this.unproductiveLoads =
        snapshot.rowCount > this.rowsAtLastRequest ? 0 : this.unproductiveLoads + 1;
    }
    if (this.unproductiveLoads >= THREAD_HISTORY_UNPRODUCTIVE_LOADS) {
      return this.pauseFor("unproductive");
    }
    if (this.loadsWithoutScroll >= THREAD_HISTORY_LOADS_WITHOUT_SCROLL) {
      return this.pauseFor("budget");
    }
    this.loadsWithoutScroll += 1;
    this.start(snapshot.rowCount, load);
    return true;
  }

  /** A reader's drag re-arms the pages a feed may load without scrolling. */
  noteUserScroll(threadKey: string): void {
    this.selectThread(threadKey);
    this.loadsWithoutScroll = 0;
    if (this.pause === "budget") {
      this.pause = null;
      this.onChange();
    }
  }

  /** Loads on the reader's request, as a retry or past a pause; returns whether it started. */
  loadNow(
    threadKey: string,
    snapshot: Pick<ThreadHistoryPrefetchSnapshot, "loading" | "rowCount">,
    load: () => Promise<ThreadHistoryLoadOutcome>,
  ): boolean {
    this.selectThread(threadKey);
    if (this.inFlightToken !== null || snapshot.loading) return false;
    this.pause = null;
    this.unproductiveLoads = 0;
    this.loadsWithoutScroll = 0;
    this.start(snapshot.rowCount, load);
    return true;
  }

  status(
    threadKey: string,
    snapshot: Pick<ThreadHistoryPrefetchSnapshot, "loading" | "failed">,
  ): ThreadHistoryPrefetchStatus {
    const current = threadKey === this.threadKey;
    if (snapshot.failed || (current && this.pause === "failed")) return "failed";
    if (snapshot.loading || (current && this.inFlightToken !== null)) return "loading";
    if (current && this.pause !== null) return "paused";
    return "idle";
  }

  private selectThread(threadKey: string) {
    if (threadKey === this.threadKey) return;
    this.threadKey = threadKey;
    this.inFlightToken = null;
    this.loadsWithoutScroll = 0;
    this.unproductiveLoads = 0;
    this.rowsAtLastRequest = null;
    this.pause = null;
  }

  private pauseFor(reason: "budget" | "unproductive") {
    if (this.pause !== reason) {
      this.pause = reason;
      this.onChange();
    }
    return false;
  }

  private start(rowCount: number, load: () => Promise<ThreadHistoryLoadOutcome>) {
    const token = ++this.requestToken;
    this.inFlightToken = token;
    this.rowsAtLastRequest = rowCount;
    this.onChange();
    const settle = (outcome: ThreadHistoryLoadOutcome) => {
      // A thread switch or a newer request owns the controller now.
      if (this.inFlightToken !== token) return;
      this.inFlightToken = null;
      // A transport failure may leave no error in history state; only a retry resumes.
      if (outcome === "failed") this.pause = "failed";
      this.onChange();
    };
    void load().then(settle, () => settle("failed"));
  }
}
