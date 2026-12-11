import { describe, expect, it } from "vite-plus/test";

import { createQuestionDraftWriter, type QuestionDraft } from "./questionDraftWriter";

// Timers the test fires by hand, so ordering never depends on the clock.
function manualTimers() {
  const pending = new Map<number, () => void>();
  let next = 0;
  return {
    set: (run: () => void) => {
      next += 1;
      pending.set(next, run);
      return next as unknown as ReturnType<typeof setTimeout>;
    },
    clear: (timer: ReturnType<typeof setTimeout>) =>
      void pending.delete(timer as unknown as number),
    fireAll: () => {
      const runs = [...pending.values()];
      pending.clear();
      for (const run of runs) run();
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

// Records each save. A gated question's save waits until the test releases it.
function recordingSave(gated: ReadonlySet<string> = new Set()) {
  const sent: Array<[string, QuestionDraft]> = [];
  const started = new Map<string, ReturnType<typeof deferred>>();
  const gates = new Map<string, ReturnType<typeof deferred>>();
  const startedOf = (id: string) => started.get(id) ?? started.set(id, deferred()).get(id)!;
  const gateOf = (id: string) => gates.get(id) ?? gates.set(id, deferred()).get(id)!;
  const save = async (id: string, draft: QuestionDraft) => {
    sent.push([id, draft]);
    startedOf(id).resolve();
    if (gated.has(id)) await gateOf(id).promise;
    return sent.length;
  };
  return { sent, save, started: startedOf, release: (id: string) => gateOf(id).resolve() };
}

const saved: QuestionDraft = { chosenOptionIds: ["a"], notes: "" };

describe("question draft writer", () => {
  it("keeps a note whose save is in flight when a choice follows", async () => {
    const writer = createQuestionDraftWriter<number>(manualTimers());
    const { sent, save, started, release } = recordingSave(new Set(["Q1"]));

    void writer.edit("Q1", saved, { notes: "soon" }, save, 600);
    void writer.flush("Q1", save);
    await started("Q1").promise;
    void writer.edit("Q1", saved, { chosenOptionIds: ["b"] }, save);
    release("Q1");
    await writer.flushAll(save);

    expect(sent.at(-1)).toEqual(["Q1", { chosenOptionIds: ["b"], notes: "soon" }]);
  });

  it("sends a choice made while a note waits with both, and never the stale choice", async () => {
    const timers = manualTimers();
    const writer = createQuestionDraftWriter<number>(timers);
    const { sent, save } = recordingSave();

    void writer.edit("Q1", saved, { notes: "soon" }, save, 600);
    void writer.edit("Q1", saved, { chosenOptionIds: ["b"] }, save);
    timers.fireAll();
    await writer.flushAll(save);

    expect(sent).toEqual([["Q1", { chosenOptionIds: ["b"], notes: "soon" }]]);
  });

  it("sends a waiting note and waits for writes in flight before Send submits", async () => {
    const writer = createQuestionDraftWriter<number>(manualTimers());
    const { sent, save, started, release } = recordingSave(new Set(["Q1"]));

    void writer.edit("Q1", saved, { chosenOptionIds: ["b"] }, save);
    void writer.edit("Q2", saved, { notes: "typed just now" }, save, 600);
    let flushed = false;
    const done = writer.flushAll(save).then((result) => {
      flushed = true;
      return result;
    });
    await started("Q2").promise;
    expect(sent[1]).toEqual(["Q2", { chosenOptionIds: ["a"], notes: "typed just now" }]);
    expect(flushed).toBe(false);
    release("Q1");
    expect(await done).toEqual({ saved: 2 });
  });

  it("reports a failed save instead of an older result", async () => {
    const writer = createQuestionDraftWriter<number>(manualTimers());
    const results: Array<number | null> = [1, null];
    const save = async () => results.shift() ?? null;

    await writer.edit("Q1", saved, { chosenOptionIds: ["b"] }, save);
    void writer.edit("Q1", saved, { notes: "lost" }, save, 600);

    expect(await writer.flushAll(save)).toBeNull();
  });

  it("resolves one question's flush with the save carrying its newest edit", async () => {
    const writer = createQuestionDraftWriter<number>(manualTimers());
    const { save, started, release } = recordingSave(new Set(["Q1"]));

    // Nothing written yet: no save result, and nothing failed.
    expect(await writer.flush("Q1", save)).toEqual({ saved: null });
    void writer.edit("Q1", saved, { notes: "first" }, save);
    await started("Q1").promise;
    // A note typed while that save is in flight waits on its delay; flushing sends it too.
    void writer.edit("Q1", saved, { notes: "second" }, save, 600);
    const flushed = writer.flush("Q1", save);
    release("Q1");
    expect(await flushed).toEqual({ saved: 2 });
  });

  it("resolves a flush with null when the question's last save failed", async () => {
    const writer = createQuestionDraftWriter<number>(manualTimers());
    const results: Array<number | null> = [1, null, 3];
    const save = async () => results.shift() ?? null;

    await writer.edit("Q1", saved, { notes: "kept" }, save);
    void writer.edit("Q1", saved, { notes: "lost" }, save, 600);
    expect(await writer.flush("Q1", save)).toBeNull();
    // Retrying with a new edit recovers.
    void writer.edit("Q1", saved, { notes: "again" }, save);
    expect(await writer.flush("Q1", save)).toEqual({ saved: 3 });
  });

  it("starts a question's next write only after the previous one settled", async () => {
    const writer = createQuestionDraftWriter<number>(manualTimers());
    const { sent, save, started, release } = recordingSave(new Set(["Q1"]));

    void writer.edit("Q1", saved, { chosenOptionIds: ["b"] }, save);
    void writer.edit("Q1", saved, { chosenOptionIds: ["c"] }, save);
    await started("Q1").promise;
    expect(sent).toHaveLength(1);
    release("Q1");
    await writer.flushAll(save);
    expect(sent.map(([, draft]) => draft.chosenOptionIds)).toEqual([["b"], ["c"]]);
  });

  describe("one unsaved state that every editor of a question shares", () => {
    it("keeps a card edit and a popover edit made before the first save returns", async () => {
      const writer = createQuestionDraftWriter<number>(manualTimers());
      const { sent, save, started, release } = recordingSave(new Set(["Q1"]));

      // The card picks while its save is held; the popover, still showing the saved answer,
      // then types a note. Both editors pass the same stale saved draft.
      void writer.edit("Q1", saved, { chosenOptionIds: ["a", "b"] }, save);
      await started("Q1").promise;
      void writer.edit("Q1", saved, { notes: "from the popover" }, save);
      expect(writer.state("Q1").unsaved).toEqual({
        chosenOptionIds: ["a", "b"],
        notes: "from the popover",
      });
      release("Q1");
      await writer.flushAll(save);

      expect(sent.at(-1)).toEqual([
        "Q1",
        { chosenOptionIds: ["a", "b"], notes: "from the popover" },
      ]);
      expect(writer.state("Q1")).toEqual({ unsaved: null, failed: false });
    });

    it("shows a refused save to every editor and converges when another editor edits", async () => {
      const changes: Array<[string, unknown]> = [];
      const writer = createQuestionDraftWriter<number>(manualTimers(), (id, state) =>
        changes.push([id, state]),
      );
      let refuse = true;
      const sent: QuestionDraft[] = [];
      const save = async (_id: string, draft: QuestionDraft) => {
        sent.push(draft);
        return refuse ? null : sent.length;
      };

      expect(await writer.edit("Q1", saved, { chosenOptionIds: ["b"] }, save)).toBe(false);
      expect(writer.state("Q1")).toEqual({
        unsaved: { chosenOptionIds: ["b"], notes: "" },
        failed: true,
      });
      expect(changes.at(-1)).toEqual(["Q1", writer.state("Q1")]);

      refuse = false;
      expect(await writer.edit("Q1", saved, { notes: "other editor" }, save)).toBe(true);
      expect(sent.at(-1)).toEqual({ chosenOptionIds: ["b"], notes: "other editor" });
      expect(writer.state("Q1")).toEqual({ unsaved: null, failed: false });
    });

    it("retries a refused save on flush", async () => {
      const writer = createQuestionDraftWriter<number>(manualTimers());
      let refuse = true;
      const sent: QuestionDraft[] = [];
      const save = async (_id: string, draft: QuestionDraft) => {
        sent.push(draft);
        return refuse ? null : sent.length;
      };
      await writer.edit("Q1", saved, { notes: "kept" }, save);
      expect(await writer.flush("Q1", save)).toBeNull();

      refuse = false;
      expect(await writer.flush("Q1", save)).toEqual({ saved: 3 });
      expect(sent.at(-1)).toEqual({ chosenOptionIds: ["a"], notes: "kept" });
      expect(writer.state("Q1").failed).toBe(false);
    });

    it("lets only the response to the newest edit clear the unsaved note", async () => {
      const timers = manualTimers();
      const writer = createQuestionDraftWriter<number>(timers);
      const { save, started, release } = recordingSave(new Set(["Q1"]));

      void writer.edit("Q1", saved, { notes: "a" }, save, 600);
      void writer.edit("Q1", saved, { notes: "ab" }, save, 600);
      timers.fireAll();
      await started("Q1").promise;
      // "ab" is in flight when the user deletes back to "a", the value an earlier write held.
      void writer.edit("Q1", saved, { notes: "a" }, save, 600);
      release("Q1");
      await Promise.resolve();
      await writer.flush("Q1", save);

      // The "ab" response came back between; the field never read "ab" again.
      expect(writer.state("Q1").unsaved).toBeNull();
      expect(writer.pending("Q1")).toBeNull();
    });
  });
});
