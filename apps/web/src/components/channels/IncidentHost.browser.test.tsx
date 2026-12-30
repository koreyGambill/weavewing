import { RegistryContext } from "@effect/atom-react";
import type { Channel, EnvironmentId } from "@weave/contracts";
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import type { Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";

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

type Entry = {
  channel: Channel;
  environmentId: EnvironmentId;
  machineLabel: string | null;
  label: string;
  key: string;
};

// A settable channel list, so a test can change what every connected machine reports.
vi.mock(import("~/state/channels"), async (original) => {
  const [actual, { Atom }] = await Promise.all([original(), import("effect/reactivity")]);
  return { ...actual, channelsAtom: Atom.make<readonly Entry[]>([]).pipe(Atom.keepAlive) as never };
});

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { registerCommands } from "~/shortcuts/dispatcher";
import { channelsAtom as mockedChannelsAtom } from "~/state/channels";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { startMainAppLocationTracking } from "../sidebar/mainAppLocation";
import { moveToAlert } from "./alertFocus";
import { useChannelSelection } from "./channelNavigation";
import { channelBellAttention } from "./channelAttention";
import { IncidentHost, useHiddenIncidents } from "./IncidentHost";

const channelsAtom = mockedChannelsAtom as unknown as Atom.Writable<readonly Entry[]>;

const alerts: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  slug: "alerts",
  name: "Alerts",
  kind: "alerts",
  unreadHasIssues: false,
  unreadCount: 0,
  unacknowledgedCount: 0,
  latestPostAt: null,
  settings: {
    unreadDot: "bell-and-list",
    notify: "every-post",
    historyDays: 30,
    raiseBell: true,
    mustAcknowledge: true,
  },
};

const opened = "2026-01-01T00:00:00.000Z";
// Never an hour ago, so an incident that ended then still shows.
const later = "2099-01-01T00:00:00.000Z";
const incident = (id: string, more: object = {}) =>
  ({
    id,
    postId: 7,
    title: `Deploy of ${id} failed`,
    summary: "The health check got no answer.",
    saidBy: { kind: "program", name: null },
    need: null,
    needBy: null,
    workerThreadId: null,
    openedAt: opened,
    updatedAt: opened,
    loudAt: opened,
    seenAt: null,
    endedAt: null,
    endedBy: null,
    ...more,
  }) as unknown as NonNullable<Channel["incidents"]>[number];

function alertsOn(
  machine: string,
  incidents: NonNullable<Channel["incidents"]>,
  settings: Partial<Channel["settings"]> = {},
): Entry {
  const environmentId = machine as EnvironmentId;
  return {
    channel: {
      ...alerts,
      settings: {
        ...alerts.settings,
        banner: { size: "large", color: "red", priority: "high" },
        ...settings,
      },
      incidents,
    },
    environmentId,
    machineLabel: machine,
    label: `Alerts · ${machine}`,
    key: `${environmentId}:${alerts.id}`,
  };
}

async function setEntries(entries: readonly Entry[]) {
  await act(() => appAtomRegistry.set(channelsAtom, entries));
}

const banner = () => page.getByRole("region", { name: "Alert", exact: true });

async function mount(entries: readonly Entry[], beside?: ReactNode) {
  appAtomRegistry.set(channelsAtom, entries);
  useHiddenIncidents.setState({ marks: {}, seenOver: {} });
  useChannelSelection.setState({ key: null, alertEnvironment: null });
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <IncidentHost />
      {beside}
    </RegistryContext.Provider>,
  );
}

