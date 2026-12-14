import type { LegendListRef } from "@legendapp/list/react-native";
import type { MessageId } from "@weave/contracts";
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type RefObject } from "react";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import {
  humanPrompts,
  promptAboveReadingLine,
  promptBefore,
  PROMPT_READING_LINE,
  type HumanPrompt,
} from "./previousPrompt.logic";
import type { ThreadHistoryControls } from "./useThreadHistoryPrefetch";

/** Older pages one tap may load while looking for an earlier prompt. */
export const PROMPT_SEARCH_PAGES = 3;

export type PreviousPromptMode = "idle" | "searching" | "failed" | "exhausted" | "start";

interface PromptWalk {
  readonly token: number;
  readonly threadKey: string;
  /** Looks for a prompt before this entry, which stays put as older pages arrive. */
  readonly beforeId: string | null;
  readonly pagesLeft: number;
  readonly phase: "waiting" | "requesting" | "exhausted" | "failed";
  /** A list load stops once an earlier prompt is loaded; a tap also jumps to it. */
  readonly purpose: "jump" | "list";
}

interface PromptSearchState {
  readonly walk: PromptWalk | null;
  /** The thread whose first prompt the last tap reached. */
  readonly startFor: string | null;
}

interface PromptSearchContext {
  readonly threadKey: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly history: ThreadHistoryControls | undefined;
  readonly requestJump: (messageId: MessageId) => void;
  readonly announce: (message: string) => void;
}

/** Holds one search for an earlier prompt outside React, read with `useSyncExternalStore`. */
class PromptSearch {
  private state: PromptSearchState = { walk: null, startFor: null };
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
        phase: "waiting",
        purpose,
      },
    });
  }

  reachedStart(context: Pick<PromptSearchContext, "threadKey" | "announce">) {
    this.set({ walk: null, startFor: context.threadKey });
    context.announce("No earlier prompts in this thread.");
  }

  clearStart() {
    if (this.state.startFor !== null) this.set({ startFor: null });
  }

  /** Advances the search after a feed, history or thread change. */
  step(context: PromptSearchContext) {
    const { walk } = this.state;
    if (walk === null) return;
    if (walk.threadKey !== context.threadKey) {
      this.set({ walk: null });
      return;
    }
    if (walk.phase !== "waiting") return;
    const found = promptBefore(context.feed, walk.beforeId);
    if (found) {
      this.set({ walk: null });
      if (walk.purpose === "jump") context.requestJump(found.id);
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
      if (walk.purpose === "jump")
        context.announce("No prompt in the pages just loaded. Tap again to keep looking.");
      return;
    }
    this.set({ walk: { ...walk, phase: "requesting", pagesLeft: walk.pagesLeft - 1 } });
    void history.onLoadEarlier().then((outcome) => {
      const current = this.state.walk;
      if (current?.token !== walk.token) return;
      if (outcome === "failed" && walk.purpose === "jump")
        context.announce("Couldn't load earlier prompts. Tap to retry.");
      this.set({ walk: { ...current, phase: outcome === "failed" ? "failed" : "waiting" } });
    });
  }

  private set(patch: Partial<PromptSearchState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function readingLine(list: LegendListRef): number | undefined {
  const anchor = list.anchorVisibleContent({ hold: false });
  if (!anchor) return undefined;
  const state = list.getState();
  const top = state.positionByKey(anchor.key);
  return top === undefined
    ? undefined
    : top + anchor.offset + state.scrollLength * PROMPT_READING_LINE;
}

/**
 * Steps back through the person's prompts from the reading line, or from a jump still
 * landing so quick taps keep walking. With no earlier prompt loaded it loads at most
 * `PROMPT_SEARCH_PAGES` older pages, then reports what it found.
 */
export function usePreviousPromptNavigation(input: {
  readonly threadKey: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly history: ThreadHistoryControls | undefined;
  /** The message a jump in this thread is still landing on. */
  readonly pendingJumpId: MessageId | null;
  readonly requestJump: (messageId: MessageId) => void;
  readonly announce: (message: string) => void;
}) {
  const { threadKey, feed, listRef, history, pendingJumpId, requestJump, announce } = input;
  const [search] = useState(() => new PromptSearch());
  const searchState = useSyncExternalStore(search.subscribe, search.getState, search.getState);
  const [listOpen, setListOpen] = useState(false);
  const prompts = humanPrompts(feed);
  const hasMoreHistory = history?.hasMoreHistory === true;
  const loading = history?.loading === true;
  const cursor = history?.historyCursor ?? null;
  const walk = searchState.walk?.threadKey === threadKey ? searchState.walk : null;

  const stepSearch = useEffectEvent(() =>
    search.step({ threadKey, feed, history, requestJump, announce }),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- advances a prompt search after each history page or loading change it waits on
  useEffect(() => {
    stepSearch();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the effect event reads these values; listing them steps the search after each change
  }, [searchState, feed, threadKey, hasMoreHistory, loading, cursor]);

  const mode: PreviousPromptMode =
    walk === null || walk.purpose === "list"
      ? searchState.startFor === threadKey
        ? "start"
        : "idle"
      : walk.phase === "failed"
        ? "failed"
        : walk.phase === "exhausted"
          ? "exhausted"
          : "searching";

  const goToPrevious = () => {
    if (mode === "searching") return;
    if (walk !== null && walk.purpose === "jump") {
      // A retry or "keep looking" continues from where the last search stopped.
      search.start(threadKey, walk.beforeId, "jump");
      return;
    }
    const list = listRef.current;
    const line = list ? readingLine(list) : undefined;
    const target =
      pendingJumpId !== null
        ? promptBefore(feed, pendingJumpId)
        : list && line !== undefined
          ? promptAboveReadingLine(prompts, (id) => list.getState().positionByKey(id), line)
          : null;
    if (target) {
      search.clearStart();
      requestJump(target.id);
      return;
    }
    if (!hasMoreHistory) {
      search.reachedStart({ threadKey, announce });
      return;
    }
    search.start(threadKey, pendingJumpId ?? prompts[0]?.id ?? feed[0]?.id ?? null, "jump");
  };

  const listWalk = walk?.purpose === "list" ? walk : null;
  return {
    /** Shown while the person has a prompt to go back to or more history to search. */
    available: prompts.length > 0 || hasMoreHistory,
    mode,
    goToPrevious,
    /** The person's loaded prompts, newest first. */
    prompts: [...prompts].reverse() as ReadonlyArray<HumanPrompt>,
    listOpen,
    openList: () => setListOpen(true),
    closeList: () => setListOpen(false),
    jumpTo: (messageId: MessageId) => {
      setListOpen(false);
      search.clearStart();
      requestJump(messageId);
    },
    /** Loads older pages until one more prompt appears in the list, or history ends. */
    loadEarlierPrompts: hasMoreHistory
      ? () => {
          if (walk === null || walk.phase === "failed" || walk.phase === "exhausted")
            search.start(threadKey, prompts[0]?.id ?? feed[0]?.id ?? null, "list");
        }
      : null,
    listStatus:
      listWalk === null || listWalk.phase === "exhausted"
        ? ("idle" as const)
        : listWalk.phase === "failed"
          ? ("failed" as const)
          : ("loading" as const),
    /** A scroll leaves the start notice behind. */
    noteUserScroll: () => search.clearStart(),
  };
}
