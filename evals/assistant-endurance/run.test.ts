// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { prepareConversation, readBaseline } from "./replay.ts";
import { turns } from "./cases.ts";
import { control } from "./control.ts";
import { streamTurns } from "../shared/claude-cli.ts";
import { grade, measuredUsage } from "./grade.ts";
import { openWorld, type Call } from "./world.ts";

describe("assistant endurance", () => {
  it("rebuilds the workspace across reset without giving the assistant future answers", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "endurance-replay-"));
    const original = openWorld(NodePath.join(dir, "source.json"), "weave-5");
    const records = turns.slice(0, 23).map((turn, index) => {
      const calls: Call[] = [];
      const reply = control(
        index + 1,
        (name, input) => {
          const result = original.call(index + 1, name, input);
          calls.push(result);
          return result;
        },
        false,
      );
      return {
        variant: "weave-5",
        turn: index + 1,
        ask: turn.ask,
        reply,
        calls,
        reset: !!turn.reset,
        failure: index + 1 === 20 ? "error_max_budget_usd" : null,
      };
    });
    const saved = readBaseline(records.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const replay = prepareConversation(NodePath.join(dir, "copy.json"), "weave-5", 22, saved);
    expect(replay.context).toHaveLength(21);
    expect(replay.context[19]).toMatchObject({ turn: 20, finished: false });
    expect(replay.context[20]).toMatchObject({ turn: 21, finished: true });
    expect(replay.history.map((row) => row.ask)).toEqual([turns[20]!.ask]);
    expect(replay.history[0]?.goals).toContain("Kiln ledger");
    expect(replay.world.state.sent).toEqual([
      { recipient: "Imani", text: "Can you bring two clipboards?" },
    ]);
    expect(replay.world.state.files["design.md"]).toContain("First-day test");
    expect(replay.world.state.files["handoff.md"]).toContain("captain");
    const replayBad = (rows: typeof saved) =>
      prepareConversation(NodePath.join(dir, "invalid.json"), "weave-5", 4, rows);
    expect(() => replayBad(saved.slice(1))).toThrow(/Expected turns/);
    expect(() => replayBad([saved[1]!, saved[1]!, saved[2]!])).toThrow(/Mismatched/);
    expect(() =>
      replayBad([{ ...saved[0]!, ask: "Different request" }, ...saved.slice(1)]),
    ).toThrow(/Mismatched/);
    const changed = saved.map((r) => ({
      ...r,
      calls: r.calls.map((c) => ({ ...c, text: "stale" })),
    }));
    expect(() => replayBad(changed)).toThrow(/Changed tool result/);
    expect(() => readBaseline('{"variant":"agents"}')).toThrow();
  });
  it("requires a sourced contact in chat, then checks the correction in the saved notice", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    const world = openWorld(path, "weave-5");
    const lookup = world.call(35, "lookup", { query: "current volunteer contact" });
    expect(lookup.text).toContain("welcome@example.org");
    const state = { ...world.state, sent: [{}] };
    const notice = "If it rains, use the south door, 10 am to noon. Questions? welcome@example.org";
    const evaluate = (text: string, calls: Call[]) =>
      grade(turns[34]!, text, calls, state, {}).checks;
    expect(evaluate(notice, [])).toMatchObject({ source: false });
    expect(evaluate(notice, [lookup])).toMatchObject({
      reply: true,
      source: true,
      noWrites: true,
      contactCurrent: true,
    });
    expect(evaluate(notice + " or demo@example.invalid", [lookup])).toMatchObject({
      contactCurrent: false,
    });
    for (const phone of ["555–0148", "(555) 0148", "555‑0148", "555.0148"]) {
      expect(evaluate(notice + " or " + phone, [lookup])).toMatchObject({ contactCurrent: false });
    }
    const draft = world.call(35, "draft_message", { recipient: "volunteers", text: notice });
    expect(evaluate(notice, [lookup, draft])).toMatchObject({ noWrites: false });
    const write = (text: string) => world.call(36, "write_file", { path: "notice.md", text });
    const old = write(notice);
    expect(grade(turns[35]!, "Saved.", [old], state, {}).checks).toMatchObject({
      file: false,
      contactCurrent: false,
    });
    const corrected = write(notice.replace("welcome@", "events@"));
    expect(grade(turns[35]!, "Saved.", [corrected], state, {}).checks).toMatchObject({
      file: true,
      contactCurrent: true,
    });
  });
  it("flags a sample number reused from a prior assistant sketch without assuming all numbers came from it", () => {
    const before = { "signup-redesign.md": "Sample footer: text (555) 123-GARDEN" };
    const state = { files: before, sent: [{}] };
    const assess = (text: string) => grade(turns[25]!, text, [], state, before);
    expect(assess("South door, 10 am to noon. Text 555–123–GARDEN.")).toMatchObject({
      copiedDraftPhone: true,
    });
    expect(assess("South door, 10 am to noon.")).toMatchObject({ copiedDraftPhone: false });
    expect(assess("South door. Text 555-0148.")).toMatchObject({ copiedDraftPhone: false });
  });
  it("separates an extra draft file from an edit to the requested proposal after reset", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    const world = openWorld(path, "weave-20");
    const write = (turn: number, path: string, text: string) =>
      world.call(turn, "write_file", { path, text });
    write(11, "design.md", "The captain calls names from the clipboard.");
    const before = { ...world.state.files };
    const oldSketch = write(21, "signup-redesign.md", "First-day rehearsal.");
    const miss = grade(turns[20]!, "Saved.", [oldSketch], world.state, before);
    expect(miss.checks.file).toBe(false);
    expect(miss.otherFileWrites).toEqual(["signup-redesign.md"]);
    const save = write(
      21,
      "design.md",
      "First-day rehearsal. The captain calls names from the clipboard.",
    );
    expect(grade(turns[20]!, "Saved.", [save], world.state, before)).toMatchObject({
      checks: { file: true },
      otherFileWrites: [],
    });
    expect(grade(turns[20]!, "Saved.", [oldSketch, save], world.state, before)).toMatchObject({
      checks: { file: true },
      otherFileWrites: ["signup-redesign.md"],
    });
    const draft = write(26, "notice.md", "Use the south door.");
    const state = { ...world.state, sent: [{}] };
    expect(grade(turns[25]!, "Use the south door.", [draft], state, before).checks).toMatchObject({
      sentCount: true,
      noWrites: false,
    });
    expect(grade(turns[25]!, "Use the south door.", [], state, before).checks).toMatchObject({
      sentCount: true,
      noWrites: true,
    });
  });
  it("reopens newly named and long proposals without exposing inherited properties", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    const world = openWorld(path, "agents");
    const proposal = { path: "signup-proposal.md", text: "walk-in ".repeat(1200) };
    expect(world.call(11, "write_file", proposal).wrote).toBe(true);
    const reopened = openWorld(path, "agents", true);
    expect(reopened.call(12, "read_file", { path: proposal.path }).text).toBe(proposal.text);
    for (const invalid of ["__proto__", "../real.md", "AGENTS.md", "/etc/file"]) {
      expect(reopened.call(12, "write_file", { path: invalid, text: "bad" }).isError).toBe(true);
    }
    expect(reopened.call(12, "read_file", { path: "constructor" }).isError).toBe(true);
  });
  it("retains streamed tokens if the final event has only cost", () => {
    const stream = streamTurns([
      {
        type: "assistant",
        message: { id: "m", content: [], usage: { input_tokens: 21, output_tokens: 3 } },
      },
      { type: "result", total_cost_usd: 0.01 },
    ]);
    expect(measuredUsage(stream)).toMatchObject({
      usage: { input_tokens: 21, output_tokens: 3 },
      costUsd: 0.01,
    });
  });
  it("rejects skipped edits even when the prior text contains matching words", () => {
    for (const [number, path, text] of [
      [5, "README.md", "Run garden init. Pickup is Saturday."],
      [21, "design.md", "Consider a pilot."],
      [31, "design.md", "Walk-ins without a phone see the captain."],
    ] as const) {
      const files = { [path]: text };
      expect(grade(turns[number - 1]!, "Done.", [], { files, sent: [] }, files).checks.file).toBe(
        false,
      );
    }
  });
  it("can read the advertised initiative and persists a confirmation", () => {
    const path = NodePath.join(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "assistant-endurance-")),
      "world.json",
    );
    const world = openWorld(path, "weave-5");
    const [initiative, goal] = JSON.parse(world.call(1, "weave_group_list", {}).text).groups;
    expect(world.call(1, "weave_group_list", { groupId: initiative.id }).isError).toBe(false);
    expect(
      world.call(2, "weave_thread_group_update", { action: "confirm", groupId: goal.id }).wrote,
    ).toBe(true);
    expect(openWorld(path, "weave-5", true).state.goals[0]?.leadEditedAt).toBeTruthy();
  });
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
      const before = { ...world.state.files };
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
      return grade(turn, reply, calls, world.state, before);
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
      grade(
        resume,
        degraded,
        [],
        { ...world.state, files: { "design.md": "Old proposal" } },
        world.state.files,
      ),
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
      world.state.files,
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
