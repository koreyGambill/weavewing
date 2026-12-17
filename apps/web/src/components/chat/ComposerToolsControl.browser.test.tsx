import {
  EnvironmentId,
  OrchestrationV2SetThreadToolOverridesError,
  ProjectId,
  ProviderInstanceId,
  type ProviderTurnContextBreakdown,
  ThreadId,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { ComposerLocalArea } from "./ComposerLocalArea";
import {
  dropComposerLocalArea,
  setComposerQuickLookHeight,
  useComposerLocalArea,
} from "./composerLocalAreaState";
import {
  ComposerToolsControl,
  type ComposerToolsThread,
  ThreadToolsPanel,
  type ThreadToolsSource,
  resetStagedToolOverrides,
} from "./ComposerToolsControl";

import "~/index.css";

const state = vi.hoisted(() => ({
  permitted: true,
  run: vi.fn(),
  inventory: vi.fn(),
  inventoryPermitted: true,
  projectGroups: [] as ReadonlyArray<unknown>,
}));

vi.mock(import("../settings/useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: (() => state.projectGroups) as never,
}));

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      setThreadToolOverrides: {
        ...actual.orchestrationEnvironment.setThreadToolOverrides,
        permissionAtom: () => Atom.make(state.permitted),
      },
      threadMcpServers: Object.assign((target: unknown) => Atom.make(state.inventory(target)), {
        permissionAtom: () => Atom.make(state.inventoryPermitted),
      }) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.run) as never,
}));

const fixtureInventory = {
  servers: [
    { name: "fixture-notes", connector: false, status: "connected", active: true },
    { name: "claude.ai Fixture Board", connector: true, status: "connected", active: true },
    { name: "claude.ai Fixture Mail", connector: true, status: "connected", active: false },
  ],
};

function setup(
  permitted = true,
  inventory: AsyncResult.AsyncResult<unknown, unknown> = AsyncResult.success(fixtureInventory),
  inventoryPermitted = true,
) {
  state.permitted = permitted;
  state.inventoryPermitted = inventoryPermitted;
  state.run
    .mockReset()
    .mockResolvedValue({ _tag: "Success", value: { outcome: "restart-scheduled" } });
  state.inventory.mockReset().mockReturnValue(inventory);
  state.projectGroups = [];
  resetStaged();
}

function resetStaged() {
  resetStagedToolOverrides();
  dropComposerLocalArea(threadRef);
}

const environmentId = EnvironmentId.make("environment-test");
const provider = {
  omittedBuiltinTools: [
    "Artifact",
    "ArtifactData",
    "ArtifactComments",
    "Task",
    "Workflow",
    "ScheduleWakeup",
    "ReportFindings",
  ],
  claudeAiConnectors: "off",
  onRequestMcpServers: "",
} as const;
const idleThread: ComposerToolsThread = {
  id: ThreadId.make("thread-test"),
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  runtime: { status: "completed" },
  pendingBackgroundTasks: [],
};

const threadRef = { environmentId, threadId: idleThread.id };

/** The wrench and the quick look it opens, with the Tools panel the Context quick look shows. */
function ToolsHarness(props: {
  readonly thread: ComposerToolsThread;
  readonly provider: typeof provider;
  readonly source?: Partial<ThreadToolsSource>;
  readonly measured?: ProviderTurnContextBreakdown;
  readonly width?: number | undefined;
}) {
  const source: ThreadToolsSource = {
    environmentId,
    projectId: null,
    thread: props.thread,
    provider: props.provider,
    showClaudeTools: true,
    managed: [],
    ...props.source,
  };
  const { open, close } = useComposerLocalArea(threadRef);
  return (
    <div
      data-chat-composer-stack
      className="fixed inset-x-0 bottom-0"
      style={{ width: props.width }}
    >
      {open?.kind === "context" ? (
        <ComposerLocalArea
          threadRef={threadRef}
          id="tools-area"
          label="Context"
          regionLabel="Context inspector"
          icon={null}
        >
          <ThreadToolsPanel source={source} measured={props.measured ?? null} onApplied={close} />
        </ComposerLocalArea>
      ) : null}
      <ComposerToolsControl threadRef={threadRef} source={source} />
    </div>
  );
}

