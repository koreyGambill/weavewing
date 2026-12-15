import { RegistryContext } from "@effect/atom-react";
import type { Channel, EnvironmentId } from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render, type Screen } from "../../../test/render";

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

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { channelsAtom as mockedChannelsAtom } from "~/state/channels";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { useChannelSelection } from "./channelNavigation";
import { UrgentAlertHeadline } from "./UrgentAlertHeadline";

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

function alertsOn(
  machine: string,
  urgent: number,
  settings: Partial<Channel["settings"]> = {},
): Entry {
  const environmentId = machine as EnvironmentId;
  return {
    channel: {
      ...alerts,
      settings: { ...alerts.settings, ...settings },
      unacknowledgedAlerts: { urgent, important: 0 },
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

function button(screen: Screen, name: string) {
  return [...screen.container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === name || element.ariaLabel === name,
  );
}

function headline(screen: Screen) {
  return screen.container.querySelector("[role=alert]")?.textContent ?? null;
}

async function mount(entries: readonly Entry[]) {
  appAtomRegistry.set(channelsAtom, entries);
  useChannelSelection.setState({ key: null, alertEnvironment: null });
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UrgentAlertHeadline />
    </RegistryContext.Provider>,
  );
}

it("counts and opens only Alerts channels that raise the bell", async () => {
  await using screen = await mount([
    alertsOn("muted-machine", 3, { unreadDot: "muted" }),
    alertsOn("quiet-machine", 2, { raiseBell: false }),
    alertsOn("loud-machine", 1),
  ]);
  expect(headline(screen)).toContain("1 urgent alert needs acknowledgment");

  await act(() => button(screen, "Open Feed")!.click());
  expect(useChannelSelection.getState().key).toBe(`loud-machine:${alerts.id}`);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "inbox" });
});

it("stays dismissed until an urgent alert arrives, even when another machine's is acknowledged", async () => {
  await using screen = await mount([alertsOn("first", 1), alertsOn("second", 1)]);
  expect(headline(screen)).toContain("2 urgent alerts need acknowledgment");

  await act(() => button(screen, "Dismiss urgent alert headline")!.click());
  expect(headline(screen)).toBeNull();

  await setEntries([alertsOn("first", 1), alertsOn("second", 1, { notify: "never" })]);
  expect(headline(screen)).toBeNull();

  // One acknowledged on the first machine while a new one lands on the second: the total holds at two.
  await setEntries([alertsOn("first", 0), alertsOn("second", 2)]);
  expect(headline(screen)).toContain("2 urgent alerts need acknowledgment");

  await act(() => button(screen, "Open Feed")!.click());
  expect(useChannelSelection.getState().key).toBe(`second:${alerts.id}`);
});
