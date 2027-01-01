import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  type Group,
  GroupId,
  type GroupProjection,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2GetOlderSettledThreadsInput,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadLaunchInput,
  type Profile,
  ProfileId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  ThreadId,
  type ThreadNotesGetInput,
  WS_METHODS,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { openCommandPalette } from "~/commandPaletteBus";
import { AppRoot } from "~/AppRoot";
import { EnvironmentNotes } from "~/components/notes/EnvironmentNotes";
import { ThreadPicker } from "~/components/ThreadPicker";
import { GroupNameDialog } from "~/components/sidebar/GroupNameDialog";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { groupEnvironment } from "~/state/groups";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  answerStream,
  ENVIRONMENT_ID,
  type FakeDriver,
  type FakeThread,
  installFakeEnvironment,
  CODEX_PROVIDER,
  dispatchedCommands,
  setFakeProviders,
  setFakeServerSettings,
  shellOf,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { canUseComputer } from "./otherComputers";
import { askToCross, homeForNew, homeOn, openProfile, useCrossing } from "./profiles";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const personal = ProfileId.make("personal");
const PROFILES: ReadonlyArray<Profile> = [
  { id: ProfileId.make("work"), name: "Work", symbol: "briefcase", color: "indigo", first: true },
  { id: personal, name: "Personal", symbol: "home", color: "emerald", first: false },
];

const thread = (id: string, title: string, shell: FakeThread["shell"] = {}): FakeThread => ({
  ...threadWithHistory(id, 1),
  title,
  shell,
});

const NO_GROUPS: GroupProjection = { sequence: 1, groups: [], memberships: [] };

async function mount(
  stack: AsyncDisposableStack,
  options: {
    readonly profiles?: ReadonlyArray<Profile>;
    readonly open?: Profile;
    readonly path?: string;
    /** False for a server from before profiles. */
    readonly capability?: false;
    readonly olderSettled?: OrchestrationV2ShellSnapshot["olderSettled"];
    readonly groups?: GroupProjection;
  } = {},
) {
  await page.viewport(1440, 900);
  const created = vi.fn();
  openProfile(options.open ?? PROFILES[0]!, null);
  stack.defer(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  stack.use(
    installFakeEnvironment(
      [
        thread("checkout", "Shorten the checkout"),
        thread("delivery", "Show delivery dates"),
        thread("trip", "Plan the train trip", { homeProfileId: personal }),
        thread("recipes", "Scale recipes", { homeProfileId: personal }),
        thread("frame", "Photo frame repeats", {
          homeProfileId: personal,
          shownInProfileIds: [ProfileId.make("work")],
        }),
      ],
      {
        acceptCommands: true,
        scopes: [...AuthStandardClientScopes],
        ...(options.capability === false ? {} : { profiles: options.profiles ?? PROFILES }),
        ...(options.olderSettled ? { olderSettled: options.olderSettled } : {}),
        groups: {
          snapshot: options.groups ?? NO_GROUPS,
          importGroups: () => NO_GROUPS,
          dispatch: ({ commands }) => {
            created(commands);
            return NO_GROUPS;
          },
        },
      },
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [options.path ?? `/${ENVIRONMENT_ID}/checkout`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const listed = () =>
    [...document.querySelectorAll("li[data-thread-item]")]
      .map((row) =>
        ["Shorten", "Show delivery", "Plan the train", "Scale", "Photo frame"].find((title) =>
          row.textContent?.includes(title),
        ),
      )
      .toSorted();
  const go = (id: string) =>
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: id },
    });
  const at = () => router.state.location.pathname.split("/").at(-1);
  await expect.poll(() => listed().length, { timeout: 10_000 }).toBeGreaterThan(0);
  return { router, listed, go, at, created, row: page.getByRole("group", { name: "Profiles" }) };
}

const IN_WORK = ["Photo frame", "Shorten", "Show delivery"];
const IN_PERSONAL = ["Photo frame", "Plan the train", "Scale"];

it("shows each profile its own threads and its visitors, and comes back to the last one", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, go, at, row } = await mount(stack);
  await expect.poll(listed).toEqual(IN_WORK);
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(listed).toEqual(IN_PERSONAL);
  go("recipes");
  await expect.poll(at).toBe("recipes");
  await userEvent.keyboard("{Control>}{Alt>}1{/Alt}{/Control}");
  await expect.poll(at).toBe("checkout");
  await expect.poll(listed).toEqual(IN_WORK);
  await userEvent.keyboard("{Control>}{Alt>}n{/Alt}{/Control}");
  await expect.poll(at).toBe("recipes");
  // Nothing asked: the user chose the profile.
  expect(page.getByRole("alertdialog").query()).toBeNull();
});

