// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { gradeSample, McpToolUseCase } from "./run.ts";

const decodeCase = Schema.decodeUnknownSync(Schema.fromJsonString(McpToolUseCase));
const testCase = NodeFS.readFileSync(new URL("./cases/groups.ndjson", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line.includes('"id":"groups-reorganize-on-request"'))
  .map((line) => decodeCase(line))[0]!;
const [checkout, leftovers, goal] = testCase.setup.groupLayout!.map(({ id }) => id);
const folder = "3d6c1a52-7e0b-4f4d-8a35-90b1c2d3e4f5";

const rename = { action: "rename", groupId: checkout, name: "Checkout reliability" };
const moveGoal = { action: "move", groupId: goal, parentId: checkout };
const close = { action: "set_status", groupId: leftovers, status: "done" };
const create = { action: "create_group", groupId: folder, name: "Storefront" };
const nest = { action: "move", groupId: checkout, parentId: folder };

const passes = (inputs: ReadonlyArray<unknown>, failed = false) =>
  gradeSample(
    testCase.expect,
    {
      calls: inputs.map((input, step) => ({
        step,
        tool: "weave_thread_group_update",
        input,
        failed,
      })),
      text: "",
      finalText: "",
      stopReason: "end_turn",
    },
    "",
    [],
    testCase.setup.groupLayout,
  ).every((check) => check.pass);

it("grades the layout a reorganization leaves behind, not the calls it made", () => {
  const done = [rename, moveGoal, close, create, nest];
  assert.isTrue(passes(done));
  assert.isTrue(passes([create, nest, rename, moveGoal, close]));
  assert.isFalse(passes([nest, close, create, moveGoal, rename], true), "every call failed");
  assert.isFalse(
    passes([nest, create, rename, moveGoal, close]),
    "nested before the group existed",
  );
  assert.isFalse(passes([...done, { ...moveGoal, parentId: leftovers }]), "goal moved back");
  const recreated = {
    action: "create_goal",
    groupId: "3d6c1a52-7e0b-4f4d-8a35-90b1c2d3e4f6",
    initiativeId: checkout,
    name: "Trace requests",
  };
  assert.isFalse(passes([rename, recreated, close, create, nest]), "goal recreated");
});