it("keeps what is open in sight while its channel is muted, and rings no bell for it", async () => {
  const muted = alertsOn("first", [incident("shop")], { unreadDot: "muted" });
  const urgent = {
    ...muted,
    channel: { ...muted.channel, unacknowledgedAlerts: { urgent: 1, important: 0 } },
  };
  await using _screen = await mount([urgent]);
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  expect(channelBellAttention([urgent.channel])).toEqual({
    alerts: 0,
    pendingPosts: 0,
    unreadPosts: 0,
  });
  // It shrinks to its label and comes back, as in a channel that is not muted.
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(banner()).not.toBeInTheDocument();
  await label().click();
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  // The channel's own setting turns the banner off.
  await setEntries([
    alertsOn("first", [incident("shop")], {
      unreadDot: "muted",
      banner: { size: "off", color: "red", priority: "high" },
    }),
  ]);
  await expect.element(banner()).not.toBeInTheDocument();
});

it("opens the post of the incident it shows, and says how many more are open", async () => {
  await using _screen = await mount([
    alertsOn("first", [incident("shop"), incident("blog", { endedAt: later })]),
    alertsOn("second", [incident("mail")]),
  ]);
  await expect.element(banner()).toBeVisible();
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  await expect.element(banner().getByRole("button", { name: "1 more" })).toBeVisible();
  await banner().getByRole("button", { name: "Open" }).click();
  expect(useChannelSelection.getState()).toMatchObject({
    key: `first:${alerts.id}`,
    postId: 7,
  });
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "inbox" });
});

it("leaves a chip when it is put away, and comes back when the user is newly needed", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop")])]);
  const chip = page.getByRole("button", { name: /1 urgent alert is still open/ });
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(banner()).not.toBeInTheDocument();
  await expect.element(chip).toBeVisible();

  await setEntries([alertsOn("first", [incident("shop", { summary: "Trying again." })])]);
  await expect.element(chip).toBeVisible();
  await chip.click();
  await expect.element(banner().getByText("Trying again.")).toBeVisible();
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(chip).toBeVisible();

  const loudAt = later;
  await setEntries([alertsOn("first", [incident("shop", { need: "Store the password", loudAt })])]);
  await expect.element(banner().getByText("Your turn: Store the password")).toBeVisible();
  // Over: once that banner is hidden nothing is open, so no chip stays.
  await setEntries([alertsOn("first", [incident("shop", { loudAt, endedAt: loudAt })])]);
  await expect.element(banner().getByText("Nothing left for you to do")).toBeVisible();
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(banner()).not.toBeInTheDocument();
  await expect.element(chip).not.toBeInTheDocument();
});

const draft = <input aria-label="Draft" className="fixed bottom-0" />;
const label = () => page.getByRole("button", { name: /still open/ });

it("shrinks once the user has had time to see it and types elsewhere, and stays small", async () => {
  await using _screen = await mount([], draft);
  using _timers = fakeTimers();
  const field = page.getByRole("textbox", { name: "Draft" });
  await userEvent.click(field);
  const shop = alertsOn("first", [incident("shop")]);
  await setEntries([shop]);
  await expect.element(banner()).toBeVisible();
  await userEvent.keyboard("a");
  await expect.element(banner()).toBeVisible();
  vi.advanceTimersByTime(60_000);
  await userEvent.keyboard("{Escape}{Shift}");
  await expect.element(banner()).toBeVisible();
  await userEvent.keyboard("b");
  await expect.element(label()).toBeVisible();
  await expect.element(banner()).not.toBeInTheDocument();
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveValue("ab");

  const stored = localStorage.getItem("weave:hidden-incidents")!;
  await act(() => useHiddenIncidents.setState({ marks: {} }));
  await expect.element(banner()).toBeVisible();
  localStorage.setItem("weave:hidden-incidents", stored);
  await act(() => useHiddenIncidents.persist.rehydrate());
  await expect.element(label()).toBeVisible();

  // Another report of the same failure.
  await setEntries([alertsOn("first", [incident("shop", { updatedAt: later })])]);
  await expect.element(label()).toBeVisible();
  await setEntries([alertsOn("first", [incident("shop"), incident("mail", { loudAt: later })])]);
  await expect.element(banner().getByText("Deploy of mail failed")).toBeVisible();
  await expect.element(field).toHaveFocus();
});

