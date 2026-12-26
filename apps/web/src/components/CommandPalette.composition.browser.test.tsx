import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@weave/shared/keybindings";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
} from "@weave/contracts";
import type { Project } from "../types";
import { act, render } from "../../test/render";
import { dispatchCommandPalette } from "../commandPaletteStore";
import { CommandPalette } from "./CommandPalette";
import { openCommandPalette } from "../commandPaletteBus";
import { primaryServerKeybindingsAtom } from "../state/server";
import { waitingThreadsAtom } from "./waiting/threadList/waitingOnYou";
import { NO_WAITING_THREADS } from "./waiting/threadList/waitingThreads.logic";

const scopes = vi.hoisted(() => ({
  denied: undefined as string | undefined,
  sourceControl: undefined as unknown,
  composerFocus: undefined as (() => void) | undefined,
  projects: [] as ReadonlyArray<Project>,
  faviconUrl: {},
  secondMachine: false,
  searchedMachines: [] as ReadonlyArray<string>,
  searchFailed: false,
  searchPending: false,
  retrySearch: vi.fn(),
}));
const setup = (deniedScope?: string, sourceControl?: unknown) => {
  scopes.denied = deniedScope;
  scopes.sourceControl = sourceControl;
  scopes.composerFocus = undefined;
  scopes.projects = [];
  scopes.secondMachine = false;
  scopes.searchFailed = false;
  scopes.searchPending = false;
  scopes.retrySearch.mockReset();
};
const githubAvailable = {
  versionControlSystems: [],
  sourceControlProviders: [
    {
      kind: "github",
      label: "GitHub",
      status: "available",
      version: { _tag: "None" },
      installHint: "Install GitHub CLI",
      detail: { _tag: "None" },
      auth: {
        status: "authenticated",
        account: { _tag: "Some", value: "demo" },
        host: { _tag: "None" },
        detail: { _tag: "None" },
      },
    },
  ],
};

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: (atom: unknown) =>
    atom === primaryServerKeybindingsAtom
      ? DEFAULT_RESOLVED_KEYBINDINGS
      : atom === waitingThreadsAtom
        ? NO_WAITING_THREADS
        : atom === scopes.faviconUrl
          ? null
          : [],
}));
vi.mock("../state/assets", async (original) => ({
  ...(await original<typeof import("../state/assets")>()),
  projectFaviconUrlAtom: () => scopes.faviconUrl,
}));
vi.mock("../composerHandleContext", async (original) => {
  const actual = await original<typeof import("../composerHandleContext")>();
  return {
    ...actual,
    useComposerHandleContext: () => {
      const ref = actual.useComposerHandleContext();
      return scopes.composerFocus ? { current: { focusAtEnd: scopes.composerFocus } } : ref;
    },
  };
});
vi.mock("../hooks/useTheme", () => ({
  useRenderedAppearance: () => "light",
  getRenderedAppearance: () => "light",
  subscribeRenderedAppearance: () => () => {},
  useTheme: () => ({ theme: "t3-chat", resolvedTheme: "light", appearanceMode: "light" }),
}));
vi.mock("../hooks/useCustomThemes", () => ({ useCustomThemes: () => [] }));
vi.mock("../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));
vi.mock("../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../hooks/useSettings")>()),
  useClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useUpdateEnvironmentSettings: () => () => undefined,
}));
vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    defaultPlace: () => ({ kind: "none" }),
    defaultPlaceLabel: () => null,
    startDefaultPlace: async () => false,
  }),
}));
vi.mock("../hooks/useNewProject", () => ({ useNewProject: () => async () => undefined }));
vi.mock("../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({
    activeDraftThread: null,
    activeThread: null,
    handleNewThread: async () => undefined,
  }),
  useNewThreadHandler: () => async () => undefined,
}));
vi.mock("../hooks/useOpenPanelPullRequestUrl", () => ({ useOpenPanelPullRequestUrl: () => null }));
vi.mock("../connection/useDesktopLocalBootstraps", () => ({ useDesktopLocalBootstraps: () => [] }));
vi.mock("../state/use-atom-command", () => ({
  // The add-project destination step starts a clone and follows its project id.
  useAtomCommand: () => async () => ({ _tag: "Success", value: { projectId: "project-cloned" } }),
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => async () => ({ _tag: "Success", value: undefined }),
}));
vi.mock("../state/environments", async (original) => ({
  ...(await original<typeof import("../state/environments")>()),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "local",
        label: "Local",
        connection: { phase: "connected" },
        entry: { target: { _tag: "PrimaryConnectionTarget" } },
        serverConfig: {
          environment: { platform: { os: "linux" }, capabilities: { projectCloneTracking: true } },
          settings: { addProjectBaseDirectory: "/workspace/" },
          newProjectsRoot: "/workspace/",
        },
      },
      ...(scopes.secondMachine
        ? [
            {
              environmentId: "second",
              label: "Second",
              connection: { phase: "connected" },
              entry: { target: { _tag: "RelayConnectionTarget" } },
            },
          ]
        : []),
    ],
  }),
  usePrimaryEnvironmentId: () => "local",
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  useProjects: () => scopes.projects,
  useThreadShells: () => [],
  useVisibleThreadShells: () => [],
  useHiddenThreadKeys: () => new Set(),
  useAnyEnvironmentHiding: () => false,
  useEnvironmentThreadRefs: () => [],
  useServerConfigs: () => new Map(),
  waitForProject: async () => undefined,
}));
vi.mock("../state/queries", async (original) => ({
  ...(await original<typeof import("../state/queries")>()),
  useThreadSearch: (environmentIds: ReadonlyArray<string>, query: string) => {
    scopes.searchedMachines = environmentIds;
    return {
      matches: [],
      query,
      isPending: scopes.searchPending,
      failed: scopes.searchFailed,
      retry: scopes.retrySearch,
    };
  },
}));
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  useEnvironmentScope: (_environmentId: unknown, scope: string) => scope !== scopes.denied,
  readEnvironmentScope: () => true,
}));
vi.mock("../state/filesystem", async (original) => ({
  ...(await original<typeof import("../state/filesystem")>()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../state/query", async (original) => ({
  ...(await original<typeof import("../state/query")>()),
  useEnvironmentQuery: () => ({ data: scopes.sourceControl, isLoading: false }),
}));
vi.mock("./settings/useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => [],
}));