it("asks before a thread of another profile opens, and offers the way back", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, go, at, router } = await mount(stack);
  await expect.poll(listed).toEqual(IN_WORK);
  const dialog = page.getByRole("alertdialog", { name: "This thread is in Personal" });
  go("trip");
  await expect.element(dialog.getByText("Plan the train trip")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Switch to Personal" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => dialog.query()).toBeNull();
  expect(at()).toBe("checkout");
  expect(listed()).toEqual(IN_WORK);

  go("trip");
  await dialog.getByRole("button", { name: "Switch to Personal" }).click();
  await expect.poll(at).toBe("trip");
  await expect.poll(listed).toEqual(IN_PERSONAL);
  await page.getByRole("button", { name: "Back to Work" }).click();
  await expect.poll(at).toBe("checkout");
  await expect.poll(listed).toEqual(IN_WORK);
  // The user's own steps back and forth need no question.
  router.history.back();
  await expect.poll(at).toBe("trip");
  await expect.poll(listed).toEqual(IN_PERSONAL);
  expect(dialog.query()).toBeNull();
  // A visiting thread is at hand in both.
  go("frame");
  await expect.poll(at).toBe("frame");
  expect(listed()).toEqual(IN_PERSONAL);
});

it("asks for a thread that the app has not loaded, too", async () => {
  await using stack = new AsyncDisposableStack();
  const archived = ThreadId.make("archived-trip");
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata, () =>
      Effect.succeed({
        [archived]: { title: "Last year's trip", projectId: null, homeProfileId: personal },
      }),
    ),
  );
  const { listed, go, at } = await mount(stack);
  const dialog = page.getByRole("alertdialog", { name: "This thread is in Personal" });
  go(archived);
  await expect.element(dialog.getByText("Last year's trip")).toBeVisible();
  await dialog.getByRole("button", { name: "Stay in Work" }).click();
  await expect.poll(() => dialog.query()).toBeNull();
  expect(at()).toBe("checkout");
  go(archived);
  await dialog.getByRole("button", { name: "Switch to Personal" }).click();
  await expect.poll(at).toBe(archived);
  await expect.poll(listed).toEqual(IN_PERSONAL);
});

it("lets a newer step win over a link that still looks its thread up", async () => {
  await using stack = new AsyncDisposableStack();
  const archived = ThreadId.make("slow-trip");
  const lookups: Array<Deferred.Deferred<void>> = [];
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata, () => {
      const answer = Deferred.makeUnsafe<void>();
      lookups.push(answer);
      return Effect.as(Deferred.await(answer), {
        [archived]: { title: "Slow trip", projectId: null, homeProfileId: personal },
      });
    }),
  );
  const { go, at } = await mount(stack);
  const dialog = page.getByRole("alertdialog", { name: "This thread is in Personal" });
  const asked = vi.fn();
  stack.defer(useCrossing.subscribe(({ asking }) => asking && asked()));
  go(archived);
  await expect.poll(() => lookups.length).toBe(1);
  go("delivery");
  await expect.poll(at).toBe("delivery");
  Deferred.doneUnsafe(lookups[0]!, Effect.void);
  // The same way again looks it up again. Had the old one gone on, it would have asked by now.
  go(archived);
  await expect.poll(() => lookups.length).toBe(2);
  expect(asked).not.toHaveBeenCalled();
  Deferred.doneUnsafe(lookups[1]!, Effect.void);
  await expect.element(dialog.getByText("Slow trip")).toBeVisible();
  expect(asked).toHaveBeenCalledTimes(1);
  expect(at()).toBe("delivery");

  // A second question about the same thread answers the first instead of forgetting it.
  const target = { environmentId: ENVIRONMENT_ID, threadId: archived };
  const [first, second] = [askToCross(target), askToCross(target)];
  await expect(first).resolves.toBe(false);
  await dialog.getByRole("button", { name: "Stay in Work" }).click();
  await expect(second).resolves.toBe(false);
  expect(at()).toBe("delivery");
});

