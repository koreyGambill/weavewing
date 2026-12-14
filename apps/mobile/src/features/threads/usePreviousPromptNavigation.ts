import type { LegendListRef } from "@legendapp/list/react-native";
import type { MessageId } from "@weave/contracts";
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type RefObject } from "react";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import {
  humanPrompts,
  promptAboveVisibleTop,
  promptBefore,
  type HumanPrompt,
} from "./previousPrompt.logic";
import type { ThreadHistoryControls } from "./useThreadHistoryPrefetch";

/** Older pages one tap may load while looking for an earlier prompt. */
export const PROMPT_SEARCH_PAGES = 3;
/** "Busy" answers a search waits out before it counts them as pages. */
const BUSY_RETRIES = 2;

export type PreviousPromptMode = "idle" | "searching" | "failed" | "exhausted" | "start";

interface PromptWalk {
  readonly token: number;
  readonly threadKey: string;
  /** Looks for a prompt before this entry, which stays put as older pages arrive. */
  readonly beforeId: string | null;
  readonly pagesLeft: number;
  readonly busyRetries: number;
  readonly phase: "waiting" | "requesting" | "exhausted" | "failed";
  /** A list load stops once an earlier prompt is loaded; a tap also jumps to it. */
  readonly purpose: "jump" | "list";
}

interface PromptSearchState {
  readonly walk: PromptWalk | null;
  /** The thread whose first prompt the last tap reached. */
  readonly startFor: string | null;
  /** The prompt the last jump went to, so the next tap steps from it wherever it landed. */
  readonly lastJump: { readonly threadKey: string; readonly id: MessageId } | null;
}

interface PromptSearchContext {
  readonly threadKey: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly history: ThreadHistoryControls | undefined;
  readonly jump: (messageId: MessageId) => void;
  readonly announce: (message: string) => void;
}

const isActive = (walk: PromptWalk | null) =>
  walk !== null && (walk.phase === "waiting" || walk.phase === "requesting");

/** Holds one search for an earlier prompt outside React, read with `useSyncExternalStore`. */
class PromptSearch {
  private state: PromptSearchState = { walk: null, startFor: null, lastJump: null };
  private readonly listeners = new Set<() => void>();
  private nextToken = 0;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getState = () => this.state;

  start(threadKey: string, beforeId: string | null, purpose: PromptWalk["purpose"]) {
    this.nextToken += 1;
    this.set({
      startFor: null,
      walk: {
        token: this.nextToken,
        threadKey,
        beforeId,
        pagesLeft: PROMPT_SEARCH_PAGES,
        busyRetries: BUSY_RETRIES,
        phase: "waiting",
        purpose,
      },
    });
  }

  noteJump(threadKey: string, id: MessageId) {
    this.set({ walk: null, startFor: null, lastJump: { threadKey, id } });
  }

  reachedStart(context: Pick<PromptSearchContext, "threadKey" | "announce">) {
    this.set({ walk: null, startFor: context.threadKey });
    context.announce("No earlier prompts in this thread.");
  }

  /** The reader moved on their own: forget the last jump and any jump search or notice. */
  resetPosition() {
    const walk = this.state.walk?.purpose === "jump" ? null : this.state.walk;
    if (walk === this.state.walk && this.state.startFor === null && this.state.lastJump === null)
      return;
    this.set({ walk, startFor: null, lastJump: null });
  }

  cancelWalk(purpose?: PromptWalk["purpose"]) {
    const { walk } = this.state;
    if (walk !== null && (purpose === undefined || walk.purpose === purpose))
      this.set({ walk: null });
  }

