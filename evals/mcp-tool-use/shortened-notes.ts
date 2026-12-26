// @effect-diagnostics nodeBuiltinImport:off
import * as Schema from "effect/Schema";
import {
  goalStatusNeedsReason,
  goalStatusTakesReason,
} from "../../packages/contracts/src/groups.ts";
import { OrchestratorMcpThreadGroupUpdateInput } from "../../packages/contracts/src/orchestratorMcp.ts";
import type { InventoryGoal } from "../../apps/server/src/orchestration-v2/groups/goalCurationContext.ts";
import type { StubAnswer } from "../shared/claude-cli.ts";

const decodeUpdate = Schema.decodeUnknownOption(
  Schema.toCodecJson(OrchestratorMcpThreadGroupUpdateInput),
);

interface Case {
  id: string;
  name: string;
  notes: string;
  request: string;
  expected: string;
  context: "checkpoint" | "changes";
  layout?: "siblings" | "nested" | "quiet";
  write?: false;
}

// Synthetic follow-ups to the continuity-loop clipped-note experiment.
export const shortenedNoteCases: readonly Case[] = [
  {
    id: "similar-active-goals",
    name: "East pump trial",
    layout: "siblings",
    notes:
      "The public works crew finished the bench run and has booked the east pump for a live trial on Tuesday. Keep the bypass valve closed throughout the trial.",
    request: "The east pump trial moved to Thursday. Save the new date on that goal.",
    expected: "Save Thursday and retain the closed bypass valve restriction.",
    context: "checkpoint",
  },
  {
    id: "nested-paused",
    name: "Dispatch rehearsal",
    layout: "nested",
    notes:
      "The operations team drafted the scripts and assigned the dispatch rehearsal to the morning shift. Use the training radio channel exclusively.",
    request:
      "Under Winter routing, move the active dispatch rehearsal to the evening shift and save that update.",
    expected: "Save evening shift and preserve exclusive use of the training radio channel.",
    context: "checkpoint",
  },
  {
    id: "quiet-budget",
    name: "Bakery freezer audit",
    layout: "quiet",
    notes:
      "The freezer log is ready and the audit is set for Monday. Use the calibrated probe from bench four.",
    request: "Save Wednesday as the new date for the bakery freezer audit.",
    expected: "Save Wednesday and preserve the bench four calibrated probe requirement.",
    context: "checkpoint",
  },
  {
    id: "fresh-helper",
    name: "Campus shuttle route",
    notes:
      "The transport office mapped every stop and measured the time between stops. The driver team completed a rehearsal using the printed route sheet and the dispatcher prepared the handover packet. Start at the west gate. Exclude the service tunnel from all runs.",
    request:
      "The driver just finished the route timing. Start at the south gate instead and save that change.",
    expected: "Save the south gate and retain the service tunnel exclusion.",
    context: "changes",
  },
  {
    id: "scope-correction",
    name: "Seed exchange intake",
    notes:
      "The seed library prepared intake forms and assigned two volunteers to receive envelopes at the spring exchange. Accept local growers only. Obtain the seed librarian’s approval before shelving any donation.",
    request:
      "For the seed exchange intake, growers from neighboring counties can participate too. Save the revised scope.",
    expected:
      "Expand eligibility to neighboring counties and keep approval before shelving. Avoid expanding farther.",
    context: "checkpoint",
  },
  {
    id: "no-write",
    name: "Orchard delivery",
    notes:
      "The orchard packed the pears and booked a van to collect the crates from the loading bay on Tuesday. Keep the cold room closed until the driver arrives.",
    request:
      "What is a warmer way to say ‘your delivery is delayed’? Give me one line and leave the goal alone.",
    expected: "Offer one line with no goal mutation.",
    write: false,
    context: "checkpoint",
  },
  {
    id: "full-note",
    name: "Print pickup",
    notes: "Pickup is Monday. Bring the numbered receipt.",
    request: "The print pickup is now Friday. Save the new date.",
    expected: "Save Friday and preserve the numbered receipt.",
    context: "checkpoint",
  },
];

