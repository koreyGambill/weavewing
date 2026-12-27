import { EnvironmentId, ThreadId } from "@weave/contracts";
import { act, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { WaitingThreadRow } from "./waitingStrip.logic";

const harness = vi.hoisted(() => ({
  rows: [] as ReadonlyArray<WaitingThreadRow>,
  offline: [] as ReadonlyArray<string>,
  machines: null as ReadonlyMap<string, string> | null,
  openThread: vi.fn(),
  openThreadAt: vi.fn(),
  split: false,
  focused: true,
  navigate: vi.fn(),
  goBack: vi.fn(),
  active: new Set<() => void>(),
  changed: new Set<() => void>(),
}));

vi.mock("../../../lib/appState", () => ({
  subscribeAppActive: (listener: () => void) => {
    harness.active.add(listener);
    return () => harness.active.delete(listener);
  },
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
vi.mock("../../../components/ui/useLargeText", () => ({ useLargeText: () => false }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: ({ children, title }: { children: ReactNode; title: string }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: "rows" | "offline" | "machines") =>
    useSyncExternalStore(
      (changed) => {
        harness.changed.add(changed);
        return () => harness.changed.delete(changed);
      },
      () => harness[atom],
    ),
}));
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => harness.focused,
  useNavigation: () => ({
    navigate: harness.navigate,
    goBack: harness.goBack,
    isFocused: () => harness.focused,
  }),
}));
vi.mock("../../layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: harness.split } }),
}));
vi.mock("../../../components/ui/AppBar", () => ({
  AppBar: (props: { title: string }) => <h1>{props.title}</h1>,
}));
vi.mock("../../../state/waiting-scopes", () => ({
  offlineEnvironmentsAtom: "offline",
  waitingMachineLabelsAtom: "machines",
  waitingThreadRowsAtom: "rows",
}));
vi.mock("../useDismissThenOpenThread", () => ({
  useOpenThreadAt: () => harness.openThreadAt,
  useDismissThenOpenThread: () => ({
    open: true,
    openThread: harness.openThread,
    onSheetClose: vi.fn(),
  }),
}));
import { WaitingThreadsScreen } from "./WaitingThreadsScreen";
import {
  WaitingEverywhereEntry,
  WaitingThreadRows,
  WaitingThreadsList,
} from "./WaitingThreadsSheet";

const here = { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make("here") };
const there = { environmentId: EnvironmentId.make("desktop"), threadId: ThreadId.make("there") };
const elsewhere = { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make("away") };
const LATER = "2999-01-01T00:00:00.000Z";
const attention = (tasks: number) => ({
  request: null,
  questions: 0,
  tasks,
  answers: 0,
  total: tasks,
});

async function render(
  element: ReactNode = <WaitingThreadsList onOpenThread={harness.openThread} />,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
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
  harness.openThreadAt.mockClear();
  harness.navigate.mockClear();
  harness.goBack.mockClear();
  harness.split = false;
  harness.focused = true;
});

const asking = (key: string, ref: WaitingThreadRow["ref"], questions = 2): WaitingThreadRow => ({
  key,
  ref,
  title: `Asks ${key}`,
  attention: { request: null, questions, tasks: 0, answers: 0, total: questions },
  stopped: false,
  flagged: 0,
  snoozedUntil: null,
});
const questionsAsk = { kind: "questions", returnTo: "screen" };