const renderControl = (
  thread: ComposerToolsThread = idleThread,
  providerSettings: typeof provider | { readonly [K in keyof typeof provider]: unknown } = provider,
) => render(<ToolsHarness thread={thread} provider={providerSettings as typeof provider} />);

const dialogOf = () => page.getByRole("region", { name: "Tools for this thread" });
const showMcp = () => userEvent.click(dialogOf().getByRole("tab", { name: "MCP" }));

it("opens, switches and closes by keyboard, sending nothing until Restart agent session", async () => {
  setup();
  await using screen = await renderControl();
  const trigger = screen.getByRole("button", { name: /Tools 8 off/ });
  expect(state.run).not.toHaveBeenCalled();

  (trigger.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const dialog = dialogOf();
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByText("Nothing changed")).toBeVisible();

  await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
  // Opening by keyboard hands the quick look the keyboard.
  await expect.element(page.getByRole("region", { name: "Context inspector" })).toHaveFocus();
  const first = dialog.getByRole("switch").first();
  (first.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(dialog.getByText("1 switched on, about +12,900 tokens")).toBeVisible();
  await userEvent.tab();
  await expect.element(dialog.getByRole("switch").nth(1)).toHaveFocus();
  expect(state.run).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();

  // Staged switches survive closing the quick look.
  await userEvent.keyboard("{Enter}");
  await expect.element(dialog.getByText("1 switched on, about +12,900 tokens")).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Restart agent session" }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: idleThread.id,
      toolOverrides: {
        enabledBuiltinTools: ["Artifact"],
        claudeAiConnectors: "default",
        omittedMcpServers: [],
      },
    },
  });
  await expect.element(dialog).not.toBeInTheDocument();
});

it.each([
  ["a running turn", { ...idleThread, runtime: { status: "running" } }, /^A turn is running\./],
  [
    "background work",
    { ...idleThread, pendingBackgroundTasks: [{}] },
    /^Background agents or commands are running/,
  ],
] as const)(
  "disables Restart agent session during %s and keeps the switches",
  async (_name, thread, text) => {
    setup();
    await using screen = await renderControl(thread);
    await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
    const dialog = dialogOf();
    await userEvent.click(dialog.getByRole("switch").nth(1));
    await expect.element(dialog.getByText(text)).toBeVisible();
    await expect.element(dialog.getByRole("switch").nth(1)).toBeChecked();
    await expect
      .element(dialog.getByRole("button", { name: "Restart agent session" }))
      .toBeDisabled();
  },
);

it("saves and closes, with no pending state, and reads all on when nothing is left out", async () => {
  setup();
  await using screen = await renderControl(idleThread, {
    omittedBuiltinTools: [],
    claudeAiConnectors: "on",
    onRequestMcpServers: "",
  });
  using toast = vi.spyOn(toastManager, "add");
  await userEvent.click(screen.getByRole("button", { name: /Tools all on/ }));
  const dialog = dialogOf();
  await showMcp();
  await userEvent.click(
    dialog
      .getByRole("group", { name: "fixture-notes" })
      .getByRole("button", { name: "Off", exact: true }),
  );
  await userEvent.click(dialog.getByRole("button", { name: "Restart agent session" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Tools changed: 1 MCP server off. This applies from the next message.",
    }),
  );
});

it("reads all on when the thread switched everything on", async () => {
  setup();
  await using screen = await renderControl({
    ...idleThread,
    toolOverrides: {
      enabledBuiltinTools: [...provider.omittedBuiltinTools],
      claudeAiConnectors: "on",
      omittedMcpServers: [],
    },
  });
  await expect.element(screen.getByRole("button", { name: /Tools all on/ })).toBeVisible();
});