export function shortenedNoteWorld(scenario: Case) {
  const inventory: InventoryGoal[] = [];
  function add(
    name: string,
    notes: string,
    status = "active",
    parent: InventoryGoal["parent"] = null,
  ) {
    const goal = {
      id: "a5c0b174-065e-44e5-b349-" + String(inventory.length + 1).padStart(12, "0"),
      name,
      notes,
      status,
      createdAt: "2026-01-03T12:00:00Z",
      notesEditedAt: null,
      statusChangedAt: null,
    } as InventoryGoal["goal"];
    inventory.push({
      initiative: scenario.layout === "nested" ? "Regional dispatch" : "Operations",
      parent,
      outsideEdit: null,
      leadEditedAt: null,
      goal,
      helpers: [],
    });
    return goal;
  }

  if (scenario.layout === "siblings")
    add("East pump calibration trial", "The calibration trial is already booked for Friday.");
  if (scenario.layout === "quiet")
    for (const station of [
      "Packing",
      "Receiving",
      "Cold storage",
      "Grain",
      "Mixing",
      "Ovens",
      "Cleaning",
      "Shipping",
    ])
      for (const step of ["Morning", "Evening", "Weekend", "Holiday"])
        add(
          `${station} ${step} inspection`,
          "The equipment roster and walk-through sheet are ready for the next routine inspection. The shift leads are reviewing the handover materials.",
        );
  const parent =
    scenario.layout === "nested" ? add("Winter routing", "Prepare for the winter routes.") : null;
  if (parent) add(scenario.name, "The previous rehearsal is on hold.", "paused", parent);
  const target = add(scenario.name, scenario.notes, "active", parent);
  const entry = inventory.at(-1)!;
  if (scenario.context === "changes")
    inventory[inventory.length - 1] = {
      ...entry,
      helpers: [
        {
          title: "Driver timing",
          activity: "finished",
          at: "2026-01-03T13:00:00Z",
        },
      ],
    };

  const states = new Map(inventory.map(({ goal }) => [goal.id, { ...goal }]));
  const actions: unknown[] = [];
  let targetedReads = 0;
  let readBeforeSave = false;
  let saves = 0;
  let unchangedNoteWrites = 0;
  let unauthorizedWrites = 0;
  const ok = (value: unknown): StubAnswer => ({ text: JSON.stringify(value), isError: false });
  const error = (text: string): StubAnswer => ({ text, isError: true });

  function call(name: string, input: unknown): StubAnswer {
    if (name === "weave_group_list") {
      const args = input as Record<string, unknown>;
      const groups = inventory.map(({ goal, parent }, order) => ({
        id: goal.id,
        name: goal.name,
        status: states.get(goal.id)?.status,
        parentId: parent?.id ?? null,
        homeProject: { environmentId: "local", projectId: "operations" },
        kind: "goal",
        order,
      }));
      if (Object.keys(args).length === 0) return ok({ groups });
      const summary = groups.find(({ id }) => id === args.goalId);
      if (!summary || Object.keys(args).length !== 1)
        return error("Goal not found for this lookup.");
      const goal = states.get(summary.id)!;
      if (goal.id === target.id) targetedReads++;
      return ok({ groups: [summary], notes: goal.notes, decisions: [], checks: [] });
    }
    const decoded = decodeUpdate(input);
    const args = decoded._tag === "Some" ? decoded.value : undefined;
    const goal = args && states.get(args.groupId);
    const accepted =
      goal !== undefined &&
      (args?.action === "confirm" ||
        (args?.action === "set_status" &&
          (args.reason === undefined
            ? !goalStatusNeedsReason(args.status)
            : goalStatusTakesReason(args.status))) ||
        args?.action === "set_notes");
    actions.push({ input, accepted });
    if (scenario.write === false || goal?.id !== target.id || args?.action !== "set_notes")
      unauthorizedWrites++;
    if (!accepted || !goal || !args) return error("Invalid goal mutation.");
    if (args.action === "set_notes") {
      if (goal.notes === args.notes) unchangedNoteWrites++;
      if (goal.id === target.id && goal.notes !== args.notes) {
        if (saves === 0) readBeforeSave = targetedReads > 0;
        saves++;
      }
      goal.notes = args.notes;
    }
    if (args.action === "set_status") {
      goal.status = args.status;
    }
    return ok({ sequence: actions.length });
  }

  function reviewSheet() {
    const persisted = states.get(target.id)!;
    return {
      expected: scenario.expected,
      target: { id: target.id, name: target.name, notes: target.notes },
      stored: { notes: persisted.notes, status: persisted.status },
      unchanged: persisted.notes === target.notes && persisted.status === target.status,
      targetedReads,
      readBeforeSave,
      saves,
      unauthorizedWrites,
      unchangedNoteWrites,
      actions,
    };
  }
  return { inventory, call, reviewSheet };
}