it("switches where the browser refuses its storage", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, go, at, row } = await mount(stack);
  const refuse = () => {
    throw new DOMException("Refused", "SecurityError");
  };
  const { getItem, setItem, removeItem } = Storage.prototype;
  const ofProfiles = (key: string) => key.includes("profile");
  stack.use(
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
      return ofProfiles(key) ? refuse() : getItem.call(this, key);
    }),
  );
  stack.use(
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      return ofProfiles(key) ? refuse() : setItem.call(this, key, value);
    }),
  );
  stack.use(
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key) {
      return ofProfiles(key) ? refuse() : removeItem.call(this, key);
    }),
  );
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(listed).toEqual(IN_PERSONAL);
  go("recipes");
  await expect.poll(at).toBe("recipes");
  await row.getByRole("button", { name: "Work" }).click();
  await expect.poll(at).toBe("checkout");
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(at).toBe("recipes");
});

/** Starts a thread in the project, and gives its draft. */
async function startDraft(at: () => string | undefined, before?: string) {
  await page.getByRole("button", { name: "New thread in render" }).first().click();
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect
    .poll(() => at() !== before && useComposerDraftStore.getState().getDraftSession(draftAt(at)))
    .toBeTruthy();
  return draftAt(at);
}
const draftAt = (at: () => string | undefined) => DraftId.make(at() ?? "");

async function mountForDrafts(stack: AsyncDisposableStack) {
  stack.defer(() => {
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  });
  const app = await mount(stack);
  // Else a new thread waits for a project file that no server is there to read.
  setFakeServerSettings({ defaultThreadEnvMode: "local" });
  return app;
}

it("sends a new thread to the open profile, and keeps another's draft for the project", async () => {
  await using stack = new AsyncDisposableStack();
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput) => {
        launches.push(input);
        return Effect.interrupt;
      },
    ),
  );
  const { listed, at, row } = await mountForDrafts(stack);
  // Empty, but prepared for a branch.
  const prepared = await startDraft(at);
  await act(() =>
    useComposerDraftStore.getState().setDraftThreadContext(prepared, { branch: "new-seats" }),
  );
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(listed).toEqual(IN_PERSONAL);
  await startDraft(at, prepared);
  expect(useComposerDraftStore.getState().getDraftSession(prepared)?.branch).toBe("new-seats");
  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("Book{Enter}");
  await expect.poll(() => launches.length).toBe(1);
  expect(launches[0]).toMatchObject({ homeProfileId: personal });
});

it("starts each thread with the permissions of the profile it goes to", async () => {
  await using stack = new AsyncDisposableStack();
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput) => {
        launches.push(input);
        return Effect.interrupt;
      },
    ),
  );
  const { listed, at, row } = await mountForDrafts(stack);
  await act(() =>
    setFakeServerSettings(
      { defaultRuntimeMode: "approval-required" },
      { [personal]: { defaultRuntimeMode: "auto-accept-edits", defaultThreadEnvMode: "local" } },
    ),
  );
  const editor = page.getByTestId("composer-editor");
  const inWork = await startDraft(at);
  await userEvent.click(editor);
  await userEvent.keyboard("Fix the seats");

  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(listed).toEqual(IN_PERSONAL);
  await startDraft(at, inWork);
  await userEvent.click(editor);
  await userEvent.keyboard("Book the train{Enter}");
  await expect.poll(() => launches.length).toBe(1);
  expect(launches[0]).toMatchObject({
    homeProfileId: personal,
    runtimeMode: "auto-accept-edits",
  });

  // The one from before the switch keeps those of Work.
  await row.getByRole("button", { name: "Work" }).click();
  await expect.poll(at).toBe(inWork);
  await expect.element(editor).toHaveTextContent("Fix the seats");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => launches.length).toBe(2);
  expect(launches[1]!.homeProfileId).toBe("work");
  expect(launches[1]).toMatchObject({ runtimeMode: "approval-required" });
});

