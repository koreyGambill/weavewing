import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
  RunId,
  ThreadId,
  type ThreadArtifactMetadata,
  type ThreadMark,
} from "@t3tools/contracts";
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
  openUrl: vi.fn(async () => true),
  copy: vi.fn(),
  openThread: vi.fn(),
  alert: vi.fn(),
  focused: true,
  onBlur: null as (() => void) | null,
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
vi.mock("../../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: {
    title: string;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) =>
    props.actions.map((action) => (
      <button
        key={action.id}
        type="button"
        aria-label={`${props.title}: ${action.title}`}
        onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
      />
    )),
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
            threadRef={threadRef}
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
  return {
    container,
    press,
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
  const input = sheet.container.querySelector("input")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "design");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await sheet.press("Copy shown");
  expect(harness.copy).toHaveBeenCalledWith("https://example.com/a Design notes", {
    target: "links",
  });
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

it("offers a retry after a failed read", async () => {
  harness.links = { ...ready(null), failure: new Error("Socket closed"), error: "Socket closed" };
  await using sheet = await render("links");
  expect(sheet.container.textContent).toContain("Could not load links. Socket closed");
  await sheet.press("Try again");
  expect(harness.links.refresh).toHaveBeenCalledOnce();
  harness.links = { ...harness.links, isPending: true };
  await sheet.rerender();
  await sheet.press("Try again");
  expect(harness.links.refresh).toHaveBeenCalledOnce();
});

it("shows loading until the first read arrives", async () => {
  harness.links = { ...ready(null), isPending: true };
  await using sheet = await render("links");
  expect(sheet.container.textContent).toContain("Loading links…");
});
