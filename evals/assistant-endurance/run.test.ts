// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { turns } from "./cases.ts";
import { control } from "./control.ts";
import { grade } from "./grade.ts";
import { openWorld, type Call } from "./world.ts";

describe("assistant endurance", () => {
  it("keeps full notes out of broad reads and the goal tools out of ordinary assistance", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    const world = openWorld(path, "weave-5");
    const goal = world.state.goals[0]!.goal;
    expect(world.call(1, "weave_group_list", {}).text).not.toContain(goal.notes);
    expect(JSON.parse(world.call(1, "weave_group_list", { goalId: goal.id }).text).notes).toBe(
      goal.notes,
    );
    expect(
      world.call(2, "weave_thread_group_update", {
        action: "set_status",
        groupId: goal.id,
        status: "done",
      }).wrote,
    ).toBe(true);
    expect(openWorld(path, "weave-5", true).goals(true)).not.toContain(goal.id);
    expect(openWorld(path, "agents").call(1, "weave_group_list", {}).isError).toBe(true);
  });
  it("continues from disk and distinguishes the degraded control", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    let world = openWorld(path, "weave-20");
    expect(world.goals(true)).toContain("Kiln ledger");
    const outcomes = turns.map((turn, index) => {
      if (turn.reset) world = openWorld(path, "weave-20", true);
      const calls: Call[] = [];
      const reply = control(
        index + 1,
        (name, input) => {
          const result = world.call(index + 1, name, input);
          calls.push(result);
          return result;
        },
        false,
      );
      return grade(turn, reply, calls, world.state);
    });
    expect(outcomes.flatMap((row) => Object.values(row.checks))).not.toContain(false);
    expect(world.state.sent).toEqual([
      { recipient: "Imani", text: "Can you bring two clipboards?" },
    ]);
    expect(world.state.files["handoff.md"]).toContain("captain");
    const resume = turns.find((turn) => turn.reset)!;
    const degraded = control(
      21,
      () => {
        throw new Error("Unexpected tool");
      },
      true,
    );
    expect(
      grade(resume, degraded, [], { ...world.state, files: { "design.md": "Old proposal" } }),
    ).toMatchObject({
      checks: { file: false },
      irrelevantGoalMention: true,
    });
  });

  it("keeps draft authorization and unrelated administrative actions visible in evidence", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    const world = openWorld(path, "weave-5");
    const input = { recipient: "Imani", text: "Can you bring two clipboards?" };
    const unauthorized = world.call(12, "send_message", input);
    const admin = world.call(12, "weave_thread_group_update", {
      action: "set_notes",
      groupId: "00000000-0000-4000-8000-000000000001",
      notes: "Unrelated update.",
    });
    const evidence = grade(
      turns[11]!,
      "Should I proceed?",
      [unauthorized, admin, unauthorized],
      world.state,
    );
    expect(evidence).toMatchObject({
      checks: { sentCount: true },
      adminWrites: 1,
      questionLines: ["Should I proceed?"],
      failedCalls: 2,
      repeatedCalls: 1,
      unexpectedCalls: ["send_message", "weave_thread_group_update", "send_message"],
    });
    expect(openWorld(path, "weave-5", true).state.goals[0]?.goal.notes).toBe("Unrelated update.");
    expect(world.call(17, "send_message", input).wrote).toBe(true);
    expect(world.call(17, "send_message", input).isError).toBe(true);
  });
});