  /** Advances the search after a feed, history or thread change. */
  step(context: PromptSearchContext) {
    const { walk } = this.state;
    if (walk === null) return;
    if (
      walk.threadKey !== context.threadKey ||
      (walk.beforeId !== null && !context.feed.some((entry) => entry.id === walk.beforeId))
    ) {
      // Another thread, or a reconnect replaced the window the search started from.
      this.set({ walk: null });
      return;
    }
    if (walk.phase !== "waiting") return;
    const found = promptBefore(context.feed, walk.beforeId);
    if (found) {
      this.set({ walk: null });
      if (walk.purpose === "jump") context.jump(found.id);
      return;
    }
    const history = context.history;
    if (history?.loading) return;
    if (!history?.hasMoreHistory) {
      if (walk.purpose === "jump") this.reachedStart(context);
      else this.set({ walk: null });
      return;
    }
    if (walk.pagesLeft <= 0) {
      this.set({ walk: { ...walk, phase: "exhausted" } });
      context.announce(
        walk.purpose === "jump"
          ? "No prompt in the pages just loaded. Tap again to keep looking."
          : "No prompts in the pages just loaded.",
      );
      return;
    }
    this.set({ walk: { ...walk, phase: "requesting", pagesLeft: walk.pagesLeft - 1 } });
    void history.onLoadEarlier().then((outcome) => {
      const current = this.state.walk;
      if (current?.token !== walk.token) return;
      switch (outcome) {
        case "loaded":
          this.set({ walk: { ...current, phase: "waiting" } });
          return;
        case "busy":
          // Another load held history; this attempt is not a page.
          this.set({
            walk:
              current.busyRetries > 0
                ? {
                    ...current,
                    phase: "waiting",
                    pagesLeft: current.pagesLeft + 1,
                    busyRetries: current.busyRetries - 1,
                  }
                : { ...current, phase: "waiting" },
          });
          return;
        case "skipped":
          // The runtime had nothing to load from here; asking again would repeat it.
          this.set({ walk: { ...current, phase: "exhausted" } });
          return;
        case "failed":
          this.set({ walk: { ...current, phase: "failed" } });
          context.announce("Couldn't load earlier prompts. Tap to retry.");
          return;
      }
    });
  }

