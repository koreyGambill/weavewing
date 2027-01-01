import { RuntimeRequestId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { makeStandingApprovals, repeatableCommand } from "./standingApprovals.ts";

const first = RuntimeRequestId.make("first");
const ask = { runtimeMode: "approval-required", interactionMode: "default" } as const;
const edits = { ...ask, runtimeMode: "auto-accept-edits" } as const;
const plan = { ...ask, interactionMode: "plan" } as const;
const command = (text: string, folder = "/shop") => ({
  kind: "command",
  exact: repeatableCommand({ command: text, folder, threadFolder: "/", flags: {} }),
});

it("allows only the very same command in the very same folder", () => {
  const lead = makeStandingApprovals().of("lead", ask);
  expect(lead.allowedBy(command("npm test"))).toBeUndefined();
  lead.remember(command("npm test"), "exact", first);
  expect(lead.allowedBy(command("npm test"))).toBe(first);
  for (const other of [
    command("npm test "),
    command(" npm test"),
    command("npm  test"),
    command("npm test\n"),
    command("CI=1 npm test"),
    command("npm test; rm -rf ."),
    command("npm test", "/shop/api"),
    {
      kind: "command",
      exact: repeatableCommand({
        command: "npm test",
        folder: "/shop",
        threadFolder: "/",
        flags: { sandbox: false },
      }),
    },
    { kind: "command" },
  ])
    expect(lead.allowedBy(other)).toBeUndefined();
});

it("allows everything of a kind to the agent that was allowed it, and to no other", () => {
  const approvals = makeStandingApprovals();
  approvals.of("helper", ask).remember(command("npm test"), "kind", first);
  const helper = approvals.of("helper", ask);
  expect(helper.allowedBy(command("rm -rf build"))).toBe(first);
  expect(helper.allowedBy({ kind: "file-change" })).toBeUndefined();
  expect(helper.allowedBy({})).toBeUndefined();
  for (const other of ["lead", "sibling"])
    expect(approvals.of(other, ask).allowedBy(command("npm test"))).toBeUndefined();
});

it("ends with a permission change, also when the change is taken back", () => {
  const approvals = makeStandingApprovals();
  approvals.startTurn("lead", ask);
  const before = approvals.of("lead", ask);
  before.remember(command("npm test"), "kind", first);
  approvals.startTurn("lead", ask);
  expect(approvals.of("lead", ask).allowedBy(command("npm test"))).toBe(first);
  approvals.startTurn("lead", edits);
  expect(approvals.of("lead", edits).allowedBy(command("npm test"))).toBeUndefined();
  // A card from before the change is answered only now, and after the mode is back.
  approvals.startTurn("lead", ask);
  before.remember(command("npm test"), "kind", first);
  expect(approvals.of("lead", ask).allowedBy(command("npm test"))).toBeUndefined();
});

it("does not reach an agent that asks under other permissions before its next turn", () => {
  const approvals = makeStandingApprovals();
  approvals.of("helper", edits).remember(command("npm test"), "kind", first);
  for (const policy of [ask, plan])
    expect(approvals.of("helper", policy).allowedBy(command("npm test"))).toBeUndefined();
});

it("ends when the thread starts planning, for every agent of the process", () => {
  const approvals = makeStandingApprovals();
  for (const agent of ["lead", "helper"])
    approvals.of(agent, ask).remember(command("npm test"), "kind", first);
  approvals.startTurnForAll(ask);
  expect(approvals.of("helper", ask).allowedBy(command("npm test"))).toBe(first);
  approvals.startTurnForAll(plan);
  approvals.startTurnForAll(ask);
  for (const agent of ["lead", "helper"])
    expect(approvals.of(agent, ask).allowedBy(command("npm test"))).toBeUndefined();
});

it("ends with the agent and never reaches another process", () => {
  const approvals = makeStandingApprovals();
  approvals.of("lead", ask).remember(command("npm test"), "exact", first);
  expect(makeStandingApprovals().of("lead", ask).allowedBy(command("npm test"))).toBeUndefined();
  approvals.forget("lead");
  expect(approvals.of("lead", ask).allowedBy(command("npm test"))).toBeUndefined();
});