it("counts no time while something lies over it", async () => {
  await using _screen = await mount([], draft);
  using _timers = fakeTimers();
  const field = page.getByRole("textbox", { name: "Draft" });
  await userEvent.click(field);
  await setEntries([alertsOn("first", [incident("shop")])]);
  const cover = document.body.appendChild(document.createElement("div"));
  using _cover = { [Symbol.dispose]: () => cover.remove() };
  cover.style.cssText = "position:fixed;inset:0;z-index:200";
  window.addEventListener("keydown", () => cover.remove(), { once: true });
  vi.advanceTimersByTime(60_000);
  await userEvent.keyboard("{Escape}");
  expect(cover.isConnected).toBe(false);
  await userEvent.keyboard("a");
  await expect.element(field).toHaveValue("a");
  await expect.element(banner()).toBeVisible();
  vi.advanceTimersByTime(2000);
  await userEvent.keyboard("b");
  await expect.element(label()).toBeVisible();
});

function Windows({ children }: { children: ReactNode }) {
  return (
    <Dialog defaultOpen>
      <DialogPopup>
        <DialogTitle>Rename</DialogTitle>
        <input aria-label="Name" />
        {children}
      </DialogPopup>
    </Dialog>
  );
}
/** As the app's own command does, which belongs to the page and is not part of these tests. */
const leadsToAlert = () =>
  registerCommands({ "workspace.focusNext": () => moveToAlert() }, { capture: true });
const dialog = (name = "Rename") => page.getByRole("dialog", { name });

it("comes up over a dialog, which keeps its text, its focus and its Escape", async () => {
  await using _screen = await mount([], <Windows>{null}</Windows>);
  const field = page.getByRole("textbox", { name: "Name" });
  await userEvent.click(field);
  await userEvent.keyboard("half");
  await setEntries([alertsOn("first", [incident("shop")])]);
  // Found by its role, so a screen reader still gets it beside the open dialog.
  await expect
    .element(page.getByRole("status").filter({ hasText: /^Urgent alert\. Deploy of shop/ }))
    .toBeInTheDocument();
  await expect.element(field).toHaveFocus();
  // Visible above the dialog, so typing on there shows after a while that it was seen.
  await vi.waitFor(
    async () => {
      await userEvent.keyboard("-");
      await expect.element(label(), { timeout: 200 }).toBeVisible();
    },
    { timeout: 20_000 },
  );
  await expect.element(field).toHaveValue(expect.stringMatching(/^half-{3,}$/));
  await label().click();
  await expect.element(banner()).toBeVisible();
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(banner()).not.toBeInTheDocument();
  await userEvent.keyboard("typed");
  await expect.element(field).toHaveValue(expect.stringMatching(/^half-+typed$/));
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog()).not.toBeInTheDocument();
  await expect.element(label()).toBeVisible();
});