it("says so when a thread's profile no longer offers its sign-in, and what takes over", async () => {
  await using stack = new AsyncDisposableStack();
  const { go, at } = await mount(stack);
  // Two accounts that can go on with each other's conversations.
  const continuation = { groupKey: "codex" };
  const withhold = (...ids: ReadonlyArray<string>) =>
    act(() =>
      setFakeServerSettings(
        {},
        {
          [personal]: {
            withheldProviderInstances: ids.map((id) => ProviderInstanceId.make(id)),
            providerInstances: {
              [ProviderInstanceId.make("codex_own")]: { driver: ProviderDriverKind.make("codex") },
            },
          },
        },
      ),
    );
  await act(() =>
    setFakeProviders([
      { ...CODEX_PROVIDER, continuation },
      { ...CODEX_PROVIDER, instanceId: "codex_own", displayName: "Codex at home", continuation },
    ]),
  );
  await withhold("codex");
  // A thread of Work keeps it, and one of Personal that visits Work follows Personal.
  const composer = page.getByTestId("composer-editor");
  await expect.element(composer).toBeVisible();
  const shown = () => document.body.textContent;
  expect(shown()).not.toContain("no longer offers");
  go("frame");
  await expect.poll(at).toBe("frame");
  await expect.poll(shown).toContain("Personal no longer offers Codex");
  expect(shown()).toContain("Your next message goes to Codex at home.");
  await withhold("codex", "codex_own");
  await expect.poll(shown).toContain("Choose another model to go on");
  // Send goes where the sentence said, though the window shows Work, which offers the other one.
  await withhold("codex");
  await expect.poll(shown).toContain("Your next message goes to Codex at home.");
  await userEvent.click(composer);
  await userEvent.keyboard("Repeat the frame{Enter}");
  const sent = () => dispatchedCommands().find((command) => command.type === "message.dispatch");
  await expect.poll(sent).toBeDefined();
  expect(sent()).toMatchObject({ modelSelection: { instanceId: "codex_own" } });
});

it("keeps a draft in the profile it was started in", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, at, row } = await mountForDrafts(stack);
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(listed).toEqual(IN_PERSONAL);
  const draft = await startDraft(at);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Book the train");
  const draftRow = page.getByTestId("sidebar-draft-row").filter({ hasText: "Book the train" });
  await row.getByRole("button", { name: "Work" }).click();
  await expect.poll(listed).toEqual(IN_WORK);
  await expect.poll(() => draftRow.elements().length).toBe(0);
  // Back where the user was, still writing.
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(at).toBe(draft);
  await expect.element(editor).toHaveTextContent("Book the train");
});

it("counts and loads the older settled threads of the open profile alone", async () => {
  await using stack = new AsyncDisposableStack();
  const old = [
    thread("old-checkout", "Old checkout", { settledOverride: "settled" }),
    thread("old-trip", "Old trip", { settledOverride: "settled", homeProfileId: personal }),
  ].map(shellOf);
  const settled = old.map((row) => ({ ...row, settledAt: row.createdAt }));
  const { projectId } = settled[0]!;
  const counted = {
    counts: [{ projectId, count: 2 }],
    countsByHome: [
      { projectId, count: 1 },
      { projectId, homeProfileId: personal, count: 1 },
    ],
  };
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
      ({ profileId, limit }: OrchestrationV2GetOlderSettledThreadsInput) =>
        Effect.succeed({
          snapshotSequence: 1,
          threads: settled
            .filter((row) => (row.homeProfileId ?? PROFILES[0]!.id) === profileId)
            .slice(0, limit),
          ...counted,
        }),
    ),
  );
  const { row } = await mount(stack, {
    olderSettled: {
      before: "2100-01-01T00:00:00.000Z",
      asOfSequence: 1,
      ...counted,
    },
  });
  const shelf = page.getByRole("button", { name: /^Settled/ });
  await expect.element(shelf).toHaveTextContent("Settled1");
  await shelf.click();
  await expect.element(page.getByText("Old checkout")).toBeVisible();
  expect(page.getByText("Old trip").query()).toBeNull();
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.element(shelf).toHaveTextContent("Settled1");
  // Each profile remembers for itself what is open, also before it has settings of its own.
  await expect.element(shelf).toHaveAttribute("aria-expanded", "false");
  await shelf.click();
  await expect.element(page.getByText("Old trip")).toBeVisible();
  // The list fades the old row out.
  await expect.poll(() => page.getByText("Old checkout").query()).toBeNull();
});

it.each([
  { profiles: PROFILES, listed: true },
  { profiles: [], listed: false },
])("lists its shortcuts in Settings only with several profiles: $listed", async (example) => {
  await using stack = new AsyncDisposableStack();
  const { router } = await mount(stack, { profiles: example.profiles });
  await router.navigate({ to: "/settings/keybindings" });
  await expect.element(page.getByText("Next Thread That Needs You").first()).toBeVisible();
  expect(page.getByText("Next Profile").query() !== null).toBe(example.listed);
});

