import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  RunId,
  ThreadId,
  ThreadMarksError,
  type ListItem,
  type ThreadArtifactMetadata,
  type ThreadMark,
} from "@weave/contracts";
import { act, type ContextType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { ThreadHostRouteFocus } from "../thread-host-route-focus";

interface Read {
  readonly data: unknown;
  readonly failure: unknown;
  readonly error: string | null;
  readonly denied: boolean;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

const ready = (data: unknown): Read => ({
  data,
  failure: null,
  error: null,
  denied: false,
  isPending: false,
  refresh: vi.fn(),
});

const harness = vi.hoisted(() => ({
  artifacts: null as unknown as Read,
  links: null as unknown as Read,
  tickets: null as unknown as Read,
  openUrl: vi.fn(async () => true),
  copy: vi.fn(),
  openThread: vi.fn(),
  alert: vi.fn(),
  focused: true,
  onBlur: null as (() => void) | null,
}));

vi.mock("../../../lib/appState", () => ({
  isAppActive: () => true,
  subscribeAppState: () => () => {},
}));
vi.mock("@react-navigation/native", () => {
  const navigation = {
    isFocused: () => harness.focused,
    addListener: (_event: string, callback: () => void) => {
      harness.onBlur = callback;
      return () => {
        harness.onBlur = null;
      };
    },
  };
  return { useNavigation: () => navigation };
});
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children, style }: { children?: ReactNode; style?: { display?: string } }) => (
    <div hidden={style?.display === "none"}>{children}</div>
  ),
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../../components/RelativeTime", () => ({ RelativeTime: () => "just now" }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    onPress: () => void;
    loading?: boolean;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.loading}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/ControlPill", () => ({
  ControlPill: (props: { label?: string; accessibilityLabel?: string }) => (
    <span aria-label={props.accessibilityLabel}>{props.label}</span>
  ),
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: {
    title: string;
    actions: ReadonlyArray<{ id: string; title: string; state?: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    accessible?: boolean;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    children?: ReactNode;
  }) => (
    <>
      <div
        role={props.accessible ? props.accessibilityRole : undefined}
        aria-label={props.accessible ? props.accessibilityLabel : undefined}
      >
        {props.children}
      </div>
      {props.actions.map((action) => (
        <button
          key={action.id}
          type="button"
          aria-label={`${props.title}: ${action.title}`}
          aria-checked={action.state === "on"}
          onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
        />
      ))}
    </>
  ),
}));
vi.mock("../../../components/ui/SearchField", () => ({
  SearchField: (props: { value: string; onChangeText: (value: string) => void }) => (
    <input value={props.value} onChange={(event) => props.onChangeText(event.target.value)} />
  ),
}));
vi.mock("../../../components/ui/Sheet", () => ({
  Sheet: (props: { title: string; children?: ReactNode; onClose: () => void }) => (
    <section aria-label={props.title}>
      <button type="button" aria-label="Native dismissal" onClick={props.onClose} />
      {props.children}
    </section>
  ),
}));
vi.mock("../../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: harness.copy }));
vi.mock("../../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: harness.openUrl }));
vi.mock("../../../state/thread-index", () => ({
  useThreadArtifactList: () => harness.artifacts,
  useThreadLinkMarks: () => harness.links,
}));
vi.mock("../../../state/thread-checklist", () => ({
  useThreadChecklistRead: () => harness.tickets,
}));
vi.mock("../../../state/threads", () => ({ environmentThreadDetails: {} }));
vi.mock("../useOpenLinkedThread", () => ({ useOpenLinkedThread: () => harness.openThread }));
vi.mock("../waiting/AnswerArtifact", () => ({
  AnswerArtifact: (props: { artifactId: string }) => <p>Artifact view {props.artifactId}</p>,
}));

import { ThreadIndexSheet, type ThreadIndexView } from "./ThreadIndexSheet";

const threadRef = {
  environmentId: EnvironmentId.make("sample-environment"),
  threadId: ThreadId.make("sample-thread"),
};

beforeEach(() => {
  harness.artifacts = ready([]);
  harness.links = ready([]);
  harness.tickets = ready([]);
  harness.openUrl.mockClear();
  harness.copy.mockClear();
  harness.openThread.mockClear();
  harness.alert.mockClear();
  harness.focused = true;
});

async function render(
  view: ThreadIndexView,
  hostFocus: ContextType<typeof ThreadHostRouteFocus> = null,
) {
  const onClose = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const rerender = () =>
    act(async () =>
      root.render(
        <ThreadHostRouteFocus value={hostFocus}>
          <ThreadIndexSheet
            view={view}
            threadRef={{ ...threadRef }}
            workspaceRoot={null}
            onClose={onClose}
          />
        </ThreadHostRouteFocus>,
      ),
    );
  await rerender();
  const press = (label: string) =>
    act(async () => {
      const node = container.querySelector(`[aria-label="${label}"]`);
      if (!(node instanceof HTMLElement)) throw new Error(`No control labelled ${label}`);
      node.click();
    });
  const typeFilter = (text: string) =>
    act(async () => {
      const input = container.querySelector("input")!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const has = (label: string, role?: "button") =>
    container.querySelector(`[aria-label="${label}"]${role ? `[role="${role}"]` : ""}`) !== null;
  const checked = (label: string) =>
    container.querySelector(`[aria-label="${label}"]`)?.getAttribute("aria-checked");
  return {
    container,
    press,
    typeFilter,
    has,
    checked,
    onClose,
    rerender,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

const mark = (overrides: Partial<ThreadMark>) =>
  ({
    url: "https://example.com/a",
    service: "Web",
    timestamp: "2026-01-01T00:00:00.000Z",
    description: "",
    ...overrides,
  }) as ThreadMark;

it("opens a web link through the guarded external opener", async () => {
  harness.links = ready([mark({ url: "https://example.com/a" })]);
  await using sheet = await render("links");
  await sheet.press("Open https://example.com/a");
  expect(harness.openUrl).toHaveBeenCalledWith("https://example.com/a", "markdown-link");
});

it("copies a link it cannot open instead of handing it to the system", async () => {
  harness.links = ready([mark({ url: "javascript:alert(1)" })]);
  await using sheet = await render("links");
  await sheet.press("Copy javascript:alert(1)");
  expect(harness.openUrl).not.toHaveBeenCalled();
  expect(harness.copy).toHaveBeenCalledWith("javascript:alert(1)", { target: "link" });
  expect(sheet.container.querySelector('[aria-label="javascript:alert(1): Open link"]')).toBeNull();
});

it("opens the first link's source thread once after the sheet closes", async () => {
  vi.useFakeTimers();
  harness.links = ready([
    mark({
      name: "Earlier thread",
      contextSource: { threadId: ThreadId.make("source-thread"), runId: RunId.make("run-1") },
    }),
    mark({
      url: "https://example.com/b",
      name: "Different thread",
      contextSource: { threadId: ThreadId.make("different-thread"), runId: RunId.make("run-2") },
    }),
  ]);
  try {
    await using sheet = await render("links");
    await sheet.press("Open Earlier thread");
    await sheet.press("Open Different thread");
    expect(harness.openThread).not.toHaveBeenCalled();
    await sheet.press("Native dismissal");
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    expect(sheet.onClose).toHaveBeenCalledOnce();
    expect(harness.openThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      threadId: "source-thread",
    });
    expect(harness.openUrl).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("cancels a pending link when the source loses focus before dismissal", async () => {
  vi.useFakeTimers();
  harness.links = ready([
    mark({
      name: "Earlier thread",
      contextSource: { threadId: ThreadId.make("source-thread"), runId: RunId.make("run-1") },
    }),
  ]);
  try {
    await using sheet = await render("links");
    await sheet.press("Open Earlier thread");
    harness.focused = false;
    harness.onBlur?.();
    harness.focused = true;
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    await sheet.press("Native dismissal");
    expect(sheet.onClose).toHaveBeenCalledOnce();
    expect(harness.openThread).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("cancels a preview link when the host blurs while the preview stays focused", async () => {
  vi.useFakeTimers();
  harness.links = ready([
    mark({
      name: "Earlier thread",
      contextSource: { threadId: ThreadId.make("source-thread"), runId: RunId.make("run-1") },
    }),
  ]);
  let focused = true;
  const blur = { notify: () => {} };
  try {
    await using sheet = await render("links", {
      isFocused: () => focused,
      addListener: (_event, notify) => {
        blur.notify = notify;
        return () => {};
      },
    });
    await sheet.press("Open Earlier thread");
    focused = false;
    blur.notify();
    focused = true;
    await sheet.press("Native dismissal");
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    expect(sheet.onClose).toHaveBeenCalledOnce();
    expect(harness.openThread).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("tells the user when the system cannot open a link", async () => {
  harness.openUrl.mockResolvedValueOnce(false);
  harness.links = ready([mark({ url: "mailto:someone@example.com" })]);
  await using sheet = await render("links");
  await sheet.press("Open mailto:someone@example.com");
  expect(harness.alert).toHaveBeenCalledWith(
    "Couldn't open this link",
    "Copy it and open it elsewhere.",
  );
});

it("copies the shown links after a filter", async () => {
  harness.links = ready([
    mark({ url: "https://example.com/a", description: "Design notes" }),
    mark({ url: "https://example.com/b" }),
  ]);
  await using sheet = await render("links");
  await sheet.typeFilter("design");
  await sheet.press("Copy shown");
  expect(harness.copy).toHaveBeenCalledWith("https://example.com/a Design notes", {
    target: "links",
  });
});

const serviceMarks = () => [
  mark({ url: "https://example.com/1", service: "Docs", timestamp: "2026-01-01T00:00:00.000Z" }),
  mark({
    url: "https://example.com/2",
    service: "Tracker",
    description: "Release checklist",
    timestamp: "2026-01-02T00:00:00.000Z",
  }),
  mark({
    url: "https://example.com/3",
    service: "Docs",
    description: "Release notes",
    timestamp: "2026-01-03T00:00:00.000Z",
  }),
  mark({
    url: "https://example.com/4",
    service: "Docs",
    description: "Release plan",
    timestamp: "2026-01-04T00:00:00.000Z",
  }),
  mark({ url: "https://example.com/5", service: "all", timestamp: "2026-01-05T00:00:00.000Z" }),
];

it("copies exactly the links a service and text filter show, in the chosen order", async () => {
  harness.links = ready(serviceMarks());
  await using sheet = await render("links");
  expect(sheet.has("Service, All services", "button")).toBe(true);
  expect(sheet.has("Sort, Newest first", "button")).toBe(true);
  await sheet.press("Service: Docs");
  await sheet.typeFilter("release");
  expect(sheet.has("Service, Docs")).toBe(true);
  expect(sheet.has("Open https://example.com/2")).toBe(false);
  await sheet.press("Copy shown");
  expect(harness.copy).toHaveBeenLastCalledWith(
    "https://example.com/4 Release plan\nhttps://example.com/3 Release notes",
    { target: "links" },
  );
  await sheet.press("Sort: Oldest first");
  expect(sheet.has("Sort, Oldest first")).toBe(true);
  await sheet.press("Copy shown");
  expect(harness.copy).toHaveBeenLastCalledWith(
    "https://example.com/3 Release notes\nhttps://example.com/4 Release plan",
    { target: "links" },
  );
});

it("keeps a service named all apart from All services", async () => {
  harness.links = ready(serviceMarks());
  await using sheet = await render("links");
  await sheet.press("Service: all");
  expect(sheet.has("Service, all")).toBe(true);
  expect(sheet.checked("Service: all")).toBe("true");
  expect(sheet.checked("Service: All services")).toBe("false");
  await sheet.press("Copy shown");
  expect(harness.copy).toHaveBeenLastCalledWith("https://example.com/5", { target: "links" });
  await sheet.press("Service: All services");
  expect(sheet.has("Service, All services")).toBe(true);
  expect(sheet.has("Copy all")).toBe(true);
});

it("shows every service again when a refresh drops the chosen one", async () => {
  harness.links = ready(serviceMarks());
  await using sheet = await render("links");
  await sheet.press("Service: Tracker");
  expect(sheet.has("Open https://example.com/1")).toBe(false);
  harness.links = ready(serviceMarks().filter((link) => link.service !== "Tracker"));
  await sheet.rerender();
  expect(sheet.has("Service, All services")).toBe(true);
  expect(sheet.has("Service: Tracker")).toBe(false);
  expect(sheet.has("Open https://example.com/1")).toBe(true);
  expect(sheet.has("Copy all")).toBe(true);
  harness.links = ready(serviceMarks());
  await sheet.rerender();
  expect(sheet.has("Service, All services")).toBe(true);
  expect(sheet.has("Open https://example.com/1")).toBe(true);
});

it("copies one link with its UTC time, service and description", async () => {
  const url = "sample-app://first\r\nsecond\vthird\ffourth\u0085fifth\u2028sixth\u2029last";
  harness.links = ready([
    mark({
      url,
      name: "Sample app",
      service: "Docs",
      description: "Install guide",
      timestamp: "2026-01-02T14:05:09.123Z",
    }),
  ]);
  await using sheet = await render("links");
  await sheet.press("Sample app: Copy with details");
  expect(harness.copy).toHaveBeenCalledExactlyOnceWith(
    "2026-01-02 14:05 UTC Docs sample-app://first%0D%0Asecond%0Bthird%0Cfourth%C2%85fifth%E2%80%A8sixth%E2%80%A9last Install guide",
    { target: "link details" },
  );
  await sheet.press("Sample app: Copy link");
  expect(harness.copy).toHaveBeenLastCalledWith(url, { target: "link" });
});

it("keeps custom schemes copy-only and thread links deferred under a service filter", async () => {
  vi.useFakeTimers();
  harness.links = ready([
    mark({ url: "sample-app://open", service: "Tools" }),
    mark({
      url: "https://example.com/context",
      name: "Earlier thread",
      service: "Tools",
      contextSource: { threadId: ThreadId.make("source-thread"), runId: RunId.make("run-1") },
    }),
    mark({ url: "https://example.com/other", service: "Web" }),
  ]);
  try {
    await using sheet = await render("links");
    await sheet.press("Service: Tools");
    expect(sheet.has("sample-app://open: Open link")).toBe(false);
    await sheet.press("sample-app://open: Copy with details");
    expect(harness.copy).toHaveBeenLastCalledWith("2026-01-01 00:00 UTC Tools sample-app://open", {
      target: "link details",
    });
    await sheet.press("Copy sample-app://open");
    expect(harness.copy).toHaveBeenLastCalledWith("sample-app://open", { target: "link" });
    await sheet.press("Open Earlier thread");
    expect(harness.openThread).not.toHaveBeenCalled();
    await sheet.press("Native dismissal");
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    expect(harness.openThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      threadId: "source-thread",
    });
    expect(harness.openUrl).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("hides the link pickers while a thread has no links", async () => {
  await using sheet = await render("links");
  expect(sheet.has("Service, All services")).toBe(false);
  expect(sheet.has("Sort, Newest first")).toBe(false);
  expect(sheet.container.textContent).toContain(
    "Links from the conversation and tickets on the checklist appear here.",
  );
});

it("opens an indexed artifact in the shared artifact viewer and returns to the list", async () => {
  harness.artifacts = ready([
    {
      id: "artifact-1",
      title: "Sample plan",
      format: "html",
      version: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
      unansweredQuestions: 1,
    } satisfies typeof ThreadArtifactMetadata.Type,
  ]);
  await using sheet = await render("artifacts");
  expect(sheet.container.textContent).toContain("1 unanswered");
  await sheet.press("Open artifact Sample plan");
  expect(sheet.container.querySelector('[aria-label="Artifact"]')).not.toBeNull();
  expect(sheet.container.textContent).toContain("Artifact view artifact-1");
  await sheet.press("Back to artifacts");
  expect(sheet.container.textContent).not.toContain("Artifact view");
  expect(sheet.container.querySelector('[aria-label="Artifacts"]')).not.toBeNull();
});

it("names the empty index", async () => {
  await using sheet = await render("artifacts");
  expect(sheet.container.textContent).toContain(
    "Documents agents publish for this thread appear here.",
  );
});

it("says when the device lost read access", async () => {
  harness.links = { ...ready(null), denied: true };
  await using sheet = await render("links");
  expect(sheet.container.textContent).toContain("This device can no longer read this thread.");
});

it("says when the host answered without the read scope", async () => {
  const failure = new EnvironmentAuthorizationError({
    message: "Missing scope",
    requiredScope: AuthOrchestrationReadScope,
  });
  harness.artifacts = { ...ready(null), failure, error: "Missing scope" };
  await using sheet = await render("artifacts");
  expect(sheet.container.textContent).toContain("This device can no longer read this thread.");
});

it("explains a server too old to list artifacts", async () => {
  const failure = new Error("Unknown request tag: threadWorkspace.artifactList");
  harness.artifacts = { ...ready(null), failure, error: failure.message };
  await using sheet = await render("artifacts");
  expect(sheet.container.textContent).toContain("server is too old to list artifacts here");
});

it("keeps tickets visible and retries both reads when conversation links fail", async () => {
  harness.links = { ...ready(null), failure: new Error("Socket closed"), error: "Socket closed" };
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  expect(sheet.container.textContent).toContain("Could not load links. Socket closed");
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(true);
  await sheet.press("Try again");
  expect(harness.links.refresh).toHaveBeenCalledOnce();
  expect(harness.tickets.refresh).toHaveBeenCalledOnce();
  harness.tickets = { ...harness.tickets, isPending: true };
  await sheet.rerender();
  await sheet.press("Try again");
  expect(harness.links.refresh).toHaveBeenCalledOnce();
  expect(harness.tickets.refresh).toHaveBeenCalledOnce();
});

it("hides cached tickets when the marks read reports a deleted thread", async () => {
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(true);

  const failure = new ThreadMarksError({ message: "This thread was deleted." });
  harness.links = { ...harness.links, failure, error: failure.message };
  await sheet.rerender();
  expect(sheet.container.textContent).toContain("This thread is no longer on its server.");
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(false);
  expect(sheet.has("Copy all")).toBe(false);
});

it("shows loading until the first read arrives", async () => {
  harness.links = { ...ready(null), isPending: true };
  await using sheet = await render("links");
  expect(sheet.container.textContent).toContain("Loading links…");
});

const checklist = (...items: ReadonlyArray<Partial<ListItem>>) =>
  ready([
    {
      items: items.map((overrides, index) => ({
        id: `item-${index}`,
        text: "Sample item",
        state: "open",
        owner: "agent",
        createdAt: "2026-01-01T00:00:00.000Z",
        doneAt: null,
        details: "",
        parentId: null,
        links: [],
        ...overrides,
      })),
    },
  ]);

const sampleTickets = () =>
  checklist(
    { links: [{ type: "ticket", target: "ABC-2" }] },
    {
      links: [
        { type: "ticket", target: "ABC-2" },
        { type: "ticket", target: "ABC-7" },
      ],
      linkStates: [
        {
          type: "ticket",
          target: "ABC-2",
          state: "open",
          label: "In progress",
          title: "Ship the sample feature",
          url: "https://tracker.example.com/ABC-2",
        },
        {
          type: "ticket",
          target: "ABC-7",
          state: "unknown",
          label: "Unknown",
          url: "sample-app://ABC-7",
        },
      ],
    },
    { links: [{ type: "ticket", target: "ABC-9" }] },
  );

it("lists each checklist ticket once and opens one only through the guarded opener", async () => {
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  expect(
    sheet.container.querySelectorAll(
      '[aria-label="Open ticket ABC-2, In progress, Ship the sample feature"]',
    ),
  ).toHaveLength(1);
  expect(sheet.container.textContent).toContain("ABC-2 · In progress");
  expect(sheet.container.textContent).toContain("Ship the sample feature");
  await sheet.press("Open ticket ABC-2, In progress, Ship the sample feature");
  expect(harness.openUrl).toHaveBeenCalledExactlyOnceWith(
    "https://tracker.example.com/ABC-2",
    "markdown-link",
  );
  await sheet.press("ABC-2: Copy ID and title");
  expect(harness.copy).toHaveBeenLastCalledWith("ABC-2 Ship the sample feature", {
    target: "ticket",
  });
});

it("copies a ticket it cannot open instead of handing its ID or scheme to the system", async () => {
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  expect(sheet.container.textContent).toContain("Details unavailable · Tap to copy");
  await sheet.press("Copy ticket ABC-9, Details unavailable");
  expect(harness.copy).toHaveBeenLastCalledWith("ABC-9", { target: "ticket ID" });
  expect(sheet.has("ABC-9: Open ticket")).toBe(false);
  expect(sheet.has("ABC-9: Copy link")).toBe(false);
  expect(sheet.has("ABC-9: Copy ID and title")).toBe(false);
  await sheet.press("Copy ticket ABC-7, Unknown, Details unavailable");
  expect(sheet.has("ABC-7: Open ticket")).toBe(false);
  await sheet.press("ABC-7: Copy link");
  expect(harness.copy).toHaveBeenLastCalledWith("sample-app://ABC-7", { target: "link" });
  expect(harness.openUrl).not.toHaveBeenCalled();
});

it("tells the user when the system cannot open a ticket", async () => {
  harness.openUrl.mockResolvedValueOnce(false);
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  await sheet.press("ABC-2: Open ticket");
  expect(harness.alert).toHaveBeenCalledWith(
    "Couldn't open this ticket",
    "Copy its link and open it elsewhere.",
  );
});

it("narrows to tickets and copies shown tickets before links", async () => {
  harness.links = ready([mark({ url: "https://example.com/a", service: "Docs" })]);
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  await sheet.press("Copy all");
  expect(harness.copy).toHaveBeenLastCalledWith(
    "ABC-2 In progress https://tracker.example.com/ABC-2\nABC-7 Unknown sample-app://ABC-7\nABC-9\nhttps://example.com/a",
    { target: "links" },
  );
  await sheet.typeFilter("sample");
  await sheet.press("Copy shown");
  expect(harness.copy).toHaveBeenLastCalledWith(
    "ABC-2 In progress https://tracker.example.com/ABC-2\nABC-7 Unknown sample-app://ABC-7",
    { target: "links" },
  );
  await sheet.typeFilter("");
  await sheet.press("Sort: Oldest first");
  await sheet.press("Service: Tickets");
  expect(sheet.has("Service, Tickets", "button")).toBe(true);
  expect(sheet.has("Sort, Oldest first", "button")).toBe(false);
  expect(sheet.has("Open https://example.com/a")).toBe(false);
  await sheet.press("Service: Docs");
  expect(sheet.has("Sort, Oldest first", "button")).toBe(true);
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(false);
  expect(sheet.has("Open https://example.com/a")).toBe(true);
});

it("offers Tickets only while the checklist has tickets", async () => {
  harness.links = ready([mark({ url: "https://example.com/a" })]);
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  await sheet.press("Service: Tickets");
  harness.tickets = checklist({ links: [] });
  await sheet.rerender();
  expect(sheet.has("Service: Tickets")).toBe(false);
  expect(sheet.has("Service, All services")).toBe(true);
  expect(sheet.has("Open https://example.com/a")).toBe(true);
});

it("keeps links usable while the ticket read is slow, unsupported or failed", async () => {
  harness.links = ready([mark({ url: "https://example.com/a" })]);
  harness.tickets = { ...ready(null), isPending: true };
  await using sheet = await render("links");
  expect(sheet.has("Open https://example.com/a")).toBe(true);
  expect(sheet.has("Service: Tickets")).toBe(false);
  const older = new Error("Unknown request tag: threadWorkspace.listRead");
  harness.tickets = { ...ready(null), failure: older, error: older.message };
  await sheet.rerender();
  expect(sheet.has("Open https://example.com/a")).toBe(true);
  expect(sheet.container.textContent).not.toContain("checklist tickets");
  const failed = new Error("Socket closed");
  harness.tickets = { ...ready(null), failure: failed, error: failed.message };
  await sheet.rerender();
  expect(sheet.has("Open https://example.com/a")).toBe(true);
  expect(sheet.container.textContent).toContain("Could not load checklist tickets. Socket closed");
});

it("hides tickets once the device loses read access", async () => {
  harness.links = ready([mark({ url: "https://example.com/a" })]);
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(true);
  harness.tickets = { ...ready(null), denied: true };
  await sheet.rerender();
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(false);
  harness.links = { ...ready(null), denied: true };
  await sheet.rerender();
  expect(sheet.container.textContent).toContain("This device can no longer read this thread.");
});

it("shows tickets when a thread has no conversation links and refreshes both reads", async () => {
  harness.tickets = sampleTickets();
  await using sheet = await render("links");
  expect(sheet.has("Service, All services", "button")).toBe(true);
  expect(sheet.has("Sort, Newest first", "button")).toBe(false);
  expect(sheet.container.textContent).not.toContain("Links from the conversation");
  await sheet.press("Refresh links");
  expect(harness.links.refresh).toHaveBeenCalledOnce();
  expect(harness.tickets.refresh).toHaveBeenCalledOnce();
  harness.tickets = { ...harness.tickets, isPending: true };
  await sheet.rerender();
  await sheet.press("Refresh links");
  expect(harness.links.refresh).toHaveBeenCalledOnce();
  expect(harness.tickets.refresh).toHaveBeenCalledOnce();
  expect(sheet.has("Open ticket ABC-2, In progress, Ship the sample feature")).toBe(true);
});