it("is reached with F6 from a dialog over another, and leads back to the same place", async () => {
  const inner = (
    <Dialog defaultOpen>
      <DialogPopup>
        <DialogTitle>Sure?</DialogTitle>
        <input aria-label="Reason" />
      </DialogPopup>
    </Dialog>
  );
  await using _screen = await mount(
    [alertsOn("first", [incident("shop")])],
    <Windows>{inner}</Windows>,
  );
  using stack = new DisposableStack();
  stack.defer(leadsToAlert());
  const field = page.getByRole("textbox", { name: "Reason" });
  await userEvent.click(field);
  await userEvent.keyboard("{F6}");
  await expect.element(banner()).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("{F6}{Tab}{Tab}");
  await expect.element(banner().getByRole("button", { name: "Hide banner" })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(field).toHaveFocus();

  await userEvent.keyboard("{F6}{Escape}");
  await expect.element(label()).toBeVisible();
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("{F6}");
  await expect.element(label()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(field).toHaveFocus();
  await expect.element(dialog("Sure?")).toBeVisible();
});

it("is reached with F6 also once it has been in view for a while", async () => {
  const terminal = (
    <div data-dropdown-terminal>
      <input aria-label="Terminal input" className="fixed bottom-0" />
    </div>
  );
  await using _screen = await mount([], terminal);
  using stack = new DisposableStack();
  stack.defer(leadsToAlert());
  using _timers = fakeTimers();
  const field = page.getByRole("textbox", { name: "Terminal input" });
  await userEvent.click(field);
  await setEntries([alertsOn("first", [incident("shop")])]);
  await expect.element(banner()).toBeVisible();
  vi.advanceTimersByTime(3000);
  await userEvent.keyboard("{F6}");
  await expect.element(banner()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(field).toHaveFocus();
  await expect.element(label()).toBeVisible();
});

it("says that the feed opens behind a dialog, and leaves the dialog open", async () => {
  await using _screen = await mount(
    [alertsOn("first", [incident("shop")])],
    <Windows>{null}</Windows>,
  );
  const field = page.getByRole("textbox", { name: "Name" });
  await userEvent.fill(field, "half");
  await banner().getByRole("button", { name: "Opens behind this window" }).click();
  expect(useChannelSelection.getState().postId).toBe(7);
  await expect.element(field).toHaveValue("half");
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog()).not.toBeInTheDocument();
  await label().click();
  await expect.element(banner().getByRole("button", { name: "Open", exact: true })).toBeVisible();
});

it("shrinks on Escape from inside, and the keyboard brings it back", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop")])]);
  await userEvent.keyboard("{Tab}{Escape}");
  await expect.element(label()).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(banner()).toHaveFocus();
  await setEntries([alertsOn("first", [incident("shop"), incident("mail", { loudAt: later })])]);
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(banner().getByText("Deploy of mail failed")).toBeVisible();
  await expect.element(banner()).toHaveFocus();
});

it("keeps the banner under the pointer, and hides only one on a double click", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop")])]);
  await userEvent.hover(banner());
  await setEntries([
    alertsOn("first", [incident("shop"), incident("mail", { need: "Look", loudAt: later })]),
  ]);
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  await userEvent.dblClick(banner().getByRole("button", { name: "Hide banner" }));
  await expect.element(banner().getByText("Deploy of mail failed")).toBeVisible();
  expect(Object.keys(useHiddenIncidents.getState().marks)).toEqual([`first:${alerts.id}:shop`]);
});

it("stays while the keyboard is on one of its controls, and moves on once it leaves", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop")])]);
  await userEvent.keyboard("{Tab}");
  await expect.element(banner().getByRole("button", { name: "Open" })).toHaveFocus();
  await setEntries([alertsOn("first", [incident("shop"), incident("mail", { loudAt: later })])]);
  await expect.element(banner().getByRole("button", { name: "1 more" })).toBeVisible();
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  await act(() => (document.activeElement as HTMLElement).blur());
  await expect.element(banner().getByText("Deploy of mail failed")).toBeVisible();
});

it("does nothing with a key pressed for an incident that another one replaced", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop")])]);
  await userEvent.keyboard("{Tab}");
  await expect.element(banner().getByRole("button", { name: "Open" })).toHaveFocus();
  await setEntries([alertsOn("first", [incident("mail")])]);
  await expect.element(banner().getByText("Deploy of mail failed")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(useChannelSelection.getState().key).toBeNull();
  await expect.element(banner().getByText("Deploy of mail failed")).toBeVisible();
});

it("stays hidden for one computer's incident while another computer reports its own", async () => {
  const shop = incident("shop");
  await using _screen = await mount([alertsOn("first", [shop]), alertsOn("second", [])]);
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(banner()).not.toBeInTheDocument();
  // The same id on another computer is another incident.
  await setEntries([alertsOn("first", [shop]), alertsOn("second", [shop, incident("mail")])]);
  await expect.element(banner().getByRole("button", { name: "2 more" })).toBeVisible();
  await banner().getByRole("button", { name: "Open" }).click();
  expect(useChannelSelection.getState().key).toBe(`second:${alerts.id}`);
  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(banner()).not.toBeInTheDocument();
  // One computer that goes and comes back brings nothing back that was hidden.
  await setEntries([alertsOn("second", [shop, incident("mail")])]);
  await setEntries([alertsOn("first", [shop]), alertsOn("second", [shop, incident("mail")])]);
  await expect
    .element(page.getByRole("button", { name: /3 urgent alerts are still open/ }))
    .toBeVisible();
  await expect.element(banner()).not.toBeInTheDocument();
});