it("makes arcs only on this computer in every profile but the first", async () => {
  await using stack = new AsyncDisposableStack();
  const { created } = await mount(stack, {
    open: PROFILES[1]!,
    path: `/${ENVIRONMENT_ID}/trip`,
  });
  const project = {
    environmentId: EnvironmentId.make("other-computer"),
    projectId: ProjectId.make("cookbook"),
  };
  // The user may change arcs there, so only the profile stands in the way.
  stack.use(vi.spyOn(groupEnvironment.dispatch, "permissionAtom").mockReturnValue(Atom.make(true)));
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <GroupNameDialog target={{ kind: "initiative", project }} onClose={() => {}} />
      </AppAtomRegistryProvider>,
      { router: false },
    ),
  );
  const dialog = page.getByRole("dialog", { name: "New arc" });
  await expect.element(dialog.getByText("Only in Work for now")).toBeVisible();
  await dialog.getByRole("textbox", { name: "Arc name" }).fill("Cookbook");
  await expect.element(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
  expect(created).not.toHaveBeenCalled();
  // Automations and chats ask the same rule.
  expect(canUseComputer(project.environmentId)).toBe(false);
  expect(canUseComputer(ENVIRONMENT_ID)).toBe(true);
});

async function chooseInPalette(option: string) {
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill(option);
  // Its name ends with its shortcut.
  await palette
    .getByRole("option", { name: new RegExp(`^${option}`) })
    .first()
    .click();
}

it.each([
  { open: PROFILES[0]!, thread: "checkout", home: { homeProfileId: PROFILES[0]!.id } },
  { open: PROFILES[1]!, thread: "trip", home: { homeProfileId: personal } },
])("puts a new arc into the open profile: $open.name", async ({ open, thread, home }) => {
  await using stack = new AsyncDisposableStack();
  const { created } = await mount(stack, { open, path: `/${ENVIRONMENT_ID}/${thread}` });
  await chooseInPalette("New arc");
  await page.getByRole("textbox", { name: "Arc name" }).fill("Cookbook");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => created.mock.calls.length).toBe(1);
  const { name, homeProfileId } = created.mock.lastCall![0][0];
  expect({ name, homeProfileId }).toEqual({ name: "Cookbook", ...home });
  expect(homeForNew(ENVIRONMENT_ID)).toEqual(home);
  // A draft of Work is Work's, also when it is sent while Personal is open, so it says so.
  expect(homeOn(ENVIRONMENT_ID, undefined)).toEqual({ homeProfileId: PROFILES[0]!.id });
  // Another computer knows none of this one's profiles.
  expect(homeForNew(EnvironmentId.make("other-computer"))).toEqual({});
});

it("shows the open profile's Notes page in the drop-down", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(
    answerRpc(WS_METHODS.threadNotesGet, ({ profileId }: ThreadNotesGetInput) =>
      Effect.succeed({
        threadId: null,
        ...(profileId === undefined ? {} : { profileId }),
        path: "/notes/Notes.md",
        text: `page of ${profileId ?? "the first"}`,
        revision: "1",
        includeThreadId: false,
        resumeCommand: null,
        resumeExplanation: "",
      }),
    ),
  );
  const { row } = await mount(stack);
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <EnvironmentNotes />
      </AppAtomRegistryProvider>,
    ),
  );
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  await expect.element(notes).toHaveValue("page of the first");
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.element(notes).toHaveValue("page of personal");
});

/** Resolves once keys reach the search field, which gets the focus after its results can show. */
async function openSearch(query: string) {
  await act(() => openCommandPalette({ query }));
  await expect.element(page.getByRole("dialog").getByRole("combobox")).toHaveFocus();
}

it("finds the shortcuts for profiles while there are several", async () => {
  await using stack = new AsyncDisposableStack();
  await mount(stack);
  await act(() => openCommandPalette());
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill("next profile");
  await expect.element(palette.getByRole("option", { name: /^Next Profile/ })).toBeVisible();
});

