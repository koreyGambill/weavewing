import { ThreadWorkspaceError, type ListItem } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  discardChecklistDraft,
  editChecklistDraft,
  readChecklistDraft,
  saveChecklistDraft,
  startChecklistDraft,
} from "./checklistDraft";

const KEY = "sample-environment:sample-thread";

const item = (id: string, overrides: Partial<ListItem> = {}): ListItem => ({
  id,
  text: `Item ${id}`,
  state: "open",
  owner: "agent",
  createdAt: "2026-01-01T00:00:00.000Z",
  doneAt: null,
  details: "",
  parentId: null,
  links: [],
  ...overrides,
});

afterEach(() => discardChecklistDraft(KEY));

describe("saveChecklistDraft", () => {
  it("saves an edit against the latest revision when only another item changed", async () => {
    const target = item("target");
    startChecklistDraft(KEY, { kind: "edit", item: target });
    editChecklistDraft(KEY, { text: "Renamed" });
    const persist = vi.fn().mockResolvedValue("saved");

    const result = await saveChecklistDraft(
      KEY,
      { revision: 7, items: [target, item("other", { state: "done" })] },
      persist,
    );

    expect(result).toBe("saved");
    expect(persist).toHaveBeenCalledWith({
      expectedRevision: 7,
      changes: [{ id: "target", text: "Renamed" }],
    });
    expect(readChecklistDraft(KEY)).toBeNull();
  });

  it("keeps the draft without writing when its item changed elsewhere", async () => {
    const target = item("target");
    startChecklistDraft(KEY, { kind: "edit", item: target });
    editChecklistDraft(KEY, { details: "My details" });
    const persist = vi.fn();

    await saveChecklistDraft(
      KEY,
      { revision: 3, items: [{ ...target, text: "Changed by agent" }] },
      persist,
    );

    expect(persist).not.toHaveBeenCalled();
    expect(readChecklistDraft(KEY)).toMatchObject({
      details: "My details",
      error: { kind: "conflict" },
    });
  });

  it("keeps the draft and the server's reason when a save is refused", async () => {
    startChecklistDraft(KEY, { kind: "add", parent: null });
    editChecklistDraft(KEY, { text: "New task" });
    const persist = vi
      .fn()
      .mockRejectedValue(new ThreadWorkspaceError({ code: "conflict", message: "Stale." }));

    expect(await saveChecklistDraft(KEY, { revision: 1, items: [] }, persist)).toBeNull();

    expect(readChecklistDraft(KEY)).toMatchObject({
      text: "New task",
      saving: false,
      error: { kind: "conflict" },
    });
  });

  it("leaves a draft restarted during the save alone", async () => {
    startChecklistDraft(KEY, { kind: "add", parent: null });
    editChecklistDraft(KEY, { text: "First" });
    const pending = Promise.withResolvers<never>();
    const saving = saveChecklistDraft(KEY, { revision: 1, items: [] }, () => pending.promise);
    discardChecklistDraft(KEY);
    startChecklistDraft(KEY, { kind: "add", parent: null });
    editChecklistDraft(KEY, { text: "Second" });

    pending.reject(new Error("Offline."));
    await saving;

    expect(readChecklistDraft(KEY)).toMatchObject({ text: "Second", error: null });
  });

  it("does not write an empty item", async () => {
    startChecklistDraft(KEY, { kind: "add", parent: null });
    editChecklistDraft(KEY, { text: "   " });
    const persist = vi.fn();

    await saveChecklistDraft(KEY, { revision: 1, items: [] }, persist);

    expect(persist).not.toHaveBeenCalled();
  });
});