it("names the author in a compact banner and aloud, and counts what was left out", async () => {
  const compact = { size: "compact", color: "neutral", priority: "normal" } as const;
  const bot = { kind: "program", name: "deploy-bot" } as const;
  const entry = alertsOn("first", [incident("shop", { saidBy: bot })], { banner: compact });
  const crowded = { ...entry, channel: { ...entry.channel, incidentsLeftOut: 4 } };
  await using _screen = await mount([crowded]);
  await expect.element(banner().getByText(/by the program “deploy-bot”/)).toBeVisible();
  await expect.element(banner().getByRole("button", { name: "4 more" })).toBeVisible();
  await expect
    .element(page.getByRole("status").getByText(/Written by the program “deploy-bot”/))
    .toBeInTheDocument();
  await setEntries([
    alertsOn("first", [incident("shop", { saidBy: bot, need: "Look at it" })], { banner: compact }),
  ]);
  await expect.element(banner().getByText("Your turn: Look at it")).toBeVisible();
  await expect.element(banner().getByText("by the program “deploy-bot”")).toBeVisible();
  const over = { saidBy: bot, endedAt: later, endedBy: { kind: "program", name: null } };
  await setEntries([alertsOn("first", [incident("shop", over)], { banner: compact })]);
  await expect
    .element(page.getByRole("status").getByText(/Reported by a script on this computer/))
    .toBeInTheDocument();
});

it("shows the whole task and its author in a compact banner on a phone's width", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(390, 844);
  const task = incident("shop", { need: "Free 20 GB on the disk" });
  const banners = { size: "compact", color: "neutral", priority: "normal" } as const;
  stack.use(await mount([alertsOn("first", [task], { banner: banners })]));
  const box = banner().element().getBoundingClientRect();
  for (const text of ["Your turn: Free 20 GB on the disk", "by a script on this computer"]) {
    const line = banner().getByText(text).element();
    expect(line.scrollHeight).toBeLessThanOrEqual(line.clientHeight);
    expect(line.getBoundingClientRect().bottom).toBeLessThanOrEqual(box.bottom);
  }
});

it("lets a new failure pass a pointer that only rests on the banner", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop", { endedAt: later })])]);
  await userEvent.hover(banner());
  await setEntries([alertsOn("first", [incident("shop", { endedAt: later }), incident("mail")])]);
  await expect.element(banner().getByText("Deploy of shop failed")).toBeVisible();
  await expect
    .element(banner().getByText("Deploy of mail failed"), { timeout: 9000 })
    .toBeVisible();
});

it("counts the time a green banner has shown from when someone is there", async () => {
  await using _screen = await mount([alertsOn("first", [incident("shop", { endedAt: later })])]);
  await expect.element(banner()).toBeVisible();
  expect(useHiddenIncidents.getState().seenOver).toEqual({});
  await userEvent.hover(banner());
  await vi.waitFor(() =>
    expect(Object.keys(useHiddenIncidents.getState().seenOver)).toHaveLength(1),
  );
});

it("shows the whole name of the thread that stopped on a phone's width", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(390, 844);
  const stopped = incident("shop", { workerThreadId: "gone", loudAt: later });
  stack.use(await mount([alertsOn("first", [stopped, incident("mail")])]));
  await expect.element(banner().getByText("stopped, nobody is on it")).toBeVisible();
  const name = banner().getByText("An agent").element();
  expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
});

