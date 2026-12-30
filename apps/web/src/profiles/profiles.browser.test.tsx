import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  type GroupProjection,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
  type Profile,
  ProfileId,
  ProjectId,
  ThreadId,
  WS_METHODS,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { openCommandPalette } from "~/commandPaletteBus";
import { AppRoot } from "~/AppRoot";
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
  setFakeServerSettings,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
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
        groups: {
          snapshot: NO_GROUPS,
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

it("keeps a draft in the profile it was started in, and sends it there", async () => {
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
  stack.defer(() => {
    useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  });
  const { listed, at, router, row } = await mount(stack);
  // Else a new thread waits for a project file that no server is there to read.
  setFakeServerSettings({ defaultThreadEnvMode: "local" });
  // An empty draft of Work, prepared for a branch, is not in the way of one for the same project.
  await page.getByRole("button", { name: "New thread in render" }).first().click();
  await expect.poll(() => router.state.location.pathname).toMatch(/^\/draft\//);
  const prepared = DraftId.make(at()!);
  await act(() =>
    useComposerDraftStore.getState().setDraftThreadContext(prepared, { branch: "new-seats" }),
  );
  await row.getByRole("button", { name: "Personal" }).click();
  await expect.poll(listed).toEqual(IN_PERSONAL);
  await page.getByRole("button", { name: "New thread in render" }).first().click();
  await expect.poll(() => router.state.location.pathname).toMatch(/^\/draft\//);
  await expect.poll(at).not.toBe(prepared);
  const draft = at();
  expect(useComposerDraftStore.getState().getDraftSession(prepared)?.branch).toBe("new-seats");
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
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => launches.length).toBe(1);
  expect(launches[0]).toMatchObject({ homeProfileId: personal });
});

it("puts what the user starts into the open profile, and switches from the palette", async () => {
  await using stack = new AsyncDisposableStack();
  const { listed, created, row } = await mount(stack);
  const choose = async (option: string) => {
    await act(() => openCommandPalette());
    const palette = page.getByTestId("command-palette");
    await palette.getByRole("combobox").fill(option);
    // Its name ends with its shortcut.
    await palette
      .getByRole("option", { name: new RegExp(`^${option}`) })
      .first()
      .click();
  };
  const createArc = async (name: string) => {
    await choose("New arc");
    await page.getByRole("textbox", { name: "Arc name" }).fill(name);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect.element(page.getByRole("textbox", { name: "Arc name" })).not.toBeInTheDocument();
    return created.mock.lastCall![0][0];
  };
  // The first profile is never named, so an older server understands it too.
  expect(await createArc("Checkout")).not.toHaveProperty("homeProfileId");
  expect(homeForNew(ENVIRONMENT_ID)).toEqual({});
  await choose("Switch to Personal");
  await expect.poll(listed).toEqual(IN_PERSONAL);
  expect(await createArc("Cookbook")).toMatchObject({ name: "Cookbook", homeProfileId: personal });
  expect(homeForNew(ENVIRONMENT_ID)).toEqual({ homeProfileId: personal });
  // A draft of Work is Work's, also when it is sent while Personal is open.
  expect(homeOn(ENVIRONMENT_ID, undefined)).toEqual({});
  // Another computer knows none of this one's profiles.
  expect(homeForNew(EnvironmentId.make("other-computer"))).toEqual({});
  await choose("Switch to the next profile");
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
