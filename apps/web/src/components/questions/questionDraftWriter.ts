import type { ThreadWorkspace } from "@weave/contracts";
import { useSyncExternalStore } from "react";

export interface QuestionDraft {
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly notes: string;
}

/** Saves one question's draft; resolves with whatever the save returned, or null on failure. */
export type SaveQuestionDraft<R> = (id: string, draft: QuestionDraft) => Promise<R | null>;

interface Entry<R> {
  // Values waiting to be handed to a save.
  latest: QuestionDraft | null;
  // The newest values not yet saved: waiting, in flight, or refused. Every editor shows these.
  unsaved: QuestionDraft | null;
  // Counts edits, so only the save carrying the newest edit clears `unsaved`.
  edits: number;
  failed: boolean;
  // Writes queued or in flight; a refused save is only resent when none is.
  writes: number;
  saved: R | null;
  timer: ReturnType<typeof setTimeout> | null;
  chain: Promise<R | null>;
  waiters: Array<(saved: boolean) => void>;
}

/** What every editor of one question shows over its saved draft. */
export interface QuestionDraftState {
  /** The newest values not yet saved, or null when the saved draft is current. */
  readonly unsaved: QuestionDraft | null;
  /** The last save of these values was refused; the next flush tries again. */
  readonly failed: boolean;
}

const SAVED_STATE: QuestionDraftState = { unsaved: null, failed: false };

/**
 * Orders one thread's draft writes and holds each question's one unsaved state, which its card
 * and answer chip share. An edit merges into the newest unsaved values, whichever editor made it;
 * only the save carrying the newest edit clears them, and a refused save is sent again on flush.
 */
export function createQuestionDraftWriter<R>(
  timers: {
    readonly set: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
    readonly clear: (timer: ReturnType<typeof setTimeout>) => void;
  } = { set: (run, ms) => setTimeout(run, ms), clear: (timer) => clearTimeout(timer) },
  onChange: (id: string, state: QuestionDraftState) => void = () => {},
) {
  const entries = new Map<string, Entry<R>>();
  // Each question's state as last published, one object per change, so readers can compare it.
  const views = new Map<string, QuestionDraftState>();
  let lastResult: R | null = null;
  const entryOf = (id: string): Entry<R> => {
    let entry = entries.get(id);
    if (entry === undefined) {
      entry = {
        latest: null,
        unsaved: null,
        edits: 0,
        failed: false,
        writes: 0,
        saved: null,
        timer: null,
        chain: Promise.resolve(null),
        waiters: [],
      };
      entries.set(id, entry);
    }
    return entry;
  };
  const publish = (id: string) => {
    const entry = entries.get(id);
    const state =
      entry === undefined || (entry.unsaved === null && !entry.failed)
        ? SAVED_STATE
        : { unsaved: entry.unsaved, failed: entry.failed };
    views.set(id, state);
    onChange(id, state);
  };
  const stateOf = (id: string): QuestionDraftState => views.get(id) ?? SAVED_STATE;
  const flush = (id: string, save: SaveQuestionDraft<R>) => {
    const entry = entryOf(id);
    if (entry.timer !== null) {
      timers.clear(entry.timer);
      entry.timer = null;
    }
    // A refused save is sent again, so a flush never leaves it behind.
    if (entry.latest === null && entry.failed && entry.writes === 0) entry.latest = entry.unsaved;
    const draft = entry.latest;
    if (draft === null) return entry.chain;
    const edits = entry.edits;
    const waiters = entry.waiters;
    entry.latest = null;
    entry.waiters = [];
    entry.writes += 1;
    entry.chain = entry.chain.then(async () => {
      const result = await save(id, draft);
      entry.writes -= 1;
      entry.failed = result === null;
      if (result !== null) {
        lastResult = result;
        entry.saved = result;
        if (entry.edits === edits) entry.unsaved = null;
      }
      publish(id);
      for (const resolve of waiters) resolve(result !== null);
      return result;
    });
    return entry.chain;
  };
  return {
    /** The values waiting, in flight or refused for this question, newer than its saved draft. */
    pending(id: string): QuestionDraft | null {
      return entries.get(id)?.unsaved ?? null;
    },
    /** What every editor of this question shows over its saved draft. */
    state: stateOf,
    /**
     * Applies `change` over the newest unsaved values (or `saved` when none) and sends them now,
     * or after `delayMs`. Resolves once the write carrying this change settled, with whether it
     * saved.
     */
    edit(
      id: string,
      saved: QuestionDraft,
      change: Partial<QuestionDraft>,
      save: SaveQuestionDraft<R>,
      delayMs = 0,
    ): Promise<boolean> {
      const entry = entryOf(id);
      entry.edits += 1;
      entry.latest = { ...(entry.unsaved ?? saved), ...change };
      entry.unsaved = entry.latest;
      publish(id);
      const done = new Promise<boolean>((resolve) => entry.waiters.push(resolve));
      if (entry.timer !== null) timers.clear(entry.timer);
      entry.timer = null;
      if (delayMs > 0) entry.timer = timers.set(() => void flush(id, save), delayMs);
      else void flush(id, save);
      return done;
    },
    /**
     * Sends this question's waiting or refused edit and resolves after its writes with the
     * newest save result (null when nothing was written yet), or null when its last save failed.
     */
    async flush(
      id: string,
      save: SaveQuestionDraft<R>,
    ): Promise<{ readonly saved: R | null } | null> {
      await flush(id, save);
      const entry = entryOf(id);
      return entry.failed ? null : { saved: entry.saved };
    },
    /**
     * Sends every waiting draft and resolves after all writes with the newest save result, or
     * null when a question's last save failed, so a caller never submits what was not saved.
     */
    async flushAll(save: SaveQuestionDraft<R>): Promise<{ readonly saved: R | null } | null> {
      await Promise.all([...entries.keys()].map((id) => flush(id, save)));
      return [...entries.values()].some((entry) => entry.failed) ? null : { saved: lastResult };
    },
  };
}

const writers = new Map<string, ReturnType<typeof createQuestionDraftWriter<ThreadWorkspace>>>();
const listeners = new Map<string, Set<() => void>>();
const listenerKey = (threadKey: string, questionId: string) => `${threadKey}\u0000${questionId}`;

/** The writer every card and panel of one thread shares, so Send sees the cards' edits. */
export function questionDraftWriter(threadKey: string) {
  let writer = writers.get(threadKey);
  if (writer === undefined) {
    writer = createQuestionDraftWriter<ThreadWorkspace>(undefined, (id) => {
      for (const listener of listeners.get(listenerKey(threadKey, id)) ?? []) listener();
    });
    writers.set(threadKey, writer);
  }
  return writer;
}

/** One question's unsaved state, the same for every editor of it. */
export function useQuestionDraftState(threadKey: string, questionId: string): QuestionDraftState {
  const key = listenerKey(threadKey, questionId);
  return useSyncExternalStore(
    (listener) => {
      const set = listeners.get(key) ?? new Set();
      listeners.set(key, set.add(listener));
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(key);
      };
    },
    () => questionDraftWriter(threadKey).state(questionId),
  );
}