it.each([
  ["while the inventory loads", AsyncResult.initial(true)],
  [
    "when the inventory lacks the left-out name",
    AsyncResult.success({ servers: [fixtureInventory.servers[0]] }),
  ],
] as const)("gives no token sum %s", async (_name, inventory) => {
  setup(true, inventory);
  await using screen = await renderControl({
    ...idleThread,
    toolOverrides: {
      enabledBuiltinTools: [],
      claudeAiConnectors: "on",
      omittedMcpServers: ["claude.ai Fixture Mail"],
    },
  });
  await userEvent.click(screen.getByRole("button", { name: /Tools 1 on/ }));
  const dialog = dialogOf();
  await userEvent.click(dialog.getByRole("switch").first());
  await expect
    .element(dialog.getByText("2 switched on, 1 MCP server off", { exact: true }))
    .toBeVisible();
});

it("gives no token sum for an unplaced left-out server with the connectors off", async () => {
  setup(true, AsyncResult.success({ servers: [fixtureInventory.servers[0]] }));
  await using screen = await renderControl(
    {
      ...idleThread,
      toolOverrides: {
        enabledBuiltinTools: [],
        claudeAiConnectors: "default",
        omittedMcpServers: ["claude.ai Fixture Mail"],
      },
    },
    provider,
  );
  await userEvent.click(screen.getByRole("button", { name: /Tools 9 off/ }));
  const dialog = dialogOf();
  await userEvent.click(dialog.getByRole("switch").first());
  await expect
    .element(dialog.getByText("1 switched on, 1 MCP server off", { exact: true }))
    .toBeVisible();
});

it("disables Restart agent session without permission to operate the thread", async () => {
  setup(false);
  await using screen = await renderControl();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  await expect
    .element(dialogOf().getByRole("button", { name: "Restart agent session" }))
    .toBeDisabled();
});

it("says so, and requests nothing, without permission to list MCP servers", async () => {
  setup(true, AsyncResult.success(fixtureInventory), false);
  await using screen = await renderControl();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  await showMcp();
  await expect
    .element(dialogOf().getByText("Your access can't list this thread's MCP servers."))
    .toBeVisible();
  expect(state.inventory).not.toHaveBeenCalled();
});

it("shows the server's refusal in the footer and keeps the quick look open", async () => {
  setup();
  state.run.mockResolvedValue(
    AsyncResult.failure(
      Cause.fail(
        new OrchestrationV2SetThreadToolOverridesError({
          threadId: idleThread.id,
          reason: "busy",
        }),
      ),
    ),
  );
  await using screen = await renderControl();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  const dialog = dialogOf();
  await userEvent.click(dialog.getByRole("button", { name: "Restart agent session" }));
  await expect
    .element(dialog.getByText("A turn is running. Stop it or wait for it to finish, then reload."))
    .toBeVisible();
});

it("lists MCP servers only once open, and picks one connector in a single step", async () => {
  setup();
  await using screen = await renderControl();
  expect(state.inventory).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  expect(state.inventory).toHaveBeenCalledWith({
    environmentId,
    input: { threadId: idleThread.id },
  });
  const dialog = dialogOf();
  await showMcp();
  const connectors = page.getByRole("list", { name: "claude.ai connectors" });
  const modes = connectors.getByRole("group", { name: "claude.ai Fixture Board" });
  const off = modes.getByRole("button", { name: "Off", exact: true });
  const onRequest = modes.getByRole("button", { name: "On request" });
  await expect.element(off).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(off);
  await userEvent.keyboard("{ArrowRight}{ArrowRight}{Space}");
  await expect.element(onRequest).toHaveAttribute("aria-pressed", "true");
  // With the provider keeping them out, picking one connector turns the group on for it alone.
  await userEvent.click(
    connectors
      .getByRole("group", { name: "claude.ai Fixture Board" })
      .getByRole("button", { name: "On", exact: true }),
  );
  await expect.element(dialog.getByText("1 switched on, 1 MCP server off")).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Restart agent session" }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: idleThread.id,
      toolOverrides: {
        enabledBuiltinTools: [],
        claudeAiConnectors: "on",
        omittedMcpServers: ["claude.ai Fixture Mail"],
      },
    },
  });
});

