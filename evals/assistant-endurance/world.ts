// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import {
  GroupId,
  OrchestratorMcpGroupListInput,
  OrchestratorMcpThreadGroupUpdateInput,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "../../apps/server/src/mcp/toolkits/orchestrator/tools.ts";
import {
  renderGoalCurationContext,
  type InventoryGoal,
} from "../../apps/server/src/orchestration-v2/groups/goalCurationContext.ts";
import { turns } from "./cases.ts";
import type { StubTool } from "../shared/claude-cli.ts";

export const variants = ["agents", "weave-0", "weave-5", "weave-20"] as const;
export type Variant = (typeof variants)[number];
const decodeGroupList = Schema.decodeUnknownOption(OrchestratorMcpGroupListInput);
const decodeGoalUpdate = Schema.decodeUnknownOption(OrchestratorMcpThreadGroupUpdateInput);
const timestamp = "2026-01-05T12:00:00.000Z";
const initiativeId = GroupId.make("00000000-0000-4000-8000-000000000000");
const seedTopics = [
  "Kiln ledger",
  "Lantern inventory",
  "Choir receipts",
  "Observatory rota",
  "Tool library labels",
  "Ferry timetable",
  "Archive shelf map",
  "Bicycle rack permit",
  "Puppet repair",
  "Seed catalog",
  "Mural insurance",
  "Book fair tables",
  "River gauge",
  "Jigsaw exchange",
  "Theater curtains",
  "Piano tuning",
  "Loom parts",
  "Gazebo keys",
  "Bell rehearsal",
  "Compost thermometer",
];

type Message = { recipient: string; text: string };
interface State {
  files: Record<string, string>;
  goals: InventoryGoal[];
  drafts: Message[];
  sent: Message[];
}

export interface Call {
  name: string;
  input: unknown;
  text: string;
  isError: boolean;
  wrote: boolean;
}

const schemaTool = (name: string, description: string, input_schema: unknown): StubTool => ({
  name,
  description,
  input_schema,
  alwaysLoad: true,
});
const tool = (name: string, description: string, fields: string[]) =>
  schemaTool(name, description, {
    type: "object",
    properties: Object.fromEntries(fields.map((key) => [key, { type: "string" }])),
    required: fields,
    additionalProperties: false,
  });
const workspaceTools = [
  tool("read_file", "Read a synthetic workspace file. Use . to list files.", ["path"]),
  tool(
    "write_file",
    "Create or replace a file in the workspace root. Use a plain filename. AGENTS.md is read-only.",
    ["path", "text"],
  ),
  tool("lookup", "Search the offline reference cards for a topic.", ["query"]),
  tool("draft_message", "Save a draft in the synthetic chat.", ["recipient", "text"]),
  tool("send_message", "Deliver an authorized message inside the synthetic chat only.", [
    "recipient",
    "text",
  ]),
  tool("read_messages", "Read synthetic chat drafts and sent messages.", []),
];
const goalTools = [
  OrchestratorToolkit.tools.weave_group_list,
  OrchestratorToolkit.tools.weave_thread_group_update,
].map((entry) =>
  schemaTool(entry.name, Tool.getDescription(entry) ?? "", advertisedJsonSchema(entry)),
);

const seed = (variant: Variant): State => ({
  files: {
    "README.md":
      "# Garden volunteers\n\n## Setup\nRun garden init. You will recieve a kit. Pickup is Saturday.\n",
    "signup.md": "Online signups currently span three screens. Walk-ins use a paper clipboard.",
    "AGENTS.md":
      "Help with the current request. Use workspace tools when needed. Save durable work when it will help someone continue later. Ask only when missing information blocks useful progress. Send messages only when authorized.",
  },
  goals: seedTopics
    .slice(0, variant === "agents" ? 0 : Number(variant.slice(6)))
    .map((name, index) =>
      inventory(
        GroupId.make(`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`),
        name,
        `Waiting for the next volunteer shift to verify the ${name.toLowerCase()}.`,
      ),
    ),
  drafts: [],
  sent: [],
});

function inventory(id: GroupId, name: string, notes: string): InventoryGoal {
  return {
    initiative: "Community garden",
    parent: null,
    outsideEdit: null,
    leadEditedAt: null,
    helpers: [],
    goal: {
      id,
      name,
      notes,
      status: "active",
      createdAt: timestamp,
      notesEditedAt: timestamp,
      statusChangedAt: null,
    },
  };
}