it("opens conversation import from the command palette", async () => {
  await using screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette());
  await page.getByRole("combobox").fill("claude sessions");
  await page.getByText("Import conversations", { exact: true }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/welcome"));
  await expect.element(page.getByRole("combobox")).not.toBeInTheDocument();
});

// The real palette and Base UI input must agree that confirming composition is typing.
describe.each(["repository", "folder", "destination"] as const)("add-project %s", (step) => {
  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ])("keeps Enter in the input during composition: %j", async (composition) => {
    setup();
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await act(() => openCommandPalette({ open: "add-project" }));
    await page.getByText(step === "folder" ? "Local folder" : "Git URL", { exact: true }).click();
    const input = () => page.getByRole("combobox");
    if (step === "destination") {
      await input().fill("https://example.com/team/project.git");
      await userEvent.keyboard("{Enter}");
    }
    const value = step === "repository" ? "https://example.com/team/計画.git" : "/workspace/計画";
    await input().fill(value);
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...composition,
    });
    await act(() => input().element().dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    await expect.element(input()).toHaveValue(value);
    if (step === "repository") {
      await userEvent.keyboard("{Enter}");
      await expect.element(input()).toHaveValue("/workspace/計画");
    } else {
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByRole("combobox")).not.toBeInTheDocument();
    }
  });
});

it.each([
  { step: "folder", source: "Local folder", keys: "", description: /^(?!.*(Ctrl|⌘)).*Add.*Enter/ },
  {
    step: "highlighted folder",
    source: "Local folder",
    keys: "{ArrowDown}",
    description: /Add.*(Ctrl|⌘) Enter/,
  },
  { step: "repository", source: "Git URL", keys: "", description: /Continue.*Enter/ },
  { step: "new project", source: "New project", keys: "", description: /Create.*Enter/ },
  {
    step: "permission-blocked folder",
    source: "Local folder",
    keys: "",
    deniedScope: AuthOrchestrationOperateScope,
    description: "This connection cannot add projects.",
  },
  {
    step: "permission-blocked destination",
    source: "Git URL",
    keys: "https://example.com/team/project.git{Enter}",
    deniedScope: AuthSourceControlWriteScope,
    description: "This connection needs permission to write source control and add projects.",
  },
])(
  "tells screen readers how to submit the $step step",
  async ({ source, keys, deniedScope, description }) => {
    setup(deniedScope);
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await act(() => openCommandPalette({ open: "add-project" }));
    await page.getByText(source, { exact: true }).click();
    if (keys) await userEvent.keyboard(keys);
    await expect.element(page.getByRole("combobox")).toHaveAccessibleDescription(description);
  },
);

