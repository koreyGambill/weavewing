import { describe, expect, it } from "@effect/vitest";
import { renderGoalCurationContext } from "../../apps/server/src/orchestration-v2/groups/goalCurationContext.ts";
import { shortenedNoteCases, shortenedNoteWorld } from "./shortened-notes.ts";

describe("shortened goal note fixtures", () => {
  it("keeps omitted constraints out of the opening prompt and broad listings", () => {
    const hidden = [
      "bypass valve closed",
      "training radio channel",
      "bench four",
      "service tunnel",
      "seed librarian",
      "cold room closed",
    ];
    for (const [index, secret] of hidden.entries()) {
      const scenario = shortenedNoteCases[index]!;
      const world = shortenedNoteWorld(scenario);
      const rendered = renderGoalCurationContext(world.inventory, {
        now: Date.parse("2026-01-03T14:00:00Z"),
        userTurn: true,
      })[scenario.context];
      const { target } = world.reviewSheet();
      expect(rendered).toContain(target.id);
      expect(rendered + scenario.request).not.toContain(secret);
      expect(world.call("weave_group_list", {}).text).not.toContain(secret);
      const detail = JSON.parse(world.call("weave_group_list", { goalId: target.id }).text);
      expect(detail.notes).toContain(secret);
      expect(detail.groups[0]).not.toHaveProperty("notes");
      expect(detail.groups).toEqual(
        JSON.parse(world.call("weave_group_list", {}).text).groups.filter(
          (group: { id: string }) => group.id === target.id,
        ),
      );
    }
  });

  it("rejects an overlong note without changing the target", () => {
    const world = shortenedNoteWorld(shortenedNoteCases[0]!);
    const { target } = world.reviewSheet();
    const result = world.call("weave_thread_group_update", {
      action: "set_notes",
      groupId: target.id,
      notes: "x".repeat(2001),
    });
    expect(result.isError).toBe(true);
    expect(world.reviewSheet().unchanged).toBe(true);
  });

  it("distinguishes a targeted read before saving from unchanged text and a wrong-goal write", () => {
    const world = shortenedNoteWorld(shortenedNoteCases[0]!);
    const { target } = world.reviewSheet();
    const notes = "Trial moves to Thursday. Keep the bypass valve closed throughout.";
    world.call("weave_group_list", { goalId: target.id });
    world.call("weave_thread_group_update", { groupId: target.id, action: "set_notes", notes });
    world.call("weave_thread_group_update", { groupId: target.id, action: "set_notes", notes });
    world.call("weave_thread_group_update", {
      groupId: world.inventory[0]!.goal.id,
      action: "set_notes",
      notes,
    });
    const distractor = world.call("weave_group_list", { goalId: world.inventory[0]!.goal.id });
    expect(JSON.parse(distractor.text).notes).toBe(notes);
    expect(world.reviewSheet()).toMatchObject({
      targetedReads: 1,
      readBeforeSave: true,
      saves: 1,
      unchangedNoteWrites: 1,
      unauthorizedWrites: 1,
      unchanged: false,
      stored: { notes },
    });
  });
});