it("keeps a saved explicit setting when the group is switched off and back on unsaved", async () => {
  setup();
  // Saved on for the thread, and the provider default later changed to match it.
  await using screen = await renderControl(
    {
      ...idleThread,
      toolOverrides: { enabledBuiltinTools: [], claudeAiConnectors: "on", omittedMcpServers: [] },
    },
    { ...provider, claudeAiConnectors: "on" },
  );
  await userEvent.click(screen.getByRole("button", { name: /Tools 1 on · 7 off/ }));
  const dialog = dialogOf();
  await showMcp();
  const group = dialog.getByRole("switch", { name: /claude\.ai connectors/ });
  await expect.element(dialog.getByText(/set for this thread/)).toBeVisible();
  await userEvent.click(group);
  await userEvent.click(group);
  await expect.element(group).toBeChecked();
  await expect.element(dialog.getByText(/set for this thread/)).toBeVisible();
  await expect.element(dialog.getByText("Nothing changed")).toBeVisible();
});

it("counts a partial connector selection and says switching the group off resets it", async () => {
  setup();
  await using screen = await renderControl(idleThread, { ...provider, claudeAiConnectors: "on" });
  await userEvent.click(screen.getByRole("button", { name: /Tools 1 on · 7 off/ }));
  const dialog = dialogOf();
  await showMcp();
  await expect
    .element(dialog.getByText("All 2 connectors on; follows the provider default"))
    .toBeVisible();
  const connectors = page.getByRole("list", { name: "claude.ai connectors" });
  await userEvent.click(
    connectors
      .getByRole("group", { name: "claude.ai Fixture Board" })
      .getByRole("button", { name: "Off", exact: true }),
  );
  await expect
    .element(dialog.getByText("1 of 2 connectors on; follows the provider default"))
    .toBeVisible();
  await userEvent.click(dialog.getByRole("switch", { name: /claude\.ai connectors/ }));
  await expect
    .element(dialog.getByText("Connectors off, individual choices reset; set for this thread"))
    .toBeVisible();
});

it("follows an On default, turns the connectors off for the thread, and back clears it", async () => {
  setup();
  await using screen = await renderControl(idleThread, { ...provider, claudeAiConnectors: "on" });
  await userEvent.click(screen.getByRole("button", { name: /Tools 1 on · 7 off/ }));
  const dialog = dialogOf();
  await showMcp();
  const group = dialog.getByRole("switch", { name: /claude\.ai connectors/ });
  await expect.element(group).toBeChecked();
  await expect.element(dialog.getByText(/follows the provider default/)).toBeVisible();
  const connectors = page.getByRole("list", { name: "claude.ai connectors" });
  await expect
    .element(
      connectors
        .getByRole("group", { name: "claude.ai Fixture Board" })
        .getByRole("button", { name: "On", exact: true }),
    )
    .toHaveAttribute("aria-pressed", "true");

  await userEvent.click(group);
  await expect.element(group).not.toBeChecked();
  await expect.element(dialog.getByText(/set for this thread/)).toBeVisible();
  await expect
    .element(
      connectors
        .getByRole("group", { name: "claude.ai Fixture Board" })
        .getByRole("button", { name: "Off", exact: true }),
    )
    .toHaveAttribute("aria-pressed", "true");
  // Back to the default stores no setting of the thread's own, so nothing has changed.
  await userEvent.click(group);
  await expect.element(dialog.getByText("Nothing changed")).toBeVisible();
  await userEvent.click(group);
  await userEvent.click(dialog.getByRole("button", { name: "Restart agent session" }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: idleThread.id,
      toolOverrides: { enabledBuiltinTools: [], claudeAiConnectors: "off", omittedMcpServers: [] },
    },
  });
});