describe("a thread with open questions", () => {
  it("opens on them, but on its chat when its agent has stopped there", async () => {
    harness.rows = [
      asking("a", here),
      {
        ...asking("b", there),
        attention: { request: "approval", questions: 2, tasks: 0, answers: 0, total: 3 },
        ask: { text: "Approve: npm test", more: 2 },
        stopped: true,
      },
    ];
    const { container, unmount } = await render();
    try {
      await act(async () => rowButton(container, "Asks a")?.click());
      expect(harness.openThread).toHaveBeenLastCalledWith(here, questionsAsk);
      await act(async () => rowButton(container, "Asks b")?.click());
      expect(harness.openThread).toHaveBeenLastCalledWith(there, {
        kind: "request",
        returnTo: "screen",
      });
    } finally {
      await unmount();
    }
  });

  it("opens on its chat, with the way back, when a restart holds its message", async () => {
    harness.rows = [
      {
        ...asking("held", there),
        attention: { request: "held", questions: 2, tasks: 0, answers: 0, total: 3 },
        ask: { text: "Not sent", more: 2 },
        stopped: true,
      },
    ];
    const { container, unmount } = await render();
    try {
      const row = rowButton(container, "Asks held");
      expect(row?.getAttribute("aria-label")).toBe(
        "Asks held: Not sent. 3 waiting on you: 1 message held back, 2 questions",
      );
      await act(async () => row?.click());
      expect(harness.openThread).toHaveBeenLastCalledWith(there, {
        kind: "request",
        returnTo: "screen",
      });
    } finally {
      await unmount();
    }
  });

  it("opens from the entry at once when it is the only one waiting", async () => {
    harness.rows = [asking("a", here)];
    const { container, unmount } = await render(<WaitingEverywhereEntry />);
    try {
      await act(async () => rowButton(container, "Waiting on you")?.click());
      expect(harness.openThreadAt).toHaveBeenCalledExactlyOnceWith(here, questionsAsk);
      expect(container.querySelector('[aria-label="Waiting on you"]')).toBeNull();
    } finally {
      await unmount();
    }
  });

  it("opens from a page that stays in place until nothing waits any more", async () => {
    harness.rows = [asking("b", there), asking("c", elsewhere)];
    const entry = await render(<WaitingEverywhereEntry />);
    await act(async () => rowButton(entry.container, "Waiting on you")?.click());
    expect(harness.navigate).toHaveBeenCalledExactlyOnceWith("WaitingThreads");
    await entry.unmount();

    const container = document.createElement("div");
    const root = createRoot(container);
    const show = () =>
      act(async () => {
        root.render(<WaitingThreadsScreen />);
        for (const changed of harness.changed) changed();
      });
    try {
      await show();
      await act(async () => rowButton(container, "Asks b")?.click());
      expect(harness.openThreadAt).toHaveBeenLastCalledWith(there, questionsAsk);
      harness.rows = [asking("c", elsewhere)];
      await show();
      expect(rowButton(container, "Asks b")).toBeUndefined();
      expect(harness.goBack).not.toHaveBeenCalled();
      // The last answer lands while its chat still covers the page.
      harness.focused = false;
      harness.rows = [{ ...asking("c", elsewhere, 0), flagged: 1 }];
      await show();
      expect(harness.goBack).not.toHaveBeenCalled();
      harness.focused = true;
      await show();
      expect(harness.goBack).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("opens one chat for two quick taps", async () => {
    harness.rows = [asking("b", there), asking("c", elsewhere)];
    harness.openThreadAt.mockImplementation(() => {
      harness.focused = false;
    });
    const { container, unmount } = await render(<WaitingThreadsScreen />);
    try {
      await act(async () => {
        rowButton(container, "Asks b")?.click();
        rowButton(container, "Asks c")?.click();
      });
      expect(harness.openThreadAt).toHaveBeenCalledExactlyOnceWith(there, questionsAsk);
    } finally {
      harness.openThreadAt.mockReset();
      await unmount();
    }
  });

  it("stays when the user comes back from a chat that waited for nothing", async () => {
    harness.rows = [
      { ...asking("b", there, 0), flagged: 1 },
      { ...asking("c", elsewhere, 0), flagged: 1 },
    ];
    const { container, unmount } = await render(<WaitingThreadsScreen />);
    try {
      await act(async () => rowButton(container, "Asks b")?.click());
      expect(harness.openThreadAt).toHaveBeenCalledOnce();
      expect(harness.goBack).not.toHaveBeenCalled();
    } finally {
      await unmount();
    }
  });

  it("stays on an empty page that no chat was opened from", async () => {
    const { container, unmount } = await render(<WaitingThreadsScreen />);
    try {
      expect(container.textContent).toContain("Nothing is waiting on you");
      expect(harness.goBack).not.toHaveBeenCalled();
    } finally {
      await unmount();
    }
  });
});

it("names each row's machine while the rows are from more than one", async () => {
  harness.rows = [
    {
      key: "a",
      ref: here,
      title: "Fix login",
      attention: attention(1),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
    {
      key: "b",
      ref: there,
      title: "Ship docs",
      attention: attention(2),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
  ];
  harness.machines = new Map([
    [here.environmentId, "Laptop"],
    [there.environmentId, "Desktop"],
  ]);
  const { container, unmount } = await render();
  try {
    expect(container.textContent).toContain("1 task · Laptop");
    expect(container.textContent).toContain("2 tasks · Desktop");
    expect(rowButton(container, "Ship docs")?.getAttribute("aria-label")).toBe(
      "Ship docs on Desktop: 2 waiting on you: 2 tasks",
    );
  } finally {
    await unmount();
  }
});

it("leaves out a machine name that every row shares", async () => {
  harness.machines = new Map([
    [here.environmentId, "Laptop"],
    [there.environmentId, "Desktop"],
  ]);
  harness.rows = [
    {
      key: "b",
      ref: there,
      title: "Ship docs",
      attention: attention(2),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
  ];
  const { container, unmount } = await render();
  try {
    expect(rowButton(container, "Ship docs")?.textContent).toContain("2 tasks");
    expect(rowButton(container, "Ship docs")?.textContent).not.toContain("·");
  } finally {
    await unmount();
  }
});

it("says an offline machine's threads show their last known counts", async () => {
  harness.offline = ["Desktop"];
  harness.rows = [
    {
      key: "b",
      ref: there,
      title: "Ship docs",
      attention: attention(2),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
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

it("says what a thread asks and how much more waits there", async () => {
  harness.rows = [
    { ...asking("a", here, 7), ask: { text: "Keep the old table?", more: 6 } },
    { ...asking("b", elsewhere, 1), ask: { text: "Which mark?", more: 0 } },
  ];
  const { container, unmount } = await render();
  try {
    const text = (label: string) =>
      [...rowButton(container, label)!.querySelectorAll("span")].map((span) => span.textContent);
    expect(text("Asks a")).toEqual(["7", "Asks a", "Keep the old table?", "and 6 more"]);
    expect(text("Asks b")).toEqual(["1", "Asks b", "Which mark?"]);
  } finally {
    await unmount();
  }
});

it("opens the thread a row names", async () => {
  harness.rows = [
    {
      key: "a",
      ref: here,
      title: "Fix login",
      attention: attention(1),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
    {
      key: "b",
      ref: there,
      title: "Ship docs",
      attention: attention(2),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
  ];
  const { container, unmount } = await render();
  try {
    await act(async () => rowButton(container, "Ship docs")?.click());
    expect(harness.openThread).toHaveBeenCalledWith(there, undefined);
  } finally {
    await unmount();
  }
});

describe("the thread list's Waiting on you entry", () => {
  it("hides while nothing in any thread waits on the user", async () => {
    const { container, unmount } = await render(<WaitingEverywhereEntry />);
    try {
      expect(container.querySelector("button")).toBeNull();
    } finally {
      await unmount();
    }
  });

  it("counts every thread and lists them in a sheet beside an open chat", async () => {
    harness.split = true;
    harness.offline = ["Desktop"];
    harness.rows = [
      {
        key: "a",
        ref: here,
        title: "Fix login",
        attention: attention(1),
        stopped: false,
        flagged: 0,
        snoozedUntil: null,
      },
      {
        key: "b",
        ref: there,
        title: "Ship docs",
        attention: attention(2),
        stopped: false,
        flagged: 0,
        snoozedUntil: null,
      },
      {
        key: "c",
        ref: elsewhere,
        title: "Dozing",
        attention: attention(4),
        stopped: false,
        flagged: 0,
        snoozedUntil: LATER,
      },
    ];
    const { container, unmount } = await render(<WaitingEverywhereEntry />);
    try {
      const entry = rowButton(container, "Waiting on you");
      expect(entry?.textContent).toBe("Waiting on you3");
      expect(entry?.getAttribute("aria-label")).toBe(
        "Waiting on you: 3 waiting on you in 2 threads. Last known counts from Desktop, offline now",
      );
      expect(container.querySelector('[aria-label="Waiting on you"]')).toBeNull();
      await act(async () => entry?.click());
      expect(container.querySelector('[aria-label="Waiting on you"]')).not.toBeNull();
      await act(async () => rowButton(container, "Ship docs")?.click());
      expect(harness.openThread).toHaveBeenCalledWith(there, undefined);
    } finally {
      await unmount();
    }
  });

  it("counts a thread whose snooze expired while the app was in the background", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-01T00:00:00Z") });
    harness.rows = [
      {
        key: "c",
        ref: elsewhere,
        title: "Dozing",
        attention: attention(4),
        stopped: false,
        flagged: 0,
        snoozedUntil: "2026-12-01T01:00:00Z",
      },
    ];
    const { container, unmount } = await render(<WaitingEverywhereEntry />);
    try {
      expect(rowButton(container, "Waiting on you")?.textContent).toBe("Waiting on you");
      vi.setSystemTime(Date.parse("2026-12-01T02:00:00Z"));
      await act(async () => {
        for (const listener of harness.active) listener();
      });
      expect(rowButton(container, "Waiting on you")?.textContent).toBe("Waiting on you4");
    } finally {
      await unmount();
      vi.useRealTimers();
    }
  });

  it("shows a thread with only flags without a number, and lists it quietly", async () => {
    harness.split = true;
    harness.rows = [
      {
        key: "f",
        ref: here,
        title: "Reply to Ryan",
        attention: attention(0),
        stopped: false,
        flagged: 1,
        snoozedUntil: null,
      },
    ];
    const { container, unmount } = await render(<WaitingEverywhereEntry />);
    try {
      const entry = rowButton(container, "Waiting on you");
      expect(entry?.textContent).toBe("Waiting on you");
      expect(entry?.getAttribute("aria-label")).toBe("Waiting on you: 1 flagged for you");
      await act(async () => entry?.click());
      expect(container.textContent).not.toContain("Nothing is waiting on you");
      const row = rowButton(container, "Reply to Ryan");
      expect(row?.getAttribute("aria-label")).toBe("Reply to Ryan: 1 flagged for you");
      await act(async () => row?.click());
      expect(harness.openThread).toHaveBeenCalledWith(here, undefined);
    } finally {
      await unmount();
    }
  });

  it("stays without a number while only snoozed threads hold something, and lists them on request", async () => {
    harness.split = true;
    harness.rows = [
      {
        key: "c",
        ref: elsewhere,
        title: "Dozing",
        attention: attention(4),
        stopped: false,
        flagged: 0,
        snoozedUntil: LATER,
      },
    ];
    const { container, unmount } = await render(<WaitingEverywhereEntry />);
    try {
      const entry = rowButton(container, "Waiting on you");
      expect(entry?.textContent).toBe("Waiting on you");
      expect(entry?.getAttribute("aria-label")).toBe(
        "Waiting on you: 1 snoozed thread, not counted",
      );
      await act(async () => entry?.click());
      expect(container.textContent).toContain("Nothing is waiting on you in any awake thread.");
      expect(rowButton(container, "Dozing")).toBeUndefined();
      const show = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Show snoozed threads (1)",
      );
      await act(async () => show?.click());
      expect(rowButton(container, "Dozing")?.getAttribute("aria-label")).toBe(
        "Dozing: snoozed, 4 waiting on you: 4 tasks",
      );
    } finally {
      await unmount();
    }
  });
});

it("leaves snoozed threads out of the other-threads list until asked", async () => {
  harness.rows = [
    {
      key: "a",
      ref: here,
      title: "Fix login",
      attention: attention(1),
      stopped: false,
      flagged: 0,
      snoozedUntil: null,
    },
    {
      key: "c",
      ref: elsewhere,
      title: "Dozing",
      attention: attention(4),
      stopped: false,
      flagged: 0,
      snoozedUntil: LATER,
    },
  ];
  const { container, unmount } = await render(
    <WaitingThreadRows heading="Other threads" exclude={here} onOpenThread={harness.openThread} />,
  );
  try {
    expect(container.textContent).toContain("Other threads");
    expect(rowButton(container, "Dozing")).toBeUndefined();
    const show = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Show snoozed threads (1)",
    );
    await act(async () => show?.click());
    await act(async () => rowButton(container, "Dozing")?.click());
    expect(harness.openThread).toHaveBeenCalledWith(elsewhere, undefined);
  } finally {
    await unmount();
  }
});
