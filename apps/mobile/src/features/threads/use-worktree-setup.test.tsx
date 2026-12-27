import {
  EnvironmentId,
  type OrchestrationV2Run,
  ThreadId,
  type WorktreeSetupSnapshot,
} from "@weave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const server = vi.hoisted(() => ({ latest: null as unknown }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({ data: query === null ? null : server.latest }),
}));
vi.mock("../../state/vcs", () => ({ vcsEnvironment: { worktreeSetup: () => ({}) } }));

import { useWorktreeSetup } from "./use-worktree-setup";

const threadId = ThreadId.make("setup-thread");
const running: WorktreeSetupSnapshot = {
  threadId,
  sequence: 7,
  phase: "running",
  startedAt: "2026-12-27T00:00:00.000Z",
  endedAt: null,
  branch: "feature",
  baseRef: "main",
  worktreePath: null,
  setupScript: null,
  stages: [],
  error: null,
};

async function open() {
  let shown: ReturnType<typeof useWorktreeSetup> | undefined;
  function Chat(props: { status: OrchestrationV2Run["status"] }) {
    shown = useWorktreeSetup({
      environmentId: EnvironmentId.make("env-1"),
      threadId,
      preparing: props.status === "preparing",
      runs: [
        {
          startedAt: null,
          status: props.status,
          workspacePreparation: { type: "worktree", baseRef: "main" },
        },
      ],
      followUpSent: false,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  return {
    close: () => act(async () => root.unmount()),
    update: async (status: OrchestrationV2Run["status"], latest: WorktreeSetupSnapshot | null) => {
      server.latest = latest;
      await act(async () => root.render(<Chat status={status} />));
      return shown!;
    },
  };
}

it.each(["failed", "cancelled", "interrupted"] as const)(
  "stops showing a setup that a restart cut once its run is %s, and shows the one after Retry",
  async (status) => {
    const chat = await open();
    expect((await chat.update("preparing", running)).visible).toBe(running);
    // A restarted server knows nothing of the setup.
    expect(await chat.update("preparing", null)).toEqual({ snapshot: running, visible: running });
    expect(await chat.update(status, null)).toEqual({ snapshot: null, visible: null });

    // It counts its updates from zero again.
    const retried = { ...running, sequence: 0 };
    expect((await chat.update("preparing", retried)).visible).toBe(retried);
    await chat.close();
  },
);

it("keeps a setup that failed with its own update, and a script that outlives its agent's run", async () => {
  const failed = { ...running, phase: "failed" as const, sequence: 8 };
  const chat = await open();
  await chat.update("preparing", running);
  await chat.update("preparing", failed);
  expect((await chat.update("failed", null)).visible).toBe(failed);
  await chat.close();

  const stage = { startedAt: null, endedAt: null, percent: null, detail: null, tail: [] };
  const script: WorktreeSetupSnapshot = {
    ...running,
    stages: [
      { ...stage, id: "agent", status: "done" },
      { ...stage, id: "setup-script", status: "running" },
    ],
  };
  const other = await open();
  await other.update("preparing", script);
  expect((await other.update("failed", script)).visible).toBe(script);
  await other.close();
});