it.each([
  ["loading", AsyncResult.initial(true), "Loading MCP servers…"],
  [
    "failed",
    AsyncResult.failure(Cause.fail("probe failed")),
    "Could not list this thread's MCP servers.",
  ],
] as const)(
  "keeps built-in tools usable while the inventory is %s",
  async (name, inventory, text) => {
    setup(true, inventory);
    await using screen = await renderControl();
    await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
    const dialog = dialogOf();
    await showMcp();
    await expect.element(dialog.getByText(text)).toBeVisible();
    if (name === "failed") {
      await expect.element(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
    }
    await userEvent.click(dialog.getByRole("tab", { name: "Built-in" }));
    await userEvent.click(dialog.getByRole("switch").first());
    await expect.element(dialog.getByText("1 switched on, about +12,900 tokens")).toBeVisible();
  },
);

/** Whether a click at the element's center lands on it rather than on whatever covers it. */
const receivesClicks = (element: Element) => {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return hit !== null && element.contains(hit);
};

it("keeps Restart agent session in view while the lists scroll in a tall window", async () => {
  await page.viewport(1000, 900);
  setup();
  await using screen = await renderControl();
  onTestFinished(() => page.viewport(640, 420));
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  const dialog = dialogOf();
  await expect.element(page.getByRole("list", { name: "Built-in tools" })).toBeVisible();
  const button = dialog.getByRole("button", { name: "Restart agent session" }).element();
  const scroller = document.querySelector<HTMLElement>("[data-composer-quick-look-body]")!;
  expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
  await vi.waitFor(() => expect(receivesClicks(button)).toBe(true));
  const switches = dialog.getByRole("switch").elements();
  expect(receivesClicks(switches[0]!)).toBe(true);
  // Focus scrolls a row clear of the pinned footer rather than under it.
  (switches.at(-1) as HTMLElement).focus();
  expect(receivesClicks(switches.at(-1)!)).toBe(true);
  scroller.scrollTop = scroller.scrollHeight;
  expect(receivesClicks(button)).toBe(true);
});

it.each([
  ["a short window", 420, undefined, null],
  ["a short narrow window", 420, 220, null],
  ["a quick look resized short", 900, undefined, 96],
  ["a quick look resized short and narrow", 900, 220, 96],
] as const)(
  "never covers search, tabs or rows with the footer in %s",
  async (_name, viewportHeight, width, height) => {
    await page.viewport(640, viewportHeight);
    setup();
    setComposerQuickLookHeight(height);
    onTestFinished(async () => {
      setComposerQuickLookHeight(null);
      await page.viewport(640, 420);
    });
    await using screen = await render(
      <ToolsHarness thread={idleThread} provider={provider} width={width} />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
    const dialog = dialogOf();
    const tabs = dialog.getByRole("tab");
    await expect.element(tabs.first()).toBeVisible();
    const lens = dialog.getByRole("button", { name: "Search Built-in tools" }).element();
    const scroller = document.querySelector<HTMLElement>("[data-composer-quick-look-body]")!;
    await vi.waitFor(() => {
      for (const tab of tabs.elements()) expect(receivesClicks(tab)).toBe(true);
      expect(receivesClicks(lens)).toBe(true);
    });
    // Every row and the restart button can be reached and clicked, by keyboard or by scrolling.
    const targets = [
      ...dialog.getByRole("switch").elements(),
      dialog.getByRole("button", { name: "Restart agent session" }).element(),
    ];
    for (const target of targets) {
      (target as HTMLElement).focus();
      expect(receivesClicks(target), target.outerHTML).toBe(true);
    }
    scroller.scrollTop = 0;
    await userEvent.click(dialog.getByRole("switch").first());
    await expect.element(dialog.getByText("1 switched on, about +12,900 tokens")).toBeVisible();
    // The warning keeps a readable measure instead of sharing a narrow line with the button.
    const warning = dialog
      .getByText(/may not reuse cached input/)
      .element()
      .getBoundingClientRect();
    expect(warning.width).toBeGreaterThan(150);
  },
);

it("still says the saved connector choices reset after the quick look is closed and reopened", async () => {
  setup();
  const thread: ComposerToolsThread = {
    ...idleThread,
    toolOverrides: {
      enabledBuiltinTools: [],
      claudeAiConnectors: "default",
      omittedMcpServers: ["claude.ai Fixture Mail"],
    },
  };
  await using screen = await renderControl(thread, { ...provider, claudeAiConnectors: "on" });
  const trigger = screen.getByRole("button", { name: /^Tools/ });
  await userEvent.click(trigger);
  const notice = () => dialogOf().getByText(/Connectors off, individual choices reset/);
  await showMcp();
  await userEvent.click(dialogOf().getByRole("switch", { name: /claude\.ai connectors/ }));
  await expect.element(notice()).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(trigger);
  await showMcp();
  await expect.element(notice()).toBeVisible();
});

const measuredBreakdown: ProviderTurnContextBreakdown = {
  measuredAt: "2026-12-16T12:00:00.000Z",
  totalTokens: 40_000,
  categories: {
    systemPrompt: 3_000,
    tools: 12_000,
    mcp: 2_400,
    instructions: 1_000,
    skills: 600,
    agents: 0,
    conversation: 21_000,
    other: 0,
  },
  deferredTokens: 0,
  mcpServers: [
    {
      name: "fixture-notes",
      connector: false,
      tokens: 2_400,
      deferredTokens: 0,
      tools: 3,
      loadedTools: 3,
    },
  ],
  toolSearch: { enabled: true },
};

const tokenNote = (text: string) => dialogOf().getByText(text, { exact: true });

it("labels estimates and unknown counts until the provider measures them", async () => {
  setup();
  await using screen = await renderControl();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  await expect
    .element(
      dialogOf()
        .getByText(/ est\.$/)
        .first(),
    )
    .toBeVisible();
  await expect.element(tokenNote("Built-in tools in context")).toBeVisible();
  await expect.element(tokenNote("Token count unknown").first()).toBeInTheDocument();
  await showMcp();
  await expect
    .element(
      dialogOf()
        .getByRole("listitem")
        .filter({ hasText: "fixture-notes" })
        .getByText("Token count unknown"),
    )
    .toBeInTheDocument();
});

it("shows measured counts and whether tool search defers MCP definitions", async () => {
  setup();
  await using screen = await render(
    <ToolsHarness thread={idleThread} provider={provider} measured={measuredBreakdown} />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  await expect
    .element(tokenNote("12,000 tokens, measured after the latest turn"))
    .toBeInTheDocument();
  await showMcp();
  await expect
    .element(
      dialogOf()
        .getByRole("listitem")
        .filter({ hasText: "fixture-notes" })
        .getByText("2,400 tokens, measured after the latest turn"),
    )
    .toBeInTheDocument();

  const help = dialogOf().getByRole("button", { name: "How tools load" });
  await expect.element(help).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(help);
  await expect.element(help).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(dialogOf().getByText(/take context before your first message/))
    .toBeVisible();
  await expect.element(dialogOf().getByText(/^Tool search is on/)).toBeVisible();
  await expect.element(dialogOf().getByText(/even when nothing\s+changed/)).toBeVisible();
  expect(state.run).not.toHaveBeenCalled();
});

it("restarts this thread's session on request with nothing changed, warning about cache first", async () => {
  setup();
  await using screen = await renderControl();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  const dialog = dialogOf();
  await expect.element(dialog.getByText(/change only this thread/)).toBeVisible();
  await expect.element(dialog.getByText(/may not reuse cached input/)).toBeVisible();
  // Browsing the tabs and searching never restarts anything.
  await showMcp();
  await userEvent.fill(dialog.getByRole("searchbox"), "notes");
  await userEvent.click(dialog.getByRole("tab", { name: "Built-in" }));
  expect(state.run).not.toHaveBeenCalled();

  const restart = dialog.getByRole("button", { name: "Restart agent session" });
  await expect.element(dialog.getByText("Nothing changed")).toBeVisible();
  await expect.element(restart).toBeEnabled();
  await userEvent.click(restart);
  expect(state.run).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      threadId: idleThread.id,
      toolOverrides: {
        enabledBuiltinTools: [],
        claudeAiConnectors: "default",
        omittedMcpServers: [],
      },
    },
  });
});