async function mountApp(stack: AsyncDisposableStack) {
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useHiddenIncidents.setState({ marks: {}, seenOver: {} });
  appAtomRegistry.set(channelsAtom, []);
  const thread = threadWithHistory("under-the-banner", 1);
  stack.use(installFakeEnvironment([thread]));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
  return router;
}

it("comes up over Settings, which stays until the feed is opened", async () => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1280, 800);
  const router = await mountApp(stack);
  // The app starts this with its window, so that Settings leads back to the thread.
  stack.defer(startMainAppLocationTracking(router));
  await act(() => router.navigate({ to: "/settings/general" }));
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toBeVisible();
  await setEntries([alertsOn(ENVIRONMENT_ID, [incident("shop")])]);
  await expect.element(banner()).toBeVisible();
  await banner().getByRole("button", { name: "Hide banner" }).click();
  // The title bar is behind Settings, so the label has a place above it.
  await userEvent.keyboard("{Control>}{F6}{/Control}");
  const reached = () => document.activeElement!;
  await vi.waitFor(() => expect(reached().matches("[data-incident-label]")).toBe(true));
  const { left, top } = reached().getBoundingClientRect();
  expect(reached().contains(document.elementFromPoint(left + 8, top + 8))).toBe(true);
  await userEvent.keyboard("{Enter}");
  await expect.element(settings).toBeVisible();
  await banner().getByRole("button", { name: "Open", exact: true }).click();
  await expect.element(settings).not.toBeInTheDocument();
  // Going back to the thread's page would close a side panel that was not opened for it.
  await vi.waitFor(() => expect(router.state.location.pathname).not.toContain("settings"));
  await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
  await expect.element(label()).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Feed", exact: true })).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "inbox" });
});

/** The controls of the page that the label lies on. */
const covered = () => {
  const shown = label().element();
  const at = shown.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>("button, a[href], input, [role=tab]")]
    .filter((control) => {
      if (shown.contains(control) || !control.checkVisibility({ visibilityProperty: true }))
        return false;
      const box = control.getBoundingClientRect();
      return (
        box.width > 1 &&
        box.left < at.right &&
        box.right > at.left &&
        box.top < at.bottom &&
        box.bottom > at.top
      );
    })
    .map((control) => control.ariaLabel ?? control.textContent);
};

it.each([
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
])("moves nothing at $width px, and its label covers no control", async (size) => {
  const { innerWidth, innerHeight } = window;
  await using stack = new AsyncDisposableStack();
  stack.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(size.width, size.height);
  await mountApp(stack);
  const tabTop = () =>
    page.getByRole("tab", { name: "Main chat" }).element().getBoundingClientRect().top;
  const before = tabTop();

  await setEntries([alertsOn(ENVIRONMENT_ID, [incident("shop")])]);
  await expect.element(banner()).toBeVisible();
  expect(tabTop()).toBe(before);

  // The pop-up about the same alert comes at the same moment.
  await act(() => void toastManager.add({ type: "error", title: "Deploy of shop failed (P0)" }));
  const popUp = page.getByText("Deploy of shop failed (P0)");
  await expect.element(popUp).toBeVisible();
  await vi.waitFor(() =>
    expect(popUp.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      banner().element().getBoundingClientRect().bottom,
    ),
  );
  await act(() => toastManager.close());

  await banner().getByRole("button", { name: "Hide banner" }).click();
  await expect.element(label()).toBeVisible();
  expect(tabTop()).toBe(before);
  await vi.waitFor(() => expect(covered()).toEqual([]));

  const panel = (action: { type: "show"; view: "links" } | { type: "maximize" }) =>
    act(() => useToolSidebarStore.getState().dispatch(action));
  await panel({ type: "show", view: "links" });
  await expect.element(page.getByRole("searchbox", { name: "Search the Library" })).toBeVisible();
  await vi.waitFor(() => expect(covered()).toEqual([]));
  // Within the panel, which may still slide in.
  const close = () => {
    const button = page.getByRole("button", { name: "Close side panel" }).element();
    const panelLeft = button.closest("[data-side-area]")!.getBoundingClientRect().left;
    return button.getBoundingClientRect().left - panelLeft;
  };
  const withLabel = close();
  await setEntries([]);
  await expect.element(label()).not.toBeInTheDocument();
  expect(close()).toBeCloseTo(withLabel, 1);
  if (size.width < 1000) return;

  // A large banner leaves the panel's own header free.
  await setEntries([alertsOn(ENVIRONMENT_ID, [incident("mail")])]);
  await vi.waitFor(() =>
    expect(banner().element().getBoundingClientRect().right).toBeLessThanOrEqual(
      document.querySelector("[data-side-area]")!.getBoundingClientRect().left,
    ),
  );

  await setEntries([alertsOn(ENVIRONMENT_ID, [incident("shop")])]);
  await panel({ type: "maximize" });
  await expect.element(label()).toBeVisible();
  await vi.waitFor(() => expect(covered()).toEqual([]));
});

