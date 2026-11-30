import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  ThreadId,
  ThreadNotesError,
  type ThreadNote,
  type ThreadNotesSaveInput,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  discardNoteDraft,
  editNoteDraft,
  noteDraftConflicts,
  readNoteDraft,
  saveNoteDraft,
  startNoteDraft,
} from "./threadNoteDraft";

const note = (overrides: Partial<ThreadNote> = {}): ThreadNote => ({
  threadId: ThreadId.make("thread-a"),
  path: "/notes/thread-a.md",
  text: "first line\nsecond line",
  revision: "rev-1",
  includeThreadId: false,
  resumeCommand: null,
  resumeExplanation: "",
  ...overrides,
});

describe("thread note drafts", () => {
  it("saves against the starting revision and metadata, for new and existing notes", async () => {
    const persist = vi.fn(async (input: ThreadNotesSaveInput) =>
      note({ text: input.text, revision: "rev-2" }),
    );
    startNoteDraft("env-1:existing", note());
    editNoteDraft("env-1:existing", "edited");
    startNoteDraft("env-1:new", note({ text: "", revision: null, includeThreadId: true }));
    editNoteDraft("env-1:new", "fresh");

    await saveNoteDraft("env-1:existing", persist);
    await saveNoteDraft("env-1:new", persist);

    expect(persist.mock.calls.map(([input]) => input)).toEqual([
      { threadId: "thread-a", expectedRevision: "rev-1", text: "edited", includeThreadId: false },
      { threadId: "thread-a", expectedRevision: null, text: "fresh", includeThreadId: true },
    ]);
    expect(readNoteDraft("env-1:existing")).toBeNull();
  });

  it("keeps the draft and blocks further saves after a revision conflict", async () => {
    const persist = vi.fn(async (): Promise<ThreadNote> => {
      throw new ThreadNotesError({ code: "conflict", message: "This note changed." });
    });
    startNoteDraft("env-1:conflict", note());
    editNoteDraft("env-1:conflict", "mine");

    await saveNoteDraft("env-1:conflict", persist);
    await saveNoteDraft("env-1:conflict", persist);

    const draft = readNoteDraft("env-1:conflict");
    expect(draft?.text).toBe("mine");
    expect(draft?.error?.kind).toBe("conflict");
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("treats a newer server revision as a conflict before saving", () => {
    startNoteDraft("env-1:stale", note());
    const draft = readNoteDraft("env-1:stale")!;
    expect(noteDraftConflicts(draft, note())).toBe(false);
    expect(noteDraftConflicts(draft, note({ revision: "rev-9" }))).toBe(true);
  });

  it("keeps the draft for retry when the environment denies the save", async () => {
    startNoteDraft("env-1:denied", note());
    editNoteDraft("env-1:denied", "mine");

    await saveNoteDraft("env-1:denied", async () => {
      throw new EnvironmentAuthorizationError({
        message: "Read-only access.",
        requiredScope: AuthOrchestrationOperateScope,
      });
    });

    const draft = readNoteDraft("env-1:denied");
    expect([draft?.text, draft?.saving, draft?.error?.kind]).toEqual(["mine", false, "denied"]);
  });

  it.each(["success", "failure"] as const)(
    "ignores a late save %s after its draft was replaced",
    async (outcome) => {
      const pending = Promise.withResolvers<ThreadNote>();
      const key = `env-1:race-${outcome}`;
      startNoteDraft(key, note());
      editNoteDraft(key, "old draft");
      const saving = saveNoteDraft(key, () => pending.promise);
      discardNoteDraft(key);
      startNoteDraft(key, note());
      editNoteDraft(key, "new draft");

      if (outcome === "success") pending.resolve(note({ revision: "rev-2", text: "old draft" }));
      else pending.reject(new Error("offline"));
      expect(await saving).toBeNull();

      expect(readNoteDraft(key)).toMatchObject({ text: "new draft", error: null });
    },
  );

  it("keeps drafts for the same thread in different environments apart", () => {
    startNoteDraft("env-1:shared", note());
    startNoteDraft("env-2:shared", note());
    editNoteDraft("env-2:shared", "other environment");
    startNoteDraft("env-2:shared", note({ text: "reloaded" }));

    expect(readNoteDraft("env-1:shared")?.text).toBe("first line\nsecond line");
    expect(readNoteDraft("env-2:shared")?.text).toBe("other environment");
  });
});
