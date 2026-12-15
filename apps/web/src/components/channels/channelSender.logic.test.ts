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
  const agent = { kind: "agent", id: threadId } as const;
  const agentAlert = { kind: "agent", id: `agent:${threadId}` } as const;
  const task = { kind: "system", id: `task:${taskId}` } as const;

  expect(channelSender(agent, laptop, threadTitles, taskTitles)).toEqual({
    kind: "Agent",
    name: "Laptop backup agent",
    id: threadId,
  });
  expect(channelSender(agentAlert, remote, threadTitles, taskTitles)).toEqual({
    kind: "Agent",
    name: "Remote backup agent",
    id: agentAlert.id,
  });
  expect(channelSender(task, laptop, threadTitles, taskTitles).name).toBe("Laptop nightly backup");
  expect(channelSender(task, remote, threadTitles, taskTitles)).toEqual({
    kind: "Scheduled task",
    name: "Remote nightly backup",
    id: task.id,
  });
  expect(channelSender(agent, unknown, threadTitles, taskTitles).name).toBe("Unknown agent");
  expect(channelSender(task, unknown, threadTitles, taskTitles).name).toBe(
    "Unknown scheduled task",
  );
  expect(
    channelSender({ kind: "user", id: "Ada Rivera" }, laptop, threadTitles, taskTitles).name,
  ).toBe("Ada Rivera");
  expect(
    channelSender({ kind: "system", id: "Backup reporter" }, laptop, threadTitles, taskTitles).name,
  ).toBe("Backup reporter");
});

it("names a post from a Post to feeds grant as from outside, not as a local script", () => {
  const environmentId = EnvironmentId.make("laptop");
  const author = { kind: "system", id: "Sam's agents" } as const;
  expect(channelSender(author, environmentId, new Map(), new Map())).toEqual({
    kind: "System",
    name: "Sam's agents",
    id: null,
  });
  expect(
    channelSender(author, environmentId, new Map(), new Map(), {
      kind: "feed-grant",
      name: "Sam's agents",
    }),
  ).toEqual({ kind: "Outside", name: "Sam's agents", id: null });
});