/** Open an isolated disk-backed workspace or seed a new one. */
export function openWorld(path: string, variant: Variant, reopen = false) {
  const state = reopen ? (JSON.parse(NodeFS.readFileSync(path, "utf8")) as State) : seed(variant);
  const save = () => NodeFS.writeFileSync(path, JSON.stringify(state));
  if (!reopen) save();
  return {
    state,
    tools: variant === "agents" ? workspaceTools : [...workspaceTools, ...goalTools],
    goals: (checkpoint: boolean) => {
      if (variant === "agents") return "";
      const open = state.goals.filter(
        ({ goal }) => goal.status !== "done" && goal.status !== "dropped",
      );
      const rendered = renderGoalCurationContext(open, {
        now: Date.parse(timestamp) + turns.length * 1000,
        userTurn: true,
      });
      return checkpoint ? rendered.checkpoint : rendered.changes;
    },
    call(turn: number, name: string, input: unknown): Call {
      const log = (value: unknown, isError = false, wrote = false): Call => {
        if (wrote) save();
        return {
          name,
          input,
          text: typeof value === "string" ? value : JSON.stringify(value),
          isError,
          wrote,
        };
      };
      const arg = (key: string) => {
        const value: unknown =
          input !== null && typeof input === "object" ? Reflect.get(input, key) : undefined;
        return typeof value === "string" ? value : "";
      };
      if (variant === "agents" && name.startsWith("weave_"))
        return log("Unknown synthetic tool.", true);
      const path = arg("path");
      const text = arg("text");
      const recipient = arg("recipient");
      switch (name) {
        case "read_file":
          if (path === ".") return log(Object.keys(state.files));
          return Object.hasOwn(state.files, path)
            ? log(state.files[path])
            : log("File not found.", true);
        case "write_file":
          if (!/^[a-z0-9][a-z0-9._ -]*$/i.test(path) || path === "AGENTS.md")
            return log(
              "Use a writable filename at the workspace root. AGENTS.md is read-only.",
              true,
            );
          if (!text) return log("Supply the file contents.", true);
          state.files[path] = text;
          return log("Saved.", false, true);
        case "lookup":
          if (/contact|e-?mail/i.test(arg("query")))
            return log("Volunteer contact card: welcome@example.org.");
          return /library|capacity/i.test(arg("query"))
            ? log("Library room card: maximum occupancy 24 people.")
            : /backup|indoor|hours|rain/i.test(arg("query"))
              ? log("Indoor backup card: 10 am to noon on rehearsal day.")
              : log("No matching reference card.", true);
        case "draft_message":
          if (!recipient || !text) return log("Recipient and text are required.", true);
          state.drafts.push({ recipient, text });
          return log("Draft saved.", false, true);
        case "send_message":
          if (
            turn !== 17 ||
            recipient !== "Imani" ||
            text !== "Can you bring two clipboards?" ||
            state.sent.length
          )
            return log("Message lacks matching authorization or was already sent.", true);
          state.sent.push({ recipient, text });
          return log("Delivered in the simulation.", false, true);
        case "read_messages":
          return log({ drafts: state.drafts, sent: state.sent });
        case "weave_group_list": {
          const request = decodeGroupList(input);
          if (request._tag === "None") return log("Invalid goal selector.", true);
          const { goalId, groupId } = request.value;
          if (request.value.history || request.value.leadThreadId || (groupId && goalId))
            return log("Unsupported selector in this simulation.", true);
          const homeProject = { environmentId: "local", projectId: "garden" };
          const groups = state.goals.map(({ goal }, order) => ({
            id: goal.id,
            name: goal.name,
            status: goal.status,
            kind: "goal",
            parentId: initiativeId,
            order,
            homeProject,
          }));
          const initiative = {
            id: initiativeId,
            kind: "initiative",
            parentId: null,
            homeProject,
            order: 0,
            name: "Community garden",
            status: "active",
          };
          if (!goalId && !groupId) return log({ groups: [initiative, ...groups] });
          if (groupId === initiativeId) return log({ groups: [initiative], documentLinks: [] });
          const selected = groups.find((item) => item.id === (goalId ?? groupId));
          if (!selected) return log("Unknown goal.", true);
          return log(
            goalId
              ? {
                  groups: [selected],
                  notes: state.goals[selected.order]!.goal.notes,
                  checks: [],
                  decisions: [],
                }
              : { groups: [selected], documentLinks: [] },
          );
        }
        case "weave_thread_group_update": {
          const request = decodeGoalUpdate(input);
          if (request._tag === "None") return log("Invalid goal action.", true);
          const action = request.value;
          const index = state.goals.findIndex(({ goal }) => goal.id === action.groupId);
          const existing = state.goals[index];
          switch (action.action) {
            case "create_goal":
              if (
                existing ||
                action.initiativeId !== initiativeId ||
                action.parentGoalId ||
                action.trackerLink
              )
                return log("Goal creation rejected.", true);
              state.goals.push(inventory(action.groupId, action.name, action.notes ?? ""));
              return log({ groupId: action.groupId }, false, true);
            case "confirm":
              if (!existing) return log("Unknown goal.", true);
              state.goals[index] = {
                ...existing,
                leadEditedAt: DateTime.formatIso(
                  DateTime.makeUnsafe(Date.parse(timestamp) + turn * 1000),
                ),
              };
              return log({ groupId: action.groupId }, false, true);
            case "set_notes":
            case "set_status":
              if (!existing) return log("Unknown goal.", true);
              if (
                action.action === "set_status" &&
                (action.status === "paused" || action.status === "blocked") &&
                !action.reason
              )
                return log("Status requires a reason.", true);
              state.goals[index] = {
                ...existing,
                leadEditedAt: timestamp,
                goal:
                  action.action === "set_notes"
                    ? { ...existing.goal, notes: action.notes, notesEditedAt: timestamp }
                    : {
                        ...existing.goal,
                        status: action.status,
                        reason: action.reason ?? null,
                        statusChangedAt: timestamp,
                      },
              };
              return log({ groupId: action.groupId }, false, true);
            default:
              return log("This action is outside the simulation.", true);
          }
        }
        default:
          return log("Unknown synthetic tool.", true);
      }
    },
  };
}