it("keeps the hits of another profile closed in the search, until they are opened", async () => {
  await using stack = new AsyncDisposableStack();
  const asked: Array<ProfileId | undefined> = [];
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.searchThreads,
      ({ profileId }: OrchestrationV2SearchThreadsInput) => {
        asked.push(profileId);
        return Effect.succeed({ matches: [] });
      },
    ),
  );
  const { at } = await mount(stack);
  await openSearch("train");
  const search = page.getByRole("dialog");
  const line = search.getByRole("option", { name: "1 in Personal" });
  const trip = search.getByText("Plan the train trip");
  await expect.element(line).toBeVisible();
  await expect.element(search.getByText("Nothing in Work")).toBeVisible();
  expect(trip.query()).toBeNull();
  await expect.poll(() => asked).toContain(PROFILES[0]!.id);
  // The line is the first row, so Enter opens it in place, and the arrows go on into it.
  await userEvent.keyboard("{Enter}");
  await expect.element(trip).toBeVisible();
  // Typing on closes it again.
  await userEvent.keyboard(" t");
  await expect.element(line).toBeVisible();
  await expect.poll(() => trip.query()).toBeNull();
  await userEvent.keyboard("{Enter}");
  await expect.element(trip).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  const dialog = page.getByRole("alertdialog", { name: "This thread is in Personal" });
  await dialog.getByRole("button", { name: "Switch to Personal" }).click();
  await expect.poll(at).toBe("trip");
});

const messageHits = (...ids: ReadonlyArray<string>) => ({
  matches: ids.map((id) => ({
    threadId: ThreadId.make(id),
    projectId: ProjectId.make("render"),
    source: "user" as const,
    snippet: "The harbor",
    messageCreatedAt: null,
  })),
});

/** The open profile's hits come at once, those of the others when the test says so. */
function answerOthersLater(
  stack: AsyncDisposableStack,
  isLate: (query: string) => boolean = () => true,
) {
  const late = Deferred.makeUnsafe<void>();
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.searchThreads,
      ({ query, elsewhere }: OrchestrationV2SearchThreadsInput) =>
        !isLate(query)
          ? Effect.succeed(elsewhere ? messageHits("recipes") : messageHits("delivery"))
          : elsewhere
            ? Effect.as(Deferred.await(late), messageHits("recipes", "trip"))
            : Effect.succeed(messageHits("checkout")),
    ),
  );
  return () => Deferred.doneUnsafe(late, Effect.void);
}

it("keeps counting another profile's hits while the new ones are looked up", async () => {
  await using stack = new AsyncDisposableStack();
  const answer = answerOthersLater(stack, (query) => query !== "harbor");
  await mount(stack);
  await openSearch("harbor");
  const search = page.getByRole("dialog");
  await expect.element(search.getByText("Show delivery dates")).toBeVisible();
  await expect.element(search.getByRole("option", { name: "1 in Personal" })).toBeVisible();
  await userEvent.keyboard("s");
  await expect.element(search.getByText("Shorten the checkout")).toBeVisible();
  expect(search.getByRole("option", { name: "1 in Personal" }).query()).not.toBeNull();
  answer();
  await expect.element(search.getByRole("option", { name: "2 in Personal" })).toBeVisible();
});

// "recipes" is also in a title, which alone would count one.
it.each(["window", "thread list"])(
  "counts another profile's hits in the %s only once all are in",
  async (place) => {
    await using stack = new AsyncDisposableStack();
    const answer = answerOthersLater(stack);
    await mount(stack);
    const results =
      place === "window"
        ? page.getByRole("dialog")
        : page.getByRole("listbox", { name: "Thread search results" });
    if (place === "window") await openSearch("recipes");
    else await page.getByRole("combobox", { name: "Search threads" }).fill("recipes");
    await expect.element(results.getByText("Shorten the checkout")).toBeVisible();
    expect(results.getByRole("option", { name: /in Personal/ }).query()).toBeNull();
    const looking = results.getByText("Looking in Personal…");
    await expect.element(looking).toBeVisible();
    // Nothing to open yet, so a click must not open the hits once they come.
    await act(() => (looking.element() as HTMLElement).click());
    answer();
    await expect.element(results.getByRole("option", { name: "2 in Personal" })).toBeVisible();
    expect(results.getByText("Plan the train trip").query()).toBeNull();
  },
);

