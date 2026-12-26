import { NodeId, type OrchestrationV2Subagent } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { matchTaskId, unknownTaskMessage } from "./delegatedTaskId.ts";

const session = "b601e36d-9ee7-4217-89ca-30f422263ff5";
const first = "44b56073-62a6-418f-a0f3-f9dd295acf8d";
const second = "04de2261-932a-4726-8eea-bc5e62fd32db";
const idFor = (key: string, namespace = session) =>
  NodeId.make(
    `node:delegated-task:${encodeURIComponent(`command:mcp:${namespace}:delegate-task:${encodeURIComponent(key)}`)}`,
  );
const task = (id: NodeId, fields: Partial<OrchestrationV2Subagent> = {}) =>
  ({ id, status: "running", title: "Check the build", ...fields }) as OrchestrationV2Subagent;
const own = [task(idFor(first)), task(idFor(second)), task(idFor("fix a/b"))];

describe("matchTaskId", () => {
  it.each([
    ["without node:", idFor(first).slice("node:".length), idFor(first)],
    ["with : for %3A", decodeURIComponent(idFor(first)), idFor(first)],
    ["with : for some %3A", idFor(first).replace("%3A", ":"), idFor(first)],
    [
      "with a named key decoded fully",
      "command:mcp:" + session + ":delegate-task:fix a/b",
      idFor("fix a/b"),
    ],
    ["with only its last uuid", first, idFor(first)],
    ["with its last parts", `delegate-task:${second}`, idFor(second)],
  ])("finds a task by its id %s", (_name, given, expected) => {
    expect(matchTaskId(own, given)?.id).toBe(expected);
  });

  it.each([
    [
      "another session's task with the same key",
      idFor(first, "d9ceaba3-6eb2-4ae1-ad66-f13680c3d618"),
    ],
    ["a cut uuid", first.slice(9)],
    ["the uuid every task shares", session],
    ["a key that is not a uuid", "fix a/b"],
    ["a child thread's id", idFor(first).replace("node:", "thread:")],
    ["broken encoding", "%E0%A4%A"],
    ["nothing", "node:delegated-task:"],
  ])("does not guess from %s", (_name, given) => {
    expect(matchTaskId(own, given)).toBeUndefined();
  });

  it("does not choose between two tasks with the same uuid", () => {
    const twin = task(idFor(first, "d9ceaba3-6eb2-4ae1-ad66-f13680c3d618"));
    expect(matchTaskId([...own, twin], first)).toBeUndefined();
    expect(matchTaskId([...own, twin], twin.id.slice("node:".length))).toBe(twin);
  });
});

it("lists the newest open tasks, a bounded number of them", () => {
  const tasks = Array.from({ length: 8 }, (_, index) =>
    task(NodeId.make(`node:${index}`), {
      title: index === 7 ? "x".repeat(200) : `Task ${index}`,
      status: index === 6 ? "completed" : "running",
    }),
  );
  const message = unknownTaskMessage(tasks);
  expect(message).toContain(`node:7 "${"x".repeat(80)}"; node:5 "Task 5"`);
  expect(message).not.toContain("node:6");
  expect(message).toMatch(/node:2 "Task 2"; and 2 more\.$/);
  expect(unknownTaskMessage([])).toBe("No task of yours has this ID. You have no open tasks.");
});