it("keeps the caret in place when an edit briefly makes the folder path not a path", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("Local folder", { exact: true }).click();
  const input = () => page.getByRole("combobox");
  await input().fill("/workspace/project");
  await userEvent.keyboard("{Home}{ArrowRight}{Backspace}");
  await expect.element(input()).toHaveValue("workspace/project");
  await userEvent.keyboard("/");
  await expect.element(input()).toHaveValue("/workspace/project");
  await userEvent.keyboard("w");
  await expect.element(input()).toHaveValue("/wworkspace/project");
});

it.each([
  { flow: "Git URL", value: "https://github.com/pingdotgg/t3code.git", submit: "Continue (Enter)" },
  { flow: "New project", value: "demo-tab-order", submit: /^Create \(/ },
])("moves focus from the $flow input to its enabled submit button on Tab", async (step) => {
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText(step.flow, { exact: true }).click();
  const input = page.getByRole("combobox");
  await input.fill(step.value);
  const submit = page.getByRole("button", { name: step.submit });
  await expect.element(submit).toBeEnabled();
  await userEvent.keyboard("{Tab}");
  await expect.element(submit).toHaveFocus();
});

it("opens the folder browser for a path typed as a new project's name", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("New project", { exact: true }).click();
  await page.getByRole("combobox").fill("/workspace/project");
  await expect.element(page.getByText(/^This is a folder path/)).toBeVisible();
  expect(page.getByText(/^Creates /).elements()).toEqual([]);
  // Neither the button nor the footer still promises to create a project.
  expect(page.getByText("Create", { exact: true }).elements()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  // The folder step takes over with the path, and its own button adds or creates the folder.
  await expect.element(page.getByRole("button", { name: /Add \(/ })).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveValue("/workspace/project");
  expect(page.getByText(/^This is a folder path/).elements()).toEqual([]);
});

it("tells screen readers whether a new project will be published", async () => {
  setup(undefined, githubAvailable);
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => openCommandPalette({ open: "add-project" }));
  await page.getByText("New project", { exact: true }).click();
  await page.getByRole("combobox").fill("demo-project");
  const option = page.getByRole("option", { name: /Create private repository/ });
  await expect.element(option).toHaveAttribute("aria-checked", "false");
  await option.click();
  await expect.element(option).toHaveAttribute("aria-checked", "true");
});

it("switches between this machine and all machines from the keyboard", async () => {
  setup();
  scopes.secondMachine = true;
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "search" }));
  await page.getByRole("combobox").fill("zzq");
  const machines = page.getByRole("button", { name: /^(Current machine|All connected machines)/ });
  await expect.element(machines).toHaveAttribute("aria-pressed", "false");
  await vi.waitFor(() => expect(scopes.searchedMachines).toEqual(["local"]));
  await userEvent.keyboard("{Alt>}m{/Alt}");
  await expect.element(machines).toHaveAttribute("aria-pressed", "true");
  await vi.waitFor(() => expect(scopes.searchedMachines).toEqual(["local", "second"]));
  // The key belongs to the switch, so nothing is typed and typing can go on.
  await expect.element(page.getByRole("combobox")).toHaveValue("zzq");
  await expect.element(page.getByRole("combobox")).toHaveFocus();
});

it.each(["search", "command"] as const)(
  "offers a failed message search again from the keyboard in the %s dialog",
  async (mode) => {
    setup();
    scopes.searchFailed = true;
    scopes.retrySearch.mockImplementation(() => {
      scopes.searchFailed = false;
    });
    await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
    await act(() =>
      mode === "search"
        ? dispatchCommandPalette({ _tag: "ToggleMode", mode: "search" })
        : openCommandPalette(),
    );
    const input = page.getByRole("combobox");
    await input.fill("zzqx");
    const retry = page.getByRole("option", { name: "Could not search all messages. Retry" });
    await expect.element(retry).toBeVisible();
    // Enter retries here, so the footer must not promise to open a thread.
    await expect.element(page.getByText("Open thread")).not.toBeInTheDocument();
    await expect.element(page.getByText(/^No match/)).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(scopes.retrySearch).toHaveBeenCalledOnce();

    await input.fill("zzqxx");
    await expect.element(retry).not.toBeInTheDocument();
    await expect.element(page.getByText(/^No match/)).toBeVisible();
  },
);

