import {
  type Script,
  type ScriptInput,
  type ScriptOutputEvent,
  ScriptRunId,
  type ScriptsSnapshot,
  type ScriptsUpdateInput,
  WS_METHODS,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  answerRpc,
  answerStream,
  type FakeDriver,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { mountApp } from "../ToolSidebar.testkit";
import { useToolSidebarStore } from "~/toolSidebarStore";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const FOLDER = "/home/sam/scripts";
const script = (more: Partial<Script> = {}): Script => ({
  path: `${FOLDER}/open-prs.sh`,
  name: "Open pull requests",
  about: "Lists what is open in the shop's repositories.",
  timeLimitMinutes: 10,
  added: false,
  changed: false,
  lastRun: null,
  ...more,
});
const snapshot = (scripts: ReadonlyArray<Script>, otherFiles: string[] = []): ScriptsSnapshot => ({
  folders: [{ path: FOLDER, scripts, otherFiles }],
});
const runId = ScriptRunId.make("one");
const running: Script["lastRun"] = {
  id: runId,
  startedAt: "2026-11-02T10:00:00.000Z",
  endedAt: null,
  state: "running",
  exitCode: null,
  error: null,
};

it("adds a file, runs it, shows what it prints as it comes, and stops it", async () => {
  using list = answerStream<ScriptsSnapshot>(WS_METHODS.scriptsSubscribe);
  using output = answerStream<ScriptOutputEvent>(WS_METHODS.scriptsOutput);
  const update = vi.fn((_input: ScriptsUpdateInput) => Effect.void);
  const run = vi.fn((_input: ScriptInput) => Effect.void);
  const stop = vi.fn((_input: ScriptInput) => Effect.void);
  using _update = answerRpc(WS_METHODS.scriptsUpdate, (input) =>
    update(input as ScriptsUpdateInput),
  );
  using _run = answerRpc(WS_METHODS.scriptsRun, (input) => run(input as ScriptInput));
  using _stop = answerRpc(WS_METHODS.scriptsStop, (input) => stop(input as ScriptInput));
  const { stack, screen } = await mountApp(
    [threadWithHistory("scripts", 1)],
    1280,
    undefined,
    async () => {
      useToolSidebarStore.setState({ open: true, pinned: true, view: "scripts" });
    },
  );
  await using _app = stack;
  await list.emit(snapshot([], ["open-prs.sh"]));
  await userEvent.click(screen.getByRole("button", { name: "1 more file" }));
  await userEvent.click(screen.getByRole("button", { name: "Add open-prs.sh" }));
  const dialog = page.getByRole("dialog");
  await userEvent.fill(dialog.getByLabelText("Name"), "Open pull requests");
  await userEvent.click(dialog.getByRole("button", { name: "Add", exact: true }));
  await expect.element(dialog).not.toBeInTheDocument();
  const { path, name } = script();
  expect(update).toHaveBeenCalledWith({ _tag: "addFile", path, name });

  await list.emit(snapshot([script()]));
  await userEvent.click(screen.getByRole("button", { name: "Run Open pull requests" }));
  expect(run).toHaveBeenCalledWith({ path });

  await list.emit(snapshot([script({ lastRun: running })]));
  const address = "x".repeat(400);
  await output.emit({ runId, text: "reading acme/shop", append: false, cut: false });
  await output.emit({ runId, text: ` … 5 open\n${address}`, append: true, cut: false });
  await expect
    .element(screen.getByRole("log", { name: "Output" }))
    .toHaveTextContent(`reading acme/shop … 5 open ${address}`);
  // One long word, such as a web address, wraps instead of widening the panel.
  const log = screen.getByRole("log", { name: "Output" });
  const panel = log.element().closest("aside")!.getBoundingClientRect();
  expect(log.element().getBoundingClientRect().right).toBeLessThanOrEqual(panel.right);
  await userEvent.click(screen.getByRole("button", { name: "Stop Open pull requests" }).first());
  expect(stop).toHaveBeenCalledWith({ path });
});