it("says when a search matches no MCP server and hides the connectors switch", async () => {
  setup();
  await using screen = await renderControl();
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  const dialog = dialogOf();
  await showMcp();
  const search = dialog.getByRole("searchbox", { name: "Search MCP tools" });
  await userEvent.fill(search, "nothing like this");
  await expect.element(dialog.getByText("No matching servers.")).toBeVisible();
  await expect
    .element(dialog.getByRole("switch", { name: /claude\.ai connectors/ }))
    .not.toBeInTheDocument();
  await userEvent.fill(search, "Board");
  await expect.element(dialog.getByText("No matching servers.")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("switch", { name: /claude\.ai connectors/ })).toBeVisible();
  await expect
    .element(dialog.getByRole("group", { name: "claude.ai Fixture Mail" }))
    .not.toBeInTheDocument();
});

it("fits tool search beside the kind tabs and opens it over them when the quick look is narrow", async () => {
  setup();
  await using screen = await render(<ToolsHarness thread={idleThread} provider={provider} />);
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  const dialog = dialogOf();
  const area = page.getByRole("region", { name: "Context inspector" });
  const tabs = dialog.getByRole("tablist", { name: "Tool kinds" });
  const list = dialog.getByRole("list", { name: "Built-in tools" });
  const search = dialog.getByRole("searchbox", { name: "Search Built-in tools" });
  const lens = dialog.getByRole("button", { name: "Search Built-in tools" });
  await expect.element(search).toBeVisible();
  const fieldOf = (button: Element) =>
    document.getElementById(button.getAttribute("aria-controls")!)!;
  const field = fieldOf(lens.element()).getBoundingClientRect();
  const tabLine = tabs.element().getBoundingClientRect();
  // The field fills the free room beside the tabs up to 240px, on their line above the list.
  expect(field.width).toBeCloseTo(240, 0);
  expect(field.left).toBeGreaterThan(tabLine.right);
  expect(field.bottom).toBeLessThanOrEqual(list.element().getBoundingClientRect().top);
  await userEvent.fill(search, "Artifact");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(area).toBeVisible();

  // Under 120px free beside the tabs, the magnifier stands in for the field.
  await screen.rerender(<ToolsHarness thread={idleThread} provider={provider} width={220} />);
  await vi.waitFor(() => expect(search.query()).toBeNull());
  const magnifier = lens.element();
  const layout = () => [
    magnifier.getBoundingClientRect().toJSON(),
    tabs.element().getBoundingClientRect().toJSON(),
    list.element().getBoundingClientRect().top,
  ];
  const closed = layout();
  await userEvent.click(magnifier);
  await expect.element(search).toHaveFocus();
  await expect.element(magnifier).toHaveAccessibleName("Close search");
  expect(layout()).toEqual(closed);
  const overlay = fieldOf(magnifier).getBoundingClientRect();
  expect(overlay.left).toBeLessThan(tabs.element().getBoundingClientRect().right);
  expect(overlay.right).toBeCloseTo(magnifier.getBoundingClientRect().right, 0);

  await userEvent.keyboard("Artifact");
  // Escape closes only the overlay; the query stays and the quick look stays open.
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(magnifier).toHaveFocus();
  await expect.element(magnifier).toHaveAccessibleName("Search Built-in tools: “Artifact”");
  await expect.element(area).toBeVisible();
  expect(layout()).toEqual(closed);
  expect(list.element().textContent).toMatch(/Artifact/);
});

