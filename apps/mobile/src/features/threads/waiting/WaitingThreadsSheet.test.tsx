import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { WaitingThreadRow } from "./waitingStrip.logic";

const harness = vi.hoisted(() => ({
  rows: [] as ReadonlyArray<WaitingThreadRow>,
  offline: [] as ReadonlyArray<string>,
  machines: null as ReadonlyMap<string, string> | null,
  openThread: vi.fn(),
}));

vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) =>
    atom === "rows" ? harness.rows : atom === "offline" ? harness.offline : harness.machines,
}));
vi.mock("../../../state/waiting-scopes", () => ({
  offlineEnvironmentsAtom: "offline",
  waitingMachineLabelsAtom: "machines",
  waitingThreadRowsAtom: () => "rows",
}));
vi.mock("../useDismissThenOpenThread", () => ({
  useDismissThenOpenThread: () => ({
    open: true,
    openThread: harness.openThread,
    onSheetClose: () => {},
  }),
}));

import { WaitingThreadsSheet } from "./WaitingThreadsSheet";

const here = { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make("here") };
const there = { environmentId: EnvironmentId.make("desktop"), threadId: ThreadId.make("there") };
const attention = (decisions: number) => ({
  questions: 0,
  tasks: 0,
  answers: 0,
  decisions,
  proposals: 0,
  total: decisions,
});

async function render(onShowThisThread = () => {}) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <WaitingThreadsSheet
        threadRef={here}
        onClose={() => {}}
        onShowThisThread={onShowThisThread}
      />,
    );
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

const rowButton = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll("button")].find((item) =>
    item.getAttribute("aria-label")?.includes(label),
  );

afterEach(() => {
  harness.rows = [];
  harness.offline = [];
  harness.machines = null;
  harness.openThread.mockClear();
});

it("names each row's machine while more than one machine is enabled", async () => {
  harness.rows = [
    { key: "a", ref: here, title: "Fix login", isCurrent: true, attention: attention(1) },
    { key: "b", ref: there, title: "Ship docs", isCurrent: false, attention: attention(2) },
  ];
  harness.machines = new Map([
    [here.environmentId, "Laptop"],
    [there.environmentId, "Desktop"],
  ]);
  const { container, unmount } = await render();
  try {
    expect(container.textContent).toContain("This thread · Laptop · 1 decision");
    expect(container.textContent).toContain("Desktop · 2 decisions");
    expect(rowButton(container, "Ship docs")?.getAttribute("aria-label")).toBe(
      "Ship docs on Desktop: 2 waiting on you: 2 decisions",
    );
  } finally {
    await unmount();
  }
});

it("leaves machine names out with one machine", async () => {
  harness.rows = [
    { key: "b", ref: there, title: "Ship docs", isCurrent: false, attention: attention(2) },
  ];
  const { container, unmount } = await render();
  try {
    expect(rowButton(container, "Ship docs")?.textContent).toContain("2 decisions");
    expect(rowButton(container, "Ship docs")?.textContent).not.toContain("·");
  } finally {
    await unmount();
  }
});

it("says an offline machine's threads show their last known counts", async () => {
  harness.offline = ["Desktop"];
  harness.rows = [
    { key: "b", ref: there, title: "Ship docs", isCurrent: false, attention: attention(2) },
  ];
  const { container, unmount } = await render();
  try {
    expect(container.textContent).toContain("Last known counts from Desktop, offline now.");
    expect(container.textContent).not.toContain("Not counted");
    expect(rowButton(container, "Ship docs")).toBeDefined();
  } finally {
    await unmount();
  }
});

it("opens another thread, and switches to this thread's sheet from its own row", async () => {
  harness.rows = [
    { key: "a", ref: here, title: "Fix login", isCurrent: true, attention: attention(1) },
    { key: "b", ref: there, title: "Ship docs", isCurrent: false, attention: attention(2) },
  ];
  const onShowThisThread = vi.fn();
  const { container, unmount } = await render(onShowThisThread);
  try {
    await act(async () => rowButton(container, "Ship docs")?.click());
    expect(harness.openThread).toHaveBeenCalledWith(there);
    await act(async () => rowButton(container, "Fix login")?.click());
    expect(onShowThisThread).toHaveBeenCalledOnce();
    expect(harness.openThread).toHaveBeenCalledOnce();
  } finally {
    await unmount();
  }
});