it.each([
  // Windows and Linux draw the title bar as a strip of its own, with the side panel below it.
  { titlebar: "wco", moves: false },
  { titlebar: "electron-macos", moves: true },
])(
  "moves its label off the side panel only under a $titlebar title bar that shares its row: $moves",
  async ({ titlebar, moves }) => {
    const { innerWidth, innerHeight } = window;
    await using stack = new AsyncDisposableStack();
    stack.defer(() => page.viewport(innerWidth, innerHeight));
    await page.viewport(1440, 900);
    const { classList } = document.documentElement;
    classList.add(titlebar);
    stack.defer(() => classList.remove(titlebar));
    if (titlebar === "wco") {
      // The window's own buttons, which only a real window reports.
      const { style } = document.documentElement;
      style.setProperty("--workspace-native-controls-inset", "146px");
      style.setProperty("--workspace-tools-controls-wide-right", "142px");
      stack.defer(() => {
        style.removeProperty("--workspace-native-controls-inset");
        style.removeProperty("--workspace-tools-controls-wide-right");
      });
    }
    await mountApp(stack);
    await setEntries([alertsOn(ENVIRONMENT_ID, [incident("shop")])]);
    await banner().getByRole("button", { name: "Hide banner" }).click();
    await expect.element(label()).toBeVisible();
    const left = () => label().element().getBoundingClientRect().left;
    const side = (
      action: Parameters<ReturnType<typeof useToolSidebarStore.getState>["dispatch"]>[0],
    ) => act(() => useToolSidebarStore.getState().dispatch(action));
    const panelLeft = () =>
      document.querySelector("[data-side-area]")!.getBoundingClientRect().left;
    const closed = left();
    // A button at the header's end, such as Bring back, keeps clear of the label.
    const header = document.querySelector(".thread-header-controls-clearance")!;
    const headerEnd = () =>
      header.getBoundingClientRect().right -
      Number.parseFloat(getComputedStyle(header).paddingRight);
    expect(headerEnd()).toBeLessThanOrEqual(closed);

    await side({ type: "show", view: "links" });
    await expect.element(page.getByRole("searchbox", { name: "Search the Library" })).toBeVisible();
    const settled = async (inPlace: boolean) => {
      await vi.waitFor(() => {
        if (inPlace) expect(Math.abs(left() - closed)).toBeLessThan(1);
        else
          expect(label().element().getBoundingClientRect().right).toBeLessThanOrEqual(panelLeft());
        expect(covered()).toEqual([]);
        if (document.querySelector("[data-workspace-content]:not([inert])"))
          expect(headerEnd()).toBeLessThanOrEqual(left());
      });
    };
    await settled(!moves);
    // The panel takes room from the tiles, which end beside it then.
    await act(() => useToolSidebarStore.setState({ takesRoom: true }));
    await settled(!moves);
    await side({ type: "maximize" });
    await settled(true);
    await side({ type: "close" });
    await settled(true);
  },
);