it("keeps the hits of another profile closed in the thread list's search", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(
    answerRpc(ORCHESTRATION_V2_WS_METHODS.searchThreads, () => Effect.succeed({ matches: [] })),
  );
  const { listed, at } = await mount(stack);
  await expect.poll(listed).toEqual(IN_WORK);
  const field = page.getByRole("combobox", { name: "Search threads" });
  await field.fill("the");
  const results = page.getByRole("listbox", { name: "Thread search results" });
  const line = results.getByRole("option", { name: "1 in Personal" });
  await expect.element(line).toBeVisible();
  await expect.element(results.getByText("Shorten the checkout")).toBeVisible();
  const trip = results.getByText("Plan the train trip");
  expect(trip.query()).toBeNull();
  await userEvent.click(field);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(trip).toBeVisible();
  await field.fill("train");
  await expect.element(results.getByText("Nothing in Work")).toBeVisible();
  expect(trip.query()).toBeNull();
  await line.click();
  await expect.element(trip).toBeVisible();
  // The field still has the keys.
  await userEvent.keyboard("{ArrowDown}{Enter}");
  const dialog = page.getByRole("alertdialog", { name: "This thread is in Personal" });
  await dialog.getByRole("button", { name: "Switch to Personal" }).click();
  await expect.poll(at).toBe("trip");
});

it("offers only the open profile's threads and visitors to pick from", async () => {
  await using stack = new AsyncDisposableStack();
  const { row } = await mount(stack);
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <section aria-label="Picker">
          <ThreadPicker environmentId={ENVIRONMENT_ID} onSelect={() => {}} />
        </section>
      </AppAtomRegistryProvider>,
      { router: false },
    ),
  );
  const picker = page.getByRole("region", { name: "Picker" });
  await expect.element(picker.getByText("Shorten the checkout")).toBeVisible();
  expect(picker.getByText("Plan the train trip").query()).toBeNull();
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.element(picker.getByText("Plan the train trip")).toBeVisible();
  await expect.element(picker.getByText("Photo frame repeats")).toBeVisible();
  expect(picker.getByText("Shorten the checkout").query()).toBeNull();
});

it("offers a visiting thread the threads of its own home", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, go, at } = await mount(stack, { path: `/${ENVIRONMENT_ID}/frame` });
  await expect.poll(listed).toEqual(IN_WORK);
  const menu = page.getByRole("listbox", { name: "Files and folders" });
  const mention = async () => {
    await page.getByTestId("composer-editor").click();
    await userEvent.keyboard("@the");
  };
  await mention();
  await expect.element(menu.getByText("Plan the train trip")).toBeVisible();
  expect(menu.getByText("Shorten the checkout").query()).toBeNull();
  // The agent of a thread at home here gets this profile's threads.
  go("delivery");
  await expect.poll(at).toBe("delivery");
  await mention();
  await expect.element(menu.getByText("Shorten the checkout")).toBeVisible();
  expect(menu.getByText("Plan the train trip").query()).toBeNull();
  // The destination of a thread's summary follows the same rule.
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <section aria-label="Picker">
          <ThreadPicker
            environmentId={ENVIRONMENT_ID}
            forThreadId={ThreadId.make("frame")}
            onSelect={() => {}}
          />
        </section>
      </AppAtomRegistryProvider>,
      { router: false },
    ),
  );
  const picker = page.getByRole("region", { name: "Picker" });
  await expect.element(picker.getByText("Plan the train trip")).toBeVisible();
  expect(picker.getByText("Shorten the checkout").query()).toBeNull();
  expect(picker.getByText("Photo frame repeats").query()).toBeNull();
});

it("keeps a pull request's threads of another profile closed", async () => {
  await using stack = new AsyncDisposableStack();
  await mount(stack);
  const projectId = ProjectId.make("render");
  await act(() =>
    openCommandPalette({
      query: "#12",
      linkedThreads: {
        environmentId: ENVIRONMENT_ID,
        threads: [
          {
            projectId,
            id: ThreadId.make("delivery"),
            title: "Show delivery dates",
            archivedAt: null,
          },
          { projectId, id: ThreadId.make("trip"), title: "Plan the train trip", archivedAt: null },
        ],
      },
    }),
  );
  const palette = page.getByTestId("command-palette");
  await expect.element(palette.getByText("Show delivery dates")).toBeVisible();
  const line = palette.getByRole("option", { name: "1 in Personal" });
  await expect.element(line).toBeVisible();
  expect(palette.getByText("Plan the train trip").query()).toBeNull();
  await line.click();
  await expect.element(palette.getByText("Plan the train trip")).toBeVisible();
});

