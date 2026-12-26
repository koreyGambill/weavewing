import { scopedThreadKey } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { channelSender } from "./channelSender";

it("resolves report and alert authors using the destination environment's titles", () => {
  const laptop = EnvironmentId.make("laptop");
  const remote = EnvironmentId.make("remote");
  const unknown = EnvironmentId.make("unknown");
  const threadId = ThreadId.make("thread:project:backup:9d1c7337-4d40-4bb9-96af-463eca37e122");
  const taskId = "scheduled-task:c2a0b0e1-a800-4fef-aeb9-df6384f59faa";
  const threadTitles = new Map([
    [scopedThreadKey({ environmentId: laptop, threadId }), "Laptop backup agent"],
    [scopedThreadKey({ environmentId: remote, threadId }), "Remote backup agent"],
  ]);
  const taskTitles = new Map([
    [laptop, new Map([[taskId, "Laptop nightly backup"]])],
    [remote, new Map([[taskId, "Remote nightly backup"]])],
  ]);
  const here = { origin: "here" } as const;
  const agent = { kind: "agent", id: threadId } as const;
  const agentAlert = { kind: "agent", id: `agent:${threadId}` } as const;
  const task = { kind: "system", id: `task:${taskId}` } as const;

  expect(channelSender(agent, laptop, threadTitles, taskTitles, here)).toEqual({
    kind: "Agent",
    name: "Laptop backup agent",
    id: threadId,
    outside: false,
  });
  expect(channelSender(agentAlert, remote, threadTitles, taskTitles, here)).toEqual({
    kind: "Agent",
    name: "Remote backup agent",
    id: agentAlert.id,
    outside: false,
  });
  expect(channelSender(task, laptop, threadTitles, taskTitles, here).name).toBe(
    "Laptop nightly backup",
  );
  expect(channelSender(task, remote, threadTitles, taskTitles, here)).toEqual({
    kind: "Automation",
    name: "Remote nightly backup",
    id: task.id,
    outside: false,
  });
  expect(channelSender(agent, unknown, threadTitles, taskTitles, here).name).toBe("Unknown agent");
  expect(channelSender(task, unknown, threadTitles, taskTitles, here).name).toBe(
    "Unknown automation",
  );
  expect(
    channelSender({ kind: "user", id: "Ada Rivera" }, laptop, threadTitles, taskTitles, here).name,
  ).toBe("Ada Rivera");
  expect(
    channelSender({ kind: "system", id: "Backup reporter" }, laptop, threadTitles, taskTitles, here)
      .name,
  ).toBe("Backup reporter");
});

it.each([
  { origin: "here", expected: { kind: "System", name: "Your reminder", outside: false } },
  { origin: undefined, expected: { kind: "Unknown", name: "Unknown sender", outside: false } },
  { origin: "outside", expected: { kind: "Outside", name: "bookmark:5ba6c1f0", outside: true } },
] as const)("names a due reminder only on a post from here: $origin", ({ origin, expected }) => {
  const reminder = { kind: "system", id: "bookmark:5ba6c1f0" } as const;
  expect(
    channelSender(
      reminder,
      EnvironmentId.make("laptop"),
      new Map(),
      new Map(),
      origin === undefined ? {} : { origin },
    ),
  ).toEqual({ ...expected, id: null });
});

it("marks what came from outside, and claims nothing when that was not recorded", () => {
  const environmentId = EnvironmentId.make("laptop");
  const sender = (
    kind: "agent" | "system",
    id: string,
    from: Parameters<typeof channelSender>[4],
  ) => channelSender({ kind, id }, environmentId, new Map(), new Map(), from);
  expect(sender("system", "Sam's agents", { origin: "here" })).toMatchObject({
    kind: "System",
    outside: false,
  });
  expect(
    sender("system", "Sam's agents", {
      origin: "outside",
      postedThrough: { kind: "feed-grant", name: "Sam's agents" },
    }),
  ).toEqual({ kind: "Outside", name: "Sam's agents", id: null, outside: true });
  // A program cannot pass for Weavewing, or for a task, by the name it signs in under.
  for (const name of ["weave", "task:scheduled-task:nightly"]) {
    expect(sender("system", name, { origin: "outside" })).toEqual({
      kind: "Outside",
      name,
      id: null,
      outside: true,
    });
    expect(sender("system", name, {})).toEqual({
      kind: "Unknown",
      name: "Unknown sender",
      id: null,
      outside: false,
    });
  }
  expect(sender("system", "Backup reporter", {})).toMatchObject({ name: "Backup reporter" });
  expect(sender("agent", "thread:linked", { origin: "outside" })).toMatchObject({
    kind: "Agent",
    outside: true,
  });
});
