import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, RunId, ThreadId, type ThreadInsights } from "@weave/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { LatestRunUsage } from "./LatestRunUsage";
import { RecordingUsage } from "./RecordingUsage";

const state = vi.hoisted(() => ({
  query: vi.fn(),
  threadShellAtom: vi.fn(),
}));
vi.mock("../../state/threadInsights", () => ({ threadInsightsGet: state.query }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threads", () => ({
  environmentThreadShells: { threadShellAtom: state.threadShellAtom },
}));

it("shares one refresh across open panels when their run finishes and keeps focus", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("actor") };
  const runId = RunId.make("selected");
  const otherRunId = RunId.make("other");
  const completedAt = "2026-01-01T00:00:00Z";
  const shell = Atom.make({ latestRun: { runId, completedAt: null as string | null } });
  const unrelated = Atom.make({ latestRun: { runId, completedAt: null as string | null } });
  state.threadShellAtom
    .mockReset()
    .mockImplementation((ref) => (ref.threadId === thread.threadId ? shell : unrelated));
  const registry = AtomRegistry.make();
  const initial: ThreadInsights = {
    threadId: thread.threadId,
    selectedRunId: runId,
    runs: [{ id: runId, ordinal: 1, startedAt: null }],
    loads: [],
    footprints: [],
    usage: [],
    estimateMethod: "",
  };
  let data = initial;
  const read = vi.fn(() => AsyncResult.success(data));
  const query = Atom.make(() => read());
  state.query.mockReset().mockReturnValue(query);

  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <LatestRunUsage thread={thread} runId={runId} />
      <RecordingUsage thread={thread} runId={runId} />
    </RegistryContext.Provider>,
  );
  expect(read).not.toHaveBeenCalled();
  const toggle = screen.getByRole("button", { name: "Recording run usage" });
  screen.getByRole("button", { name: "Latest run tokens" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("No provider token counts available.")).toBeVisible();
  toggle.element().focus();
  await userEvent.keyboard("{Enter}");
  const empty = screen.getByText("No provider token counts available.");
  await expect.element(empty.last()).toBeVisible();
  expect(empty.elements()).toHaveLength(2);
  await expect.element(screen.getByText("Recording run 1")).toBeVisible();

  registry.set(unrelated, { latestRun: { runId, completedAt } });
  registry.set(shell, { latestRun: { runId: otherRunId, completedAt } });
  registry.set(shell, { latestRun: { runId, completedAt: null } });
  expect(read).toHaveBeenCalledTimes(1);

  data = {
    ...initial,
    usage: [
      {
        runId,
        turnId: "turn",
        ordinal: 1,
        at: completedAt,
        status: "partial",
        inputTokens: 500,
        cachedInputTokens: null,
        cacheCreationTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        otherInputTokens: null,
        otherOutputTokens: null,
        providerInstanceId: null,
        localCommand: false,
        hasSubagents: false,
      },
    ],
  };
  registry.set(shell, { latestRun: { runId, completedAt } });
  const updated = screen.getByText(/500 input · Unknown output/);
  await expect.element(updated.last()).toBeVisible();
  expect(updated.elements()).toHaveLength(2);
  await expect.element(toggle).toHaveFocus();
  expect(read).toHaveBeenCalledTimes(2);
});