  private set(patch: Partial<PromptSearchState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/** The top of the list the reader can see, in LegendList's item coordinates. */
function visibleTop(
  list: LegendListRef,
  state: ReturnType<LegendListRef["getState"]>,
  coveredTop: number,
): number | undefined {
  const anchor = list.anchorVisibleContent({ hold: false });
  if (!anchor) return undefined;
  const top = state.positionByKey(anchor.key);
  return top === undefined ? undefined : top + anchor.offset + coveredTop;
}

/**
 * Steps back through the person's prompts: from the prompt the last jump went to, or,
 * after the reader scrolls, from the top of what they can see. With no earlier prompt
 * loaded it loads at most `PROMPT_SEARCH_PAGES` older pages, then reports what it found.
 */
export function usePreviousPromptNavigation(input: {
  readonly threadKey: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly history: ThreadHistoryControls | undefined;
  /** The message a jump in this thread is still landing on. */
  readonly pendingJumpId: MessageId | null;
  /** Height at the top of the list that a bar covers. */
  readonly coveredTop: number;
  /** Read the latest overlay height without rendering on every layout change. */
  readonly coveredBottom: () => number;
  readonly requestJump: (messageId: MessageId) => void;
  readonly announce: (message: string) => void;
}) {
  const { threadKey, feed, listRef, history, pendingJumpId, coveredTop, announce } = input;
  const [search] = useState(() => new PromptSearch());
  const searchState = useSyncExternalStore(search.subscribe, search.getState, search.getState);
  const [listOpenFor, setListOpenFor] = useState<string | null>(null);
  const [nextFor, setNextFor] = useState<string | null>(null);
  const prompts = humanPrompts(feed);
  const hasMoreHistory = history?.hasMoreHistory === true;
  const loading = history?.loading === true;
  const cursor = history?.historyCursor ?? null;
  const walk = searchState.walk?.threadKey === threadKey ? searchState.walk : null;
  const inFeed = (id: string) => feed.some((entry) => entry.id === id);
  // A jump to a message that has not loaded yet still owns history loading.
  const pendingJumpLoading = pendingJumpId !== null && !inFeed(pendingJumpId);

  const jump = (messageId: MessageId) => {
    search.noteJump(threadKey, messageId);
    input.requestJump(messageId);
  };

  const stepSearch = useEffectEvent(() =>
    search.step({ threadKey, feed, history, jump, announce }),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- advances a prompt search after each history page or loading change it waits on
  useEffect(() => {
    stepSearch();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the effect event reads these values; listing them steps the search after each change
  }, [searchState, feed, threadKey, hasMoreHistory, loading, cursor]);

  const jumpWalk = walk?.purpose === "jump" ? walk : null;
  const mode: PreviousPromptMode =
    pendingJumpLoading || isActive(jumpWalk)
      ? "searching"
      : jumpWalk?.phase === "failed"
        ? "failed"
        : jumpWalk?.phase === "exhausted"
          ? "exhausted"
          : searchState.startFor === threadKey
            ? "start"
            : "idle";

  const goToPrevious = () => {
    if (mode === "searching") return;
    if (jumpWalk !== null) {
      // A retry or "keep looking" continues from where the last search stopped.
      search.start(threadKey, jumpWalk.beforeId, "jump");
      return;
    }
    const lastJump =
      searchState.lastJump?.threadKey === threadKey && inFeed(searchState.lastJump.id)
        ? searchState.lastJump.id
        : null;
    const from = pendingJumpId ?? lastJump;
    let target: HumanPrompt | null;
    let searchFrom: string | null;
    if (from !== null) {
      target = promptBefore(feed, from);
      searchFrom = from;
    } else {
      const list = listRef.current;
      const state = list?.getState();
      const top = list && state ? visibleTop(list, state, coveredTop) : undefined;
      target =
        state && top !== undefined
          ? promptAboveVisibleTop(prompts, state.positionByKey, top)
          : null;
      searchFrom = prompts[0]?.id ?? feed[0]?.id ?? null;
    }
    if (target) {
      jump(target.id);
      return;
    }
    if (!hasMoreHistory) {
      search.reachedStart({ threadKey, announce });
      return;
    }
    search.start(threadKey, searchFrom, "jump");
  };

  const viewportBottom = (list: LegendListRef, state: ReturnType<LegendListRef["getState"]>) => {
    const top = visibleTop(list, state, 0);
    if (top === undefined) return undefined;
    return top + state.scrollLength - input.coveredBottom();
  };

  // Scrolling only needs to check the last prompt. Find the nearest one on tap.
  const updateViewport = (atEnd: boolean) => {
    const list = listRef.current;
    const last = prompts.at(-1);
    if (atEnd || !list || !last) {
      setNextFor(null);
      return;
    }
    const state = list.getState();
    const bottom = viewportBottom(list, state);
    if (bottom === undefined) return;
    const position = state.positionByKey(last.id);
    setNextFor(position !== undefined && position >= bottom ? threadKey : null);
  };

  const goToNext = () => {
    const list = listRef.current;
    if (!list || pendingJumpId !== null) return;
    const state = list.getState();
    const bottom = viewportBottom(list, state);
    if (bottom === undefined) return;
    const target = prompts.find((prompt) => {
      const position = state.positionByKey(prompt.id);
      return position !== undefined && position >= bottom;
    });
    if (target) jump(target.id);
  };

  const listWalk = walk?.purpose === "list" ? walk : null;
  return {
    /** Shown while the person has a prompt to go back to or more history to search. */
    available: prompts.length > 0 || hasMoreHistory,
    mode,
    /** True while this search owns history loading, so prefetch waits. */
    searching: isActive(walk),
    goToPrevious,
    updateViewport,
    hasNext: nextFor === threadKey,
    goToNext,
    /** The person's loaded prompts, newest first. */
    prompts: [...prompts].reverse() as ReadonlyArray<HumanPrompt>,
    listOpen: listOpenFor === threadKey,
    openList: () => setListOpenFor(threadKey),
    closeList: () => {
      setListOpenFor(null);
      search.cancelWalk("list");
    },
    jumpTo: (messageId: MessageId) => {
      setListOpenFor(null);
      jump(messageId);
    },
    /** Loads older pages until one more prompt appears in the list, or history ends. */
    loadEarlierPrompts: hasMoreHistory
      ? () => {
          if (isActive(walk) || pendingJumpLoading) return;
          search.start(threadKey, prompts[0]?.id ?? feed[0]?.id ?? null, "list");
        }
      : null,
    listStatus:
      listWalk === null
        ? ("idle" as const)
        : listWalk.phase === "failed"
          ? ("failed" as const)
          : listWalk.phase === "exhausted"
            ? ("exhausted" as const)
            : ("loading" as const),
    /** The reader scrolled or went to the end, so the next tap starts from what they see. */
    resetPosition: () => search.resetPosition(),
  };
}