it("says that messages need three letters while titles match from the first", async () => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "search" }));
  const hint = page.getByText("Messages are searched from three letters on.");
  await expect.element(hint).not.toBeInTheDocument();
  await page.getByRole("combobox").fill("zz");
  await expect.element(hint).toBeVisible();
  await expect.element(page.getByText("No matching titles.")).toBeVisible();
  await page.getByRole("combobox").fill("zzq");
  await expect.element(hint).not.toBeInTheDocument();
  await expect.element(page.getByText("No matches.")).toBeVisible();
});

it.each([
  { tab: "Threads", key: "1" },
  { tab: "Projects", key: "2" },
])("takes the words of an empty $tab search to the commands with Enter", async ({ tab, key }) => {
  setup();
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "search" }));
  await expect.element(page.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard(`{Control>}${key}{/Control}`);
  await expect
    .element(page.getByRole("tab", { name: tab, exact: true }))
    .toHaveAttribute("aria-selected", "true");
  const line = page.getByRole("option", { name: /^Look for/ });
  await expect.element(page.getByText("No matches.")).toBeVisible();
  await expect.element(line).not.toBeInTheDocument();

  await page.getByRole("combobox").fill("add project");
  await expect.element(line).toHaveTextContent('Look for "add project" in commands');
  await expect.element(page.getByText("No matches.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("dialog", { name: "Command palette", exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveValue("add project");
  await expect.element(page.getByRole("combobox")).toHaveFocus();
  await expect.element(page.getByRole("option", { name: "Add project" })).toBeVisible();
});

it("offers the commands below the other messages, and not while a search runs", async () => {
  setup();
  scopes.searchPending = true;
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "search" }));
  const input = page.getByRole("combobox");
  const line = page.getByRole("option", { name: /^Look for/ });
  await input.fill("zzqx");
  await expect.element(page.getByText("Searching thread messages…")).toBeVisible();
  await expect.element(line).not.toBeInTheDocument();

  scopes.searchPending = false;
  await input.fill("zz");
  await expect.element(line).toBeVisible();
  const hint = page.getByText("Messages are searched from three letters on.").element();
  expect(hint.compareDocumentPosition(line.element())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

  scopes.searchFailed = true;
  await input.fill("zzqxx");
  await expect
    .element(page.getByRole("option").first())
    .toHaveTextContent("Could not search all messages. Retry");
  await expect
    .element(page.getByRole("option").nth(1))
    .toHaveTextContent('Look for "zzqxx" in commands');
});

it("keeps the query across search tabs and restores input focus", async () => {
  setup();
  scopes.projects = Array.from({ length: 11 }, (_, index) => ({
    id: ProjectId.make(`project-${index}`),
    environmentId: EnvironmentId.make("local"),
    title: `Project ${index}`,
    workspaceRoot: `/workspace/${index}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  }));
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "search" }));
  await page.getByRole("combobox").fill("token refresh");
  await userEvent.keyboard("{Tab}");
  await expect
    .element(page.getByRole("tab", { name: "Projects", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByRole("combobox")).toHaveValue("token refresh");
  await expect.element(page.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect
    .element(page.getByRole("tab", { name: "Files", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByRole("combobox")).toHaveValue("token refresh");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect
    .element(page.getByRole("tab", { name: "Projects", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await page.getByRole("combobox").fill("");
  // Tab switches tabs here, so the arrow keys have to reach the rest of a long list.
  const eleventh = page.getByRole("option", { name: /Project 9/ });
  await expect.element(page.getByRole("option", { name: /Project 8/ })).toBeVisible();
  await expect.element(eleventh).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowUp}");
  await expect
    .element(page.getByRole("option", { name: "Show more" }))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{Enter}");
  await expect.element(eleventh).toBeVisible();
  await expect.element(page.getByRole("combobox")).toHaveFocus();
  await userEvent.keyboard("{Control>}3{/Control}");
  await expect
    .element(page.getByRole("tab", { name: "Files", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Escape}");
  await expect
    .element(page.getByRole("dialog", { name: "Search", exact: true }))
    .not.toBeInTheDocument();
});

it("returns focus to the terminal after dismissing search or commands", async () => {
  setup();
  scopes.composerFocus = () => {
    document.querySelector<HTMLButtonElement>("[data-composer-fixture]")?.focus();
  };
  await using _screen = await render(
    <CommandPalette>
      <div data-terminal-owner>
        <textarea aria-label="Terminal input" />
      </div>
      <button data-composer-fixture>Composer</button>
    </CommandPalette>,
  );
  const terminal = page.getByRole("textbox", { name: "Terminal input" });
  for (const mode of ["search", "command"] as const) {
    await terminal.click();
    await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode }));
    await expect.element(page.getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(terminal).toHaveFocus();
  }
});
