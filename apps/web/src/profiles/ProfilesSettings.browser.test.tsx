import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthStandardClientScopes,
  DEFAULT_SERVER_SETTINGS,
  type Channel,
  type ChannelDispatchInput,
  type Profile,
  ProfileId,
  ProfilesError,
  type ProfilesUpdateInput,
  ProfilesRefusedError,
  type ServerSettingsPatch,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { alertChannel } from "~/components/ToolSidebar.testkit";
import { startSettingsProblemToasts } from "~/components/SettingsProblemToast";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import "~/index.css";
// Loaded lazily, and their first transform would eat the test's timeout.
import "~/components/ChatView";
import "./ProfilesSettings";
import {
  answerRpc,
  answerStream,
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  type FakeDriver,
  installFakeEnvironment,
  setFakeProfiles,
  setFakeProviders,
  setFakeServerSettings,
  setFakeSettingsProblems,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { profilesUpdate } from "./profileCommands";
import { openProfile, readProfiles } from "./profiles";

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
vi.mock(import("~/env"), async (original) => ({
  ...(await original()),
  isProfilesPageEnabled: true,
}));

const work: Profile = {
  id: ProfileId.make("work"),
  name: "Work",
  symbol: "briefcase",
  color: "indigo",
  first: true,
};
const personal: Profile = {
  id: ProfileId.make("personal"),
  name: "Personal",
  symbol: "home",
  color: "emerald",
  first: false,
};

/** The page over a server that keeps the list as the real one does. */
async function mount(stack: AsyncDisposableStack, start: ReadonlyArray<Profile>) {
  await page.viewport(1280, 900);
  stack.defer(() => {
    sessionStorage.clear();
    localStorage.clear();
  });
  let profiles = start;
  const asked: Array<ProfilesUpdateInput> = [];
  const shared: Array<ChannelDispatchInput> = [];
  if (start[0]) openProfile(start[0], null);
  stack.use(
    installFakeEnvironment([threadWithHistory("checkout", 1)], {
      scopes: [...AuthStandardClientScopes],
      profiles: start,
    }),
  );
  stack.use(
    answerRpc(WS_METHODS.profilesUpdate, (input: ProfilesUpdateInput) => {
      asked.push(input);
      if (input._tag === "edit" && input.name === "Work")
        return Effect.fail(new ProfilesRefusedError({ reason: "name-taken" }));
      if (input._tag === "create")
        profiles = [
          ...(input.first ? [{ ...work, ...input.first }] : profiles),
          {
            ...input.profile,
            id: ProfileId.make(`made-${profiles.length + 1}`),
            first: false,
          },
        ];
      else if (input._tag === "order")
        profiles = input.ids.flatMap((id) => profiles.find((entry) => entry.id === id) ?? []);
      else {
        const { _tag, id, ...change } = input;
        profiles = profiles.map((entry) => (entry.id === id ? { ...entry, ...change } : entry));
      }
      setFakeProfiles(profiles);
      return Effect.succeed(profiles);
    }),
  );
  stack.use(
    answerRpc(WS_METHODS.channelsDispatch, (input: ChannelDispatchInput) => {
      shared.push(input);
      return Effect.void;
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/settings/profiles"] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const list = page.getByRole("list", { name: "Profiles", exact: true });
  const names = () =>
    list
      .getByRole("listitem")
      .elements()
      .map((row) => row.querySelector("p")?.textContent);
  return { asked, shared, list, names, router };
}

it("creates the second profile, names the first, and opens the new one", async () => {
  await using stack = new AsyncDisposableStack();
  const { asked, router } = await mount(stack, []);
  await page.getByRole("button", { name: "Create a profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a profile" });
  await expect.element(dialog.getByRole("textbox", { name: "The new profile" })).toHaveFocus();
  await dialog.getByRole("textbox", { name: "Everything you have so far" }).fill("Office");
  await dialog.getByRole("button", { name: "Symbol and color of Personal" }).click();
  await page.getByRole("button", { name: "Music" }).click();
  await page.getByRole("button", { name: "Violet" }).click();
  await userEvent.keyboard("{Escape}");
  await dialog.getByRole("button", { name: "Create Personal" }).click();
  await expect
    .poll(() => asked)
    .toEqual([
      {
        _tag: "create",
        first: { name: "Office", symbol: "briefcase", color: "indigo" },
        profile: { name: "Personal", symbol: "music", color: "violet" },
        settings: "fresh",
      },
    ]);
  const ready = page.getByRole("dialog", { name: "Personal is ready" });
  await expect.element(ready.getByRole("region", { name: "Starts empty" })).toBeVisible();
  // Not ticked, so nothing says that a channel is shared.
  expect(ready.getByText("The channel Progress").query()).toBeNull();
  await expect.element(ready.getByRole("button", { name: "Open Personal" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => readProfiles().open?.name).toBe("Personal");
  await expect.poll(() => router.state.location.pathname).not.toBe("/settings/profiles");
});

it("says what agents may do in a fresh profile, and copies settings only when asked", async () => {
  await using stack = new AsyncDisposableStack();
  const { asked } = await mount(stack, [work, personal]);
  await page.getByRole("button", { name: "New profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a profile" });
  const fresh = dialog.getByRole("radio", { name: "Start fresh" });
  await expect.element(fresh).toBeChecked();
  const alike =
    "Agents work without asking: they run commands and change files. They can't control devices.";
  await expect.element(fresh).toHaveAccessibleDescription(alike);
  await act(() => setFakeServerSettings({ defaultRuntimeMode: "approval-required" }));
  await expect.element(fresh).toHaveAccessibleDescription(`${alike} That's more than in Work.`);
  await act(() =>
    setFakeServerSettings({ defaultRuntimeMode: "full-access", enableAgentBrowserAccess: false }),
  );
  await expect
    .element(fresh)
    .toHaveAccessibleDescription(`${alike} They can also use the browser, which is off in Work.`);
  await dialog.getByRole("radio", { name: "Copy all settings from Work" }).click();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Garden");
  await dialog.getByRole("button", { name: "Create Garden" }).click();
  await expect.poll(() => asked.at(-1)).toMatchObject({ _tag: "create", settings: "copy" });
});

it("offers the accounts ticked while creating, and never none of them", async () => {
  await using stack = new AsyncDisposableStack();
  const { asked } = await mount(stack, [work, personal]);
  await page.getByRole("button", { name: "New profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a profile" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Garden");
  const accounts = dialog.getByRole("group", { name: "Accounts its agents may use" });
  // With a single account there is nothing to choose.
  expect(accounts.query()).toBeNull();
  await act(() => {
    setFakeServerSettings({ withheldProviderInstances: ["claudeAgent", "gone"] as never });
    setFakeProviders([
      CODEX_PROVIDER,
      CLAUDE_PROVIDER,
      {
        ...CODEX_PROVIDER,
        instanceId: "codex_own",
        displayName: "Club",
        auth: { status: "authenticated", label: "Plus", email: "me@example.com" },
      },
      {
        ...CODEX_PROVIDER,
        instanceId: "codex_two",
        displayName: "Club",
        auth: { status: "authenticated", label: "Plus", email: "you@example.com" },
      },
      { ...CODEX_PROVIDER, instanceId: "codex_off", displayName: "Old Codex", enabled: false },
    ]);
  });
  const boxes = () =>
    accounts
      .getByRole("checkbox")
      .elements()
      .map((box) => [box.closest("label")?.textContent, box.getAttribute("aria-checked")]);
  await expect.poll(boxes).toEqual([
    ["Codex", "true"],
    ["Claude", "true"],
    // The user gave both the same name, so only the id tells them apart. No address appears.
    ["Club · codex_own", "true"],
    ["Club · codex_two", "true"],
  ]);
  const claude = accounts.getByRole("checkbox", { name: "Claude" });
  await dialog.getByRole("radio", { name: "Copy all settings from Work" }).click();
  await expect.element(claude).not.toBeChecked();
  const create = dialog.getByRole("button", { name: "Create Garden" });
  await accounts.getByRole("checkbox", { name: "Club · codex_own" }).click();
  await expect.element(create).toBeEnabled();
  await accounts.getByRole("checkbox", { name: "Club · codex_two" }).click();
  await accounts.getByRole("checkbox", { name: "Codex", exact: true }).click();
  await expect.element(create).toBeDisabled();
  await expect
    .element(accounts)
    .toHaveAccessibleDescription(
      "Choose at least one account, or no agent can work in this profile.",
    );
  await claude.click();
  await create.click();
  // What Work leaves out and the list doesn't show stays left out.
  await expect
    .poll(() => asked.at(-1))
    .toMatchObject({
      settings: "copy",
      withheldProviderInstances: ["gone", "codex_own", "codex_two", "codex"],
    });
});

it("shares the channel Progress only when that is ticked", async () => {
  await using stack = new AsyncDisposableStack();
  const channels = stack.use(answerStream<ReadonlyArray<Channel>>(WS_METHODS.channelsSubscribe));
  const { asked, shared, router } = await mount(stack, [work, personal]);
  await channels.emit([
    {
      ...alertChannel,
      id: "00000000-0000-4000-8000-000000000010" as Channel["id"],
      slug: "progress",
      name: "Progress",
      kind: "feed",
      unreadCount: 0,
      unacknowledgedCount: 0,
    },
  ]);
  const create = async (name: string, ticks: boolean) => {
    await page.getByRole("button", { name: "New profile" }).click();
    const dialog = page.getByRole("dialog", { name: "Create a profile" });
    const box = dialog.getByRole("checkbox", { name: "Share the channel Progress" });
    await expect.element(box).not.toBeChecked();
    if (ticks) await box.click();
    await dialog.getByRole("textbox", { name: "Name" }).fill(name);
    await dialog.getByRole("button", { name: `Create ${name}` }).click();
    await expect.poll(() => asked.at(-1)).toMatchObject({ _tag: "create", profile: { name } });
    const ready = page.getByRole("dialog", { name: `${name} is ready` });
    await expect.element(ready).toBeVisible();
    expect(ready.getByText("The channel Progress").query() !== null).toBe(ticks);
    await ready.getByRole("button", { name: `Open ${name}` }).click();
    await expect.poll(() => readProfiles().open?.name).toBe(name);
  };
  await create("Garden", false);
  expect(shared).toEqual([]);
  await act(() => router.navigate({ to: "/settings/profiles" }));
  await create("Music", true);
  // Unshared, it belongs to the first profile, which must keep it.
  await expect
    .poll(() => shared)
    .toEqual([
      {
        type: "channel.set-profiles",
        channelId: "00000000-0000-4000-8000-000000000010",
        belongsTo: { kind: "profiles", ids: [work.id, ProfileId.make("made-4")] },
      },
    ]);
});

it("keeps what was typed when creating fails, and says so", async () => {
  await using stack = new AsyncDisposableStack();
  await mount(stack, []);
  // As with a notes folder that cannot be read.
  stack.use(
    answerRpc(WS_METHODS.profilesUpdate, () => Effect.fail(new ProfilesError({ cause: "folder" }))),
  );
  await page.getByRole("button", { name: "Create a profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a profile" });
  const name = dialog.getByRole("textbox", { name: "The new profile" });
  await name.fill("Garden");
  await dialog.getByRole("button", { name: "Create Garden" }).click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Could not read or change the profiles.");
  await expect.element(name).toHaveValue("Garden");
  await expect.element(dialog.getByRole("button", { name: "Create Garden" })).toBeEnabled();
});

it("renames in place, says why it can't, and keeps the old name on Escape", async () => {
  await using stack = new AsyncDisposableStack();
  const { asked, list, names, router } = await mount(stack, [work, personal]);
  await expect.poll(names).toEqual(["Work", "Personal"]);
  const row = list.getByRole("listitem").nth(1);
  await row.getByRole("button", { name: "Rename" }).click();
  const field = page.getByRole("textbox", { name: "New name for Personal" });
  await field.fill("Work");
  await userEvent.keyboard("{Enter}");
  await expect.element(row.getByRole("alert")).toHaveTextContent("Another profile has this name.");
  await userEvent.keyboard("{Escape}");
  await expect.poll(names).toEqual(["Work", "Personal"]);
  expect(router.state.location.pathname).toBe("/settings/profiles");
  await row.getByRole("button", { name: "Rename" }).click();
  await field.fill("  Home ");
  await userEvent.keyboard("{Enter}");
  await expect.poll(names).toEqual(["Work", "Home"]);
  expect(asked.at(-1)).toEqual({ _tag: "edit", id: personal.id, name: "Home" });
});

it("changes the look at once, and the order with the keyboard", async () => {
  await using stack = new AsyncDisposableStack();
  const { asked, list, names } = await mount(stack, [work, personal]);
  await list.getByRole("button", { name: "Symbol and color of Personal" }).click();
  await page.getByRole("button", { name: "Blue" }).click();
  await expect
    .element(page.getByRole("button", { name: "Blue" }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Escape}");
  await list.getByRole("button", { name: "Move Personal up" }).click();
  await expect.poll(names).toEqual(["Personal", "Work"]);
  expect(asked).toEqual([
    { _tag: "edit", id: personal.id, color: "sky" },
    { _tag: "order", ids: [personal.id, work.id] },
  ]);
  await expect.element(list.getByRole("button", { name: "Move Personal up" })).toBeDisabled();
});

it("only shows the profiles without the permission to change settings", async () => {
  await using stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(profilesUpdate, "permissionAtom").mockReturnValue(Atom.make(false)));
  const { list } = await mount(stack, [work, personal]);
  await expect.element(list.getByText("Personal")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "New profile" })).toBeDisabled();
  await expect.element(list.getByRole("button", { name: "Rename" }).first()).toBeDisabled();
  await expect
    .element(page.getByText("The settings permission is required to change profiles."))
    .toBeVisible();
});

it("names a settings file that can't be read until it is repaired", async () => {
  await using stack = new AsyncDisposableStack();
  await mount(stack, [work, personal]);
  stack.defer(startSettingsProblemToasts());
  let reads = 0;
  stack.use(
    answerRpc(WS_METHODS.serverRereadSettings, () => {
      reads++;
      if (reads === 2) setFakeSettingsProblems([]);
      return Effect.void;
    }),
  );
  const path = "/home/me/.weave/userdata/profile-settings/personal.json";
  const title = page.getByText("The settings of Personal can't be read");
  await act(() => setFakeSettingsProblems([{ path, profileId: personal.id, isKept: false }]));
  await expect.element(title).toBeVisible();
  await expect.element(page.getByText(path)).toBeVisible();
  // The list of profiles can arrive after the settings, or change.
  await act(() => setFakeProfiles([work, { ...personal, name: "Garden" }]));
  await expect.element(page.getByText("The settings of Garden can't be read")).toBeVisible();
  await act(() => setFakeProfiles([work, personal]));
  await expect.element(title).toBeVisible();
  // What applies meanwhile, and never that Work's settings do.
  await expect
    .element(page.getByText(/threads and automations of Personal wait.*accounts can't be used/))
    .toBeVisible();
  const again = page.getByRole("button", { name: "Check again" });
  await again.click();
  await expect.element(page.getByText("It still can't be read.")).toBeVisible();
  await again.click();
  await expect.poll(() => title.query()).toBeNull();
});

it("says with one profile that agents ask first, and mentions no profile or account", async () => {
  await using stack = new AsyncDisposableStack();
  await mount(stack, []);
  stack.defer(startSettingsProblemToasts());
  const path = "/home/me/.weave/userdata/settings.json";
  await act(() => setFakeSettingsProblems([{ path, isKept: false }]));
  await expect.element(page.getByText("Weavewing's settings can't be read")).toBeVisible();
  await expect
    .element(page.getByText(/ask before they act.*Existing threads.*keep their permission/))
    .toBeVisible();
  await expect.element(page.getByText(path)).toBeVisible();
  expect(page.getByText(/accounts? can't be used|No profile/).query()).toBeNull();

  // Damaged while the server runs, nothing has changed yet.
  await act(() => setFakeSettingsProblems([{ path, isKept: true }]));
  await expect
    .element(page.getByText(/the last settings apply and no change can be saved/))
    .toBeVisible();
  await act(() => setFakeSettingsProblems([]));
});

it("switches a sign-in off for the open profile alone", async () => {
  await using stack = new AsyncDisposableStack();
  const { router } = await mount(stack, [work, personal]);
  let withheld: ReadonlyArray<string> = [];
  const show = () =>
    setFakeServerSettings({}, { [personal.id]: { withheldProviderInstances: withheld as never } });
  const saved: unknown[] = [];
  stack.use(
    answerRpc(WS_METHODS.serverUpdateSettings, (input: { readonly patch: ServerSettingsPatch }) => {
      saved.push(input.patch);
      withheld = input.patch.withheldProviderInstances ?? withheld;
      show();
      return Effect.succeed(DEFAULT_SERVER_SETTINGS);
    }),
  );
  await act(() => {
    show();
    openProfile(personal, null);
  });
  await act(() => router.navigate({ to: "/settings/providers" }));
  await page.getByRole("button", { name: "Select Codex" }).click();
  await page.getByRole("switch", { name: "Offer in Personal" }).click();
  await expect.poll(() => saved).toEqual([{ withheldProviderInstances: ["codex"] }]);
  await expect.element(page.getByRole("switch", { name: "Offer in Personal" })).not.toBeChecked();
  const row = () => page.getByRole("button", { name: "Select Codex" }).element().parentElement;
  await expect.poll(() => row()?.textContent).toContain("Not offered in Personal");
  await act(() => openProfile(work, null));
  await expect.element(page.getByRole("switch", { name: "Offer in Work" })).toBeChecked();
  expect(row()?.textContent).not.toContain("Not offered in");
});