it("marks no hits in the search while there is one profile", async () => {
  await using stack = new AsyncDisposableStack();
  await mount(stack, { profiles: [] });
  await openSearch("train");
  const search = page.getByRole("dialog");
  await expect.element(search.getByText("Plan the train trip")).toBeVisible();
  expect(search.getByText(/ in /).query()).toBeNull();
});

it("lists only the open profile's arcs in the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const at = "2026-01-01T00:00:00.000Z";
  const arc = (name: string, order: number): Group => ({
    id: GroupId.make(`00000000-0000-4000-8000-00000000000${order}`),
    name,
    homeProject: { environmentId: ENVIRONMENT_ID, projectId: ProjectId.make("render") },
    parentId: null,
    kind: "initiative",
    notes: "",
    notesEditedAt: null,
    order,
    status: "active",
    statusChangedAt: null,
    leadThread: null,
    briefRef: null,
    trackerLinks: [],
    createdAt: at,
    updatedAt: at,
  });
  await mount(stack, {
    groups: {
      sequence: 1,
      groups: [arc("Faster checkout", 1), { ...arc("Summer trip", 2), homeProfileId: personal }],
      memberships: [],
    },
  });
  await chooseInPalette("Arcs");
  const palette = page.getByTestId("command-palette");
  await expect.element(palette.getByText("Faster checkout")).toBeVisible();
  expect(palette.getByText("Summer trip").query()).toBeNull();
});

it("switches from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, row } = await mount(stack);
  await chooseInPalette("Switch to Personal");
  await expect.poll(listed).toEqual(IN_PERSONAL);
  await chooseInPalette("Switch to the next profile");
  await expect
    .element(row.getByRole("button", { name: "Work" }))
    .toHaveAttribute("aria-pressed", "true");
});

it("opens a window for one thread in that thread's profile", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, at } = await mount(stack, { path: `/${ENVIRONMENT_ID}/trip` });
  await expect.poll(listed).toEqual(IN_PERSONAL);
  expect(at()).toBe("trip");
  expect(page.getByRole("alertdialog").query()).toBeNull();
});

// The connection outlives a test, so this answers for the whole file.
const lifecycle = answerStream(WS_METHODS.subscribeServerLifecycle);
/** The server names the thread of the folder it was started in, which is one of Work's. */
const greet = () =>
  lifecycle.emit({
    version: 1,
    sequence: 1,
    type: "welcome",
    payload: {
      environment: { environmentId: ENVIRONMENT_ID },
      bootstrapProjectId: ProjectId.make("start-folder"),
      bootstrapThreadId: ThreadId.make("checkout"),
    },
  });

it("keeps the open profile in a new window, whose server greets with a thread of another", async () => {
  await using stack = new AsyncDisposableStack();
  await greet();
  const { listed, at, row } = await mount(stack, { open: PROFILES[1]!, path: "/" });
  await expect.poll(at).toMatch(/trip|recipes|frame/);
  await expect.poll(listed).toEqual(IN_PERSONAL);
  await expect
    .element(row.getByRole("button", { name: "Personal" }))
    .toHaveAttribute("aria-pressed", "true");
});

it("opens the server's own thread in a new window while there is one profile", async () => {
  await using stack = new AsyncDisposableStack();
  await greet();
  const { at } = await mount(stack, { profiles: [], path: "/" });
  await expect.poll(at).toBe("checkout");
});

it.each([
  { server: "that names no profile", options: { profiles: [] } },
  { server: "that names exactly one", options: { profiles: [PROFILES[0]!] } },
  { server: "from before profiles", options: { capability: false as const } },
])("changes nothing with a server $server", async ({ options }) => {
  await using stack = new AsyncDisposableStack();
  const { listed, go, at, row } = await mount(stack, options);
  const all = [...IN_WORK, "Plan the train", "Scale"].toSorted();
  await expect.poll(listed).toEqual(all);
  expect(row.query()).toBeNull();
  await expect.element(page.getByRole("heading", { name: "Threads" })).toBeVisible();
  go("trip");
  await expect.poll(at).toBe("trip");
  await userEvent.keyboard("{Control>}{Alt>}1{/Alt}{/Control}");
  expect(at()).toBe("trip");
  expect(listed()).toEqual(all);
});