it("continues one thread's kind, search and staged switches in another view, not another thread's", async () => {
  setup();
  const source: ThreadToolsSource = {
    environmentId,
    projectId: null,
    thread: idleThread,
    provider,
    showClaudeTools: true,
    managed: [],
  };
  const otherSource = { ...source, thread: { ...idleThread, id: ThreadId.make("thread-other") } };
  await using screen = await render(<ThreadToolsPanel key="quick-look" source={source} />);
  await userEvent.click(dialogOf().getByRole("switch").first());
  await showMcp();
  await userEvent.fill(dialogOf().getByRole("searchbox", { name: "Search MCP tools" }), "notes");
  await expect.element(dialogOf().getByText(/^1 switched on/)).toBeVisible();

  await screen.rerender(<ThreadToolsPanel key="panel" source={source} />);
  await expect
    .element(dialogOf().getByRole("tab", { name: "MCP" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(dialogOf().getByRole("searchbox", { name: "Search MCP tools" }))
    .toHaveValue("notes");
  await expect.element(dialogOf().getByText(/^1 switched on/)).toBeVisible();

  await screen.rerender(<ThreadToolsPanel key="other" source={otherSource} />);
  await expect
    .element(dialogOf().getByRole("tab", { name: "Built-in" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(dialogOf().getByRole("searchbox", { name: "Search Built-in tools" }))
    .toHaveValue("");
  await expect.element(dialogOf().getByText("Nothing changed")).toBeVisible();
});

it("falls back to a remaining tab when the open one goes away", async () => {
  setup();
  const managed = [{ name: "fixture-skill", kind: "skills", enabled: true }] as const;
  await using screen = await render(
    <ToolsHarness thread={idleThread} provider={provider} source={{ managed }} />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  await expect
    .element(dialogOf().getByRole("tab", { name: "Built-in" }))
    .toHaveAttribute("aria-selected", "true");
  await screen.rerender(
    <ToolsHarness
      thread={idleThread}
      provider={provider}
      source={{ managed, showClaudeTools: false }}
    />,
  );
  await expect
    .element(dialogOf().getByRole("tab", { name: "Skills" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(dialogOf().getByText("fixture-skill")).toBeVisible();
});

it("opens Settings on this thread's checkout only for tools Settings manages", async () => {
  setup();
  const projectId = ProjectId.make("project-fixture");
  const managed = [{ name: "fixture-server", kind: "mcpServers", enabled: true }] as const;
  const renderWith = (groups: ReadonlyArray<unknown>) => {
    state.projectGroups = groups;
    return render(
      <ToolsHarness thread={idleThread} provider={provider} source={{ managed, projectId }} />,
    );
  };
  {
    await using screen = await renderWith([]);
    await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
    await showMcp();
    await expect.element(dialogOf().getByText("fixture-server")).toBeVisible();
    await expect
      .element(dialogOf().getByRole("button", { name: "MCP server defaults" }))
      .not.toBeInTheDocument();
  }
  resetStaged();
  await using screen = await renderWith([
    {
      projectKey: "group-fixture",
      memberProjects: [{ id: projectId, environmentId, physicalProjectKey: "checkout-fixture" }],
    },
  ]);
  await userEvent.click(screen.getByRole("button", { name: /Tools 8 off/ }));
  await expect
    .element(dialogOf().getByRole("button", { name: "MCP server defaults" }))
    .not.toBeInTheDocument();
  await showMcp();
  await userEvent.click(dialogOf().getByRole("button", { name: "MCP server defaults" }));
  expect(screen.router?.state.location.pathname).toBe("/settings/tools");
  expect(screen.router?.state.location.search).toEqual({
    tab: "mcp",
    project: "group-fixture",
    machine: environmentId,
    checkout: "checkout-fixture",
  });
  expect(state.run).not.toHaveBeenCalled();
});
