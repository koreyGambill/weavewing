import {
  Channel,
  EnvironmentId,
  ThreadId,
  type ChannelPost,
  type ChannelPostsPage,
  type ChannelReply,
} from "@weave/contracts";
import { EMPTY_NOTIFICATION_INBOX } from "@weave/client-runtime/state/notifications";
import { Cause, Schema } from "effect";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { RegistryContext } from "@effect/atom-react";
import { act, useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { SelectableMarkdownTextProps } from "../../native/SelectableMarkdownText.types";
import { Alert } from "react-native";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { FeedSettings } from "./FeedSettings";
import { FeedSheet } from "./FeedSheet";
import { FeedTimeline, type FeedPage } from "./FeedTimeline";
import { FeedUnsentText } from "./FeedUnsentText";
import { updateFeed } from "./updateFeed";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { runAtomCommand } from "@weave/client-runtime/state/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { setComposerDraftFeedRequest, setComposerDraftText } from "../../state/use-composer-drafts";
import { feedAnswerDraftKey, feedPostDraftKeys } from "./feedSending";

const server = vi.hoisted(() => new Map<number | undefined, ChannelPostsPage>());
/** What the computer has said about reading there. */
type Rights = "granted" | "unknown" | "refused";
const access = vi.hoisted(() => ({
  rights: "granted" as Rights,
  atom: undefined as Atom.Writable<Rights> | undefined,
}));
const failedQueries = vi.hoisted(() => new Set<number | undefined>());
/** Each menu's current handler, by its label: an open native menu answers through it. */
const menus = vi.hoisted(
  () => new Map<string | undefined, (event: { nativeEvent: { event: string } }) => void>(),
);
/** What reading a page has led to, by its file. */
const pages = vi.hoisted(() => new Map<string, { html: string; links: boolean } | null>());
/** Tells the timeline which posts are on screen, as the list does while it scrolls. */
const list = vi.hoisted(() => ({ shows: (_ids: readonly number[]) => {} }));
const phone = vi.hoisted(() => ({ os: "ios" }));
/** Tells an element what the phone measured, as the native views do. */
const measured = vi.hoisted(() => new Map<Element, (nativeEvent: object) => void>());
const reports = vi.hoisted(
  () =>
    (...handlers: (((event: { nativeEvent: never }) => void) | undefined)[]) =>
    (element: Element | null) => {
      if (element && handlers.some(Boolean))
        measured.set(element, (nativeEvent) =>
          handlers.forEach((handler) => handler?.({ nativeEvent: nativeEvent as never })),
        );
    },
);
const clock = vi.hoisted(() => ({ minute: 0 }));
const app = vi.hoisted(() => ({ active: true }));
/** Posts that only a lookup by their id finds. */
const farPosts = vi.hoisted((): ChannelPost[] => []);
const scrolled = vi.hoisted(() => vi.fn());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.clear();
  failedQueries.clear();
  access.rights = "granted";
  clock.minute = 0;
  app.active = true;
  farPosts.length = 0;
  vi.mocked(updateFeed).mockReset().mockResolvedValue(false);
});
afterEach(() => vi.unstubAllGlobals());

const channel = Schema.decodeSync(Channel)({
  id: "ebfe481b-1075-488b-a572-4b88a8a15c22",
  slug: "reports",
  name: "Channel <b>name</b>",
  kind: "feed",
  settings: {
    unreadDot: "list-only",
    notify: "never",
    historyDays: 30,
    raiseBell: false,
    mustAcknowledge: true,
    guidance: "Review the latest report.",
  },
  unreadHasIssues: false,
  unreadCount: 0,
  unacknowledgedCount: 0,
  latestPostAt: null,
});

const alertChannel = {
  ...channel,
  kind: "alerts",
  id: Schema.decodeSync(Channel.fields.id)("ec48047b-493a-4c3b-8ea6-5c142c2ab54b"),
} satisfies Channel;

const post: ChannelPost = {
  id: 1,
  channelId: channel.id,
  title: "Post **title**",
  body: "Markdown **body**\n\n```ts\n" + "const value = 1;\n".repeat(55) + "```",
  link: "https://example.test/report",
  linkLabel: "Link <b>label</b>",
  outcome: "none",
  author: { kind: "system", id: "automation" },
  createdAt: "2026-12-01T00:00:00Z",
  flagged: true,
  acknowledgedAt: null,
  acknowledgedBy: null,
};

const alertPost: ChannelPost = {
  ...post,
  channelId: alertChannel.id,
  alert: {
    importance: "important",
    threadId: null,
    dismissedAt: null,
    snoozedUntil: null,
    repeatCount: 0,
  },
};

vi.mock("react-native", () => ({
  Alert: {
    alert: vi.fn(
      (_title, _description, buttons?: readonly { text: string; onPress?: () => void }[]) =>
        buttons?.find((button) => button.text === "Delete")?.onPress?.(),
    ),
  },
  Linking: { openURL: vi.fn() },
  Platform: { OS: "ios" },
  View: ({
    children,
    accessibilityElementsHidden,
    pointerEvents,
    onLayout,
  }: {
    children?: ReactNode;
    onLayout?: () => void;
    accessibilityElementsHidden?: boolean;
    pointerEvents?: string;
  }) => (
    <div
      ref={reports(onLayout)}
      aria-hidden={accessibilityElementsHidden}
      data-pointer-events={pointerEvents}
    >
      {children}
    </div>
  ),
  Text: ({ children, onTextLayout }: { children?: ReactNode; onTextLayout?: () => void }) => (
    <span ref={reports(onTextLayout)}>{children}</span>
  ),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: ({
    children,
    onLayout,
    onScroll,
    ref,
  }: {
    ref?: Ref<{ scrollTo: () => void; scrollToEnd: () => void }>;
    children?: ReactNode;
    onLayout?: (event: { nativeEvent: never }) => void;
    onScroll?: (event: { nativeEvent: never }) => void;
  }) => {
    useImperativeHandle(ref, () => ({ scrollTo: scrolled, scrollToEnd: () => {} }));
    return (
      <section
        data-answers
        ref={reports((event) =>
          ("contentOffset" in (event.nativeEvent as object) ? onScroll : onLayout)?.(event),
        )}
      >
        {children}
      </section>
    );
  },
  TextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel?: string;
    value?: string;
    onChangeText?: (text: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value ?? ""}
      onChange={(event) => onChangeText?.(event.currentTarget.value)}
    />
  ),
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ({
    data,
    renderItem,
    onScroll,
    ListHeaderComponent,
    ListFooterComponent,
    ListEmptyComponent,
    viewabilityConfigCallbackPairs = [],
    initialScrollIndex,
  }: {
    data: readonly ChannelPost[];
    viewabilityConfigCallbackPairs?: readonly {
      onViewableItemsChanged: (info: {
        viewableItems: { key: string; item: ChannelPost }[];
      }) => void;
    }[];
    initialScrollIndex?: { index: number };
    ListHeaderComponent?: ReactNode;
    ListFooterComponent?: ReactNode;
    ListEmptyComponent?: ReactNode;
    renderItem: (row: { item: ChannelPost; index: number }) => ReactNode;
    onScroll: (event: {
      nativeEvent: {
        contentSize: { height: number };
        layoutMeasurement: { height: number };
        contentOffset: { y: number };
      };
    }) => void;
  }) => {
    list.shows = (ids) =>
      viewabilityConfigCallbackPairs.forEach(({ onViewableItemsChanged }) =>
        onViewableItemsChanged({
          // The real list gives a wrong item for a moment when older posts load above.
          viewableItems: data.flatMap(({ id }) =>
            ids.includes(id) ? [{ key: String(id), item: data.at(-1)! }] : [],
          ),
        }),
      );
    // Like the real one, it takes its first position when it is made.
    const [startsAt] = useState(initialScrollIndex);
    return (
      <section data-scroll data-starts-at={startsAt && data[startsAt.index]?.id}>
        {ListHeaderComponent}
        <button
          onClick={() =>
            onScroll({
              nativeEvent: {
                contentSize: { height: 1000 },
                layoutMeasurement: { height: 100 },
                contentOffset: { y: 0 },
              },
            })
          }
        >
          Scroll to history
        </button>
        {data.map((item, index) => (
          <div key={item.id} data-post={item.id}>
            {renderItem({ item, index })}
          </div>
        ))}
        {data.length === 0 ? ListEmptyComponent : null}
        {ListFooterComponent}
      </section>
    );
  },
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({
    children,
    onBack,
    action,
    menu,
  }: {
    menu?: { items: readonly AppBarMenuItem[] };
    children?: ReactNode;
    onBack?: () => void;
    action?: { accessibilityLabel: string; onPress: () => void };
  }) => (
    <>
      {action ? <button onClick={action.onPress}>{action.accessibilityLabel}</button> : null}
      {menu?.items
        .flatMap((item) => ("items" in item ? item.items : [item]))
        .map((item) =>
          "items" in item ? null : (
            <button key={item.id} data-open-menu={item.id} onClick={item.onPress}>
              {item.title}
            </button>
          ),
        )}
      {onBack ? <button onClick={onBack}>Header back</button> : null}
      <section data-sheet>{children}</section>
    </>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/useLargeText", () => ({ useLargeText: () => false }));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../../components/ui/FitSheet", () => ({
  FitSheet: ({ children, avoidsKeyboard }: { children?: ReactNode; avoidsKeyboard?: boolean }) => (
    <section data-scroll data-avoids-keyboard={avoidsKeyboard}>
      {children}
    </section>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress?: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: readonly { value: string; label: string }[];
    onSelect: (value: string) => void;
  }) =>
    options.map(({ value, label }) => (
      <button key={value} onClick={() => onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    children,
    actions,
    onPressAction,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    actions: { id: string; title: string; subactions?: { id: string; title: string }[] }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => {
    menus.set(accessibilityLabel, onPressAction);
    return (
      <div>
        {children}
        {actions
          .flatMap((item) => item.subactions ?? [item])
          .map(({ id, title }) => (
            <button
              key={id}
              data-action={id}
              onClick={() => onPressAction({ nativeEvent: { event: id } })}
            >
              {title}
            </button>
          ))}
      </div>
    );
  },
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../lib/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/clock")>()),
  useNowMinuteMs: () => clock.minute,
}));
vi.mock("../../lib/appState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/appState")>()),
  isAppActive: () => app.active,
  useAppActive: () => app.active,
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("./updateFeed", () => ({ updateFeed: vi.fn(async () => false) }));
vi.mock("../keyboard/useSoftKeyboardShowing", () => ({ useSoftKeyboardShowing: () => false }));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: (props: { accessibilityLabel: string; disabled?: boolean; onPress?: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.accessibilityLabel}
    </button>
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("./FeedReachLine", () => ({ FeedReachLine: () => null }));
vi.mock("@weave/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@weave/client-runtime/state/runtime")>()),
  runAtomCommand: vi.fn(),
}));
// The build writes the platform into the code, so a test for Android sets it here.
vi.mock("./feed.logic", async (importOriginal) => {
  const real = await importOriginal<typeof import("./feed.logic")>();
  return { ...real, showsFeedPages: () => real.showsFeedPages(phone.os) };
});
vi.mock("./FeedPageView", () => ({
  FeedPageView: ({
    cleaned,
    open,
    body,
    onShowWhole,
    onFailed,
  }: {
    cleaned?: { html: string } | null;
    open: boolean;
    body: string;
    onShowWhole: () => void;
    onFailed: () => void;
  }) =>
    cleaned && open ? (
      <>
        <button data-page={cleaned.html} onClick={onFailed} />
        <button onClick={onShowWhole}>Show all</button>
      </>
    ) : (
      <div data-frame={body} />
    ),
  FeedWholePage: ({ cleaned, onFailed }: { cleaned: { html: string }; onFailed: () => void }) => (
    <button data-whole={cleaned.html} onClick={onFailed} />
  ),
}));
vi.mock("./useFeedPage", () => ({
  useFeedPage: (_environment: unknown, page?: { attachmentId: string }) =>
    page === undefined ? null : pages.get(page.attachmentId),
}));
vi.mock("./useFeedWriting", () => ({ useFeedWriting: () => true }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "request-1" }));
vi.mock("../../state/use-composer-drafts", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  const { Atom } = await import("effect/reactivity");
  const { appAtomRegistry } = await import("../../state/atom-registry");
  type Draft = { text: string; feedRequest?: { id: string; texts: readonly string[] } };
  const composerDraftsAtom = Atom.make<Record<string, Draft>>({}).pipe(Atom.keepAlive);
  const read = (key: string) => appAtomRegistry.get(composerDraftsAtom)[key] ?? { text: "" };
  const write = (key: string, draft: Draft) =>
    appAtomRegistry.set(composerDraftsAtom, {
      ...appAtomRegistry.get(composerDraftsAtom),
      [key]: draft,
    });
  return {
    composerDraftsAtom,
    ensureComposerDraftsLoaded: () => {},
    getComposerDraftSnapshot: read,
    setComposerDraftText: (key: string, text: string) => write(key, { ...read(key), text }),
    setComposerDraftFeedRequest: (key: string, request: Draft["feedRequest"] | null) =>
      write(key, { text: read(key).text, ...(request ? { feedRequest: request } : {}) }),
    flushComposerDrafts: async () => {},
    useComposerDraft: (key: string | null) =>
      useAtomValue(composerDraftsAtom, (drafts) => drafts[key ?? ""] ?? { text: "" }),
  };
});
vi.mock("../../state/session", () => ({
  useEnvironmentScopeDenied: () => access.rights === "refused",
}));
vi.mock("../../state/feed", async () => {
  const { Atom } = await import("effect/reactivity");
  const rightsAtom = Atom.make<Rights>("granted").pipe(Atom.keepAlive);
  access.atom = rightsAtom;
  const queries = Atom.family((key: string) =>
    Atom.make((get): AsyncResult.AsyncResult<ChannelPostsPage, Error> => {
      const rights = get(rightsAtom);
      if (rights === "unknown") return AsyncResult.initial(true);
      if (rights === "refused") return AsyncResult.fail(new Error("Refused"));
      const { channelId, before, postId } = JSON.parse(key) as {
        channelId: Channel["id"];
        before?: number;
        postId?: number;
      };
      if (postId !== undefined)
        return AsyncResult.success({
          posts: [...(server.get(undefined)?.posts ?? []), ...farPosts].filter(
            ({ id }) => id === postId,
          ),
          nextCursor: null,
        });
      if (failedQueries.has(before)) return AsyncResult.fail(new Error("Offline"));
      return AsyncResult.success(
        server.get(before) ?? {
          posts: before === undefined ? [channelId === alertChannel.id ? alertPost : post] : [],
          nextCursor: null,
        },
      );
    }),
  );
  return {
    feedDispatch: {},
    feedPublish: {},
    feedPosts: ({ input }: { input: { channelId: Channel["id"]; before?: number } }) =>
      queries(JSON.stringify(input)),
  };
});
vi.mock("../../native/SelectableMarkdownText", () => ({
  useReportMarkdownStyle: () => ({}),
  SelectableMarkdownText: (props: SelectableMarkdownTextProps) => {
    expect(props.untrusted).toBe(true);
    expect(props.resolveImageSource).toBeUndefined();
    expect(props.fileEmbedLabel).toBeUndefined();
    expect(props.fileContextMenu).toBeUndefined();
    expect(props.renderImage).toBeUndefined();
    return <div data-markdown={props.markdown} data-selectable={props.selectable} />;
  },
}));

it("passes only the post body to Markdown and keeps labels literal", () => {
  const environmentId = EnvironmentId.make("test-environment");
  const feed = renderToStaticMarkup(
    <FeedSheet
      environments={[
        {
          environmentId,
          label: "Example",
          channels: AsyncResult.success([channel]),
          legacy: false,
          canManage: false,
          inbox: null,
          failed: false,
          canUpdate: false,
          hasMuteTimes: true,
        },
      ]}
      offline={[]}
      onClose={() => {}}
      onLegacy={() => {}}
    />,
  );
  const timeline = renderToStaticMarkup(
    <FeedTimeline
      connected
      gone={false}
      page={null}
      onPage={() => {}}
      channel={channel}
      environmentId={environmentId}
      canManage={false}
      onThread={() => {}}
    />,
  );
  expect(feed).toContain("Channel &lt;b&gt;name&lt;/b&gt;");
  expect(timeline).toContain("Post **title**");
  expect(timeline).toContain("<span>example.test</span><span>Link &lt;b&gt;label&lt;/b&gt;</span>");
  expect(timeline).toContain('data-markdown="Markdown **body**');
});

it("keeps the read-only timeline visible without write controls or a read dispatch", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const container = document.createElement("div");
  const root = createRoot(container);
  const environment = {
    environmentId,
    label: "Example",
    channels: AsyncResult.success([channel]),
    legacy: false,
    canManage: false,
    inbox: null,
    failed: false,
    canUpdate: false,
    hasMuteTimes: true,
  };
  const render = (channelList: typeof environment.channels, canManage: boolean) =>
    act(async () =>
      root.render(
        <FeedSheet
          environments={[{ ...environment, channels: channelList, canManage }]}
          offline={[]}
          onClose={() => {}}
          onLegacy={() => {}}
        />,
      ),
    );
  await render(environment.channels, false);
  expect(container.textContent).not.toContain("New channel");
  expect(container.textContent).not.toContain("Back");
  const row = container.querySelector("button");
  expect(row).not.toBeNull();
  await act(async () => row?.click());
  expect(container.textContent).toContain("Review the latest report.");
  expect(container.textContent).toContain("Flagged");
  expect(container.textContent).toContain("Show full");
  const preview = container.querySelector("[data-markdown]");
  const markdown = preview?.getAttribute("data-markdown");
  expect(markdown?.length).toBeLessThan(post.body.length);
  expect(markdown?.endsWith("\n```")).toBe(true);
  expect(preview?.getAttribute("data-selectable")).toBe("false");
  expect(preview?.closest('[data-pointer-events="none"]')).not.toBeNull();
  expect(preview?.closest('[aria-hidden="true"]')).toBeNull();
  expect(container.textContent).toContain("Needs acknowledgment");
  expect(container.textContent).not.toContain("Settings");
  expect(container.textContent).toContain("Copy");
  expect(container.textContent).not.toContain("Delete post");
  expect(container.textContent).not.toContain("Acknowledge");
  expect(updateFeed).not.toHaveBeenCalled();
  await act(async () => list.shows([post.id]));
  expect(updateFeed).not.toHaveBeenCalled();
  await render(environment.channels, true);
  expect(updateFeed).toHaveBeenCalledWith(environmentId, {
    type: "channel.mark-read",
    channelId: channel.id,
    postId: post.id,
  });
  expect(container.textContent).toContain("Delete post");
  // What the post waits for is a button on it, so its menu does not repeat it.
  expect(
    [...container.querySelectorAll("button")].filter((item) => item.textContent === "Acknowledge"),
  ).toHaveLength(1);
  await render(AsyncResult.success([]), false);
  expect(container.textContent).not.toContain("Back");
  await act(async () => root.unmount());
});

it("keeps each Feed page in one scrollable beneath the sheet header, with the timeline's controls pinned below it", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <FeedSheet
        environments={[
          {
            environmentId: EnvironmentId.make("test-environment"),
            label: "Example",
            channels: AsyncResult.success([channel]),
            legacy: false,
            canManage: true,
            inbox: null,
            failed: false,
            canUpdate: false,
            hasMuteTimes: true,
          },
        ]}
        offline={[]}
        onClose={() => {}}
        onLegacy={() => {}}
      />,
    ),
  );
  const page = () => {
    const sheet = container.querySelector("[data-sheet]");
    expect(sheet?.children).toHaveLength(1);
    const scrolls = sheet?.querySelectorAll("[data-scroll]");
    expect(scrolls).toHaveLength(1);
    return scrolls?.[0];
  };
  // A timeline opens scrolled to its end, so its controls sit after the list, outside it.
  const pinned = () => {
    const scroll = page();
    expect(scroll?.hasAttribute("data-scroll")).toBe(true);
    const controls = scroll?.parentElement?.nextElementSibling;
    expect(controls).toBeTruthy();
    return controls;
  };
  const click = async (label: string) => {
    const target = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.startsWith(label),
    );
    expect(target).toBeDefined();
    await act(async () => target?.click());
  };
  expect(container.textContent).toContain("New channel");
  expect(container.textContent).not.toContain("Header back");
  await click(channel.name);
  expect(page()?.textContent).not.toContain("Back");
  expect(pinned()?.textContent).not.toContain("Settings");
  expect(page()?.textContent).toContain("Review the latest report.");
  await click("Settings");
  expect(page()?.getAttribute("data-avoids-keyboard")).toBe("true");
  await click("Header back");
  expect(page()?.textContent).toContain("Review the latest report.");
  await click("Header back");
  expect(container.textContent).toContain("New channel");
  await act(async () => root.unmount());
});

vi.mock("../../state/entities", () => ({
  useThreadShell: (ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref?.environmentId === "environment-with-title" && ref.threadId === "mcp:override-issuer"
      ? { title: "Release coordination" }
      : null,
}));

it.each([
  ["environment-with-title", "Release coordination"],
  ["environment-without-title", "Agent"],
])("labels override alerts using the issuer shell in %s", async (environment, label) => {
  const environmentId = EnvironmentId.make(environment);
  const threadId = ThreadId.make("mcp:override-issuer");
  const authorId = `agent:${threadId}`;
  server.set(undefined, {
    posts: [
      {
        ...alertPost,
        author: { kind: "agent", id: authorId },
        alert: { ...alertPost.alert!, threadId, requiresAcknowledgment: true },
      },
    ],
    nextCursor: null,
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const onThread = vi.fn();
  const registry = AtomRegistry.make();
  try {
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={() => {}}
            channel={{ ...alertChannel, readThroughPostId: alertPost.id }}
            environmentId={environmentId}
            canManage
            onThread={onThread}
          />
        </RegistryContext.Provider>,
      ),
    );
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((item) => item.textContent === label);
    expect(container.textContent).toContain(`${label} ·`);
    expect(container.textContent).not.toContain(authorId);
    await act(async () => button("Open thread")?.click());
    expect(onThread).toHaveBeenCalledWith({ environmentId, threadId });
    await act(async () => button("Acknowledge")?.click());
    expect(updateFeed).toHaveBeenCalledWith(environmentId, {
      type: "channel.post-action",
      channelId: alertChannel.id,
      postId: alertPost.id,
      action: { type: "acknowledge" },
    });
  } finally {
    await act(async () => root.unmount());
    registry.dispose();
  }
});

it("offers the existing snooze durations before dispatching the selected one", async () => {
  vi.mocked(updateFeed).mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("test-environment");
  await act(async () =>
    root.render(
      <FeedTimeline
        connected
        gone={false}
        page={null}
        onPage={() => {}}
        channel={{ ...alertChannel, readThroughPostId: post.id }}
        environmentId={environmentId}
        canManage
        onThread={() => {}}
      />,
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  const snooze = button("Snooze");
  expect(snooze).toBeDefined();
  await act(async () => snooze?.click());
  expect(updateFeed).not.toHaveBeenCalled();
  expect(button("In 1 hour")).toBeDefined();
  expect(button("Tomorrow")).toBeDefined();
  const week = button("In 7 days");
  expect(week).toBeDefined();
  await act(async () => week?.click());
  expect(updateFeed).toHaveBeenCalledWith(environmentId, {
    type: "channel.post-action",
    channelId: alertChannel.id,
    postId: alertPost.id,
    action: { type: "snooze", until: expect.any(String) },
  });
  await act(async () => root.unmount());
});

it("shows a snoozed alert in All the moment its snooze ends, not at the next minute", async () => {
  vi.useFakeTimers();
  const minute = Date.parse("2026-12-01T12:00:00Z");
  vi.setSystemTime(minute + 10_000);
  clock.minute = minute;
  const snoozed = (id: number, offsetMs: number): ChannelPost => ({
    ...alertPost,
    id,
    alert: { ...alertPost.alert!, snoozedUntil: new Date(minute + offsetMs).toISOString() },
  });
  server.set(undefined, { posts: [snoozed(2, 45_000), snoozed(1, 30_000)], nextCursor: null });
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FeedTimeline
          connected
          gone={false}
          page={null}
          onPage={() => {}}
          channel={alertChannel}
          environmentId={EnvironmentId.make("test-environment")}
          canManage={false}
          onThread={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  const shown = () =>
    [...container.querySelectorAll("[data-post]")].map((row) => row.getAttribute("data-post"));
  expect(shown()).toEqual([]);
  await act(async () => vi.advanceTimersByTime(20_000));
  expect(shown()).toEqual(["1"]);
  await act(async () => vi.advanceTimersByTime(15_000));
  expect(shown()).toEqual(["1", "2"]);
  await act(async () => root.unmount());
  registry.dispose();
  vi.useRealTimers();
});

it("shows a folded report's count and last time in its post line", () => {
  const lastSeenAt = "2026-12-01T03:30:00Z";
  server.set(undefined, {
    posts: [{ ...post, repeat: { occurrences: 4, lastSeenAt } }],
    nextCursor: null,
  });
  const registry = AtomRegistry.make();
  const timeline = renderToStaticMarkup(
    <RegistryContext.Provider value={registry}>
      <FeedTimeline
        connected
        gone={false}
        page={null}
        onPage={() => {}}
        channel={channel}
        environmentId={EnvironmentId.make("test-environment")}
        canManage={false}
        onThread={() => {}}
      />
    </RegistryContext.Provider>,
  );
  registry.dispose();
  expect(timeline).toContain(
    `Posted 4 times, last ${new Date(lastSeenAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`,
  );
});

it("says older pages may hold snoozed alerts when the loaded ones have none", async () => {
  server.set(undefined, { posts: [alertPost], nextCursor: alertPost.id });
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FeedTimeline
          connected
          gone={false}
          page={null}
          onPage={() => {}}
          channel={alertChannel}
          environmentId={EnvironmentId.make("test-environment")}
          canManage={false}
          onThread={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  const snoozed = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Snoozed",
  );
  await act(async () => snoozed?.click());
  expect(container.textContent).toContain("Load older posts to look further back.");
  expect(container.textContent).not.toContain("No snoozed alerts.");
  await act(async () => root.unmount());
  registry.dispose();
});

it("refreshes bridged posts after flagging and deletion during a gap and drops them when history shrinks", async () => {
  const registry = AtomRegistry.make();
  const element = document.createElement("div");
  const root = createRoot(element);
  const environmentId = EnvironmentId.make("test-environment");
  const page = (ids: readonly number[], nextCursor: number | null): ChannelPostsPage => ({
    posts: ids.map((id) => ({ ...post, id, flagged: false })),
    nextCursor,
  });
  const render = (postsRevision: number) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={() => {}}
            channel={{ ...channel, postsRevision, readThroughPostId: 100 }}
            environmentId={environmentId}
            canManage
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const button = (label: string, postId?: number) => {
    const scope = postId === undefined ? element : element.querySelector(`[data-post="${postId}"]`);
    return [...(scope?.querySelectorAll("button") ?? [])].find(
      (item) => item.textContent === label,
    );
  };
  const click = async (label: string, postId?: number) => {
    const target = button(label, postId);
    expect(target).toBeDefined();
    await act(async () => target?.click());
  };
  const row = (id: number) => element.querySelector(`[data-post="${id}"]`);
  vi.mocked(updateFeed).mockImplementation(async (_environment, input) => {
    if (input.type !== "channel.post-action") return false;
    for (const [before, current] of server) {
      const posts =
        input.action.type === "delete"
          ? current.posts.filter(({ id }) => id !== input.postId)
          : current.posts.map((entry) =>
              entry.id === input.postId ? { ...entry, flagged: true } : entry,
            );
      server.set(before, { ...current, posts });
    }
    return true;
  });
  server.set(undefined, page([8, 7, 6], 6));
  await render(1);
  await click("Scroll to history");
  server.set(undefined, page([9, 8, 7], 7));
  server.set(9, page([8, 7, 6], 6));
  await render(2);
  expect(row(6)).not.toBeNull();
  await click("Flag", 6);
  expect(row(6)?.textContent).toContain("Flagged");
  server.set(undefined, page([20, 19, 18], 18));
  server.set(10, page([9, 8, 7], 7));
  await render(3);
  expect(button("New posts, back to latest")).toBeDefined();
  await click("Delete post", 8);
  expect(row(8)).toBeNull();
  failedQueries.add(9);
  failedQueries.add(10);
  await render(4);
  expect(row(8)).toBeNull();
  expect(row(6)?.textContent).toContain("Flagged");
  failedQueries.clear();
  server.set(9, page([7], null));
  await render(5);
  expect(row(6)).toBeNull();
  server.set(undefined, page([20], null));
  await render(6);
  expect(element.querySelectorAll("[data-post]")).toHaveLength(1);
  expect(row(20)).not.toBeNull();
  await act(async () => root.unmount());
  registry.dispose();
});

it("keeps loaded posts and retries a failed head or bridge page", async () => {
  const registry = AtomRegistry.make();
  const element = document.createElement("div");
  const root = createRoot(element);
  const page = (ids: readonly number[], nextCursor: number | null): ChannelPostsPage => ({
    posts: ids.map((id) => ({ ...post, id })),
    nextCursor,
  });
  const render = (postsRevision: number) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={() => {}}
            channel={{ ...channel, postsRevision, readThroughPostId: 100 }}
            environmentId={EnvironmentId.make("test-environment")}
            canManage={false}
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const click = async (label: string) => {
    const target = [...element.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    expect(target).toBeDefined();
    await act(async () => target?.click());
  };
  const shown = () =>
    [...element.querySelectorAll("[data-post]")].map((row) =>
      Number(row.getAttribute("data-post")),
    );
  server.set(undefined, page([8, 7, 6], 6));
  server.set(6, page([5, 4], null));
  await render(1);
  await click("Load older posts");
  expect(shown()).toEqual([4, 5, 6, 7, 8]);
  failedQueries.add(undefined);
  await render(2);
  expect(shown()).toEqual([4, 5, 6, 7, 8]);
  failedQueries.clear();
  server.set(undefined, page([9, 8, 7], 7));
  server.set(9, page([8, 7, 6], 6));
  await click("Retry loading posts");
  expect(shown()).toEqual([4, 5, 6, 7, 8, 9]);

  await click("Scroll to history");
  server.set(undefined, page([20, 19, 18], 18));
  failedQueries.add(10);
  await render(3);
  expect(shown()).toEqual([4, 5, 6, 7, 8, 9]);
  failedQueries.clear();
  server.set(10, page([9, 8, 7], 7));
  await click("Retry loading posts");
  expect(shown()).toEqual([4, 5, 6, 7, 8, 9]);
  expect(element.textContent).not.toContain("Retry loading posts");
  await act(async () => root.unmount());
  registry.dispose();
});

it("keeps every loaded page while the rights are unknown, and shows none once refused", async () => {
  const element = document.createElement("div");
  const root = createRoot(element);
  const registry = AtomRegistry.make();
  let postsRevision = 0;
  const come = (rights: Rights, page: FeedPage | null = null) => {
    access.rights = rights;
    postsRevision += 1;
    return act(async () => {
      registry.set(access.atom!, rights);
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={page}
            onPage={() => {}}
            channel={{ ...channel, postsRevision, readThroughPostId: 100 }}
            environmentId={EnvironmentId.make("test-environment")}
            canManage={false}
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      );
    });
  };
  const older = async () => {
    const target = [...element.querySelectorAll("button")].find(
      (item) => item.textContent === "Load older posts",
    );
    await act(async () => target?.click());
  };
  const rows = () => [...element.querySelectorAll("[data-post]")];
  const page = (ids: readonly number[], nextCursor: number | null): ChannelPostsPage => ({
    posts: ids.map((id) => ({ ...post, id })),
    nextCursor,
  });
  server.set(undefined, page([8, 7], 7));
  server.set(7, page([6, 5], 5));
  server.set(5, page([4, 3], null));
  await come("granted");
  await older();
  // The button above the posts stays, so they do not move.
  await come("unknown");
  expect(element.textContent).toContain("Load older posts");
  await come("granted");
  await older();
  const before = rows();
  expect(before).toHaveLength(6);
  await come("unknown");
  // The same rows, so the list has nothing to place anew.
  expect(rows()).toEqual(before);
  await come("granted");
  expect(rows()).toEqual(before);
  await come("refused");
  expect(rows()).toEqual([]);
  expect(element.textContent).toContain("This phone may no longer read posts on this computer.");
  // A connection that comes back does not bring them back before the computer allows it.
  await come("unknown");
  expect(rows()).toEqual([]);
  await come("granted");
  expect(rows()).toHaveLength(2);
  await come("granted", 8);
  await come("refused", 8);
  expect(element.innerHTML).not.toContain("Markdown **body**");
  expect(element.textContent).toContain("Could not load the post.");
  await act(async () => root.unmount());
  registry.dispose();
});

it("reads a channel as one sentence and asks for the computer of a new one", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = (label: string, over: Partial<typeof channel>) => ({
    environmentId: EnvironmentId.make(label),
    label,
    channels: AsyncResult.success([{ ...channel, ...over }]),
    legacy: false,
    canManage: true,
    inbox: null,
    failed: false,
    canUpdate: false,
    hasMuteTimes: true,
  });
  const show = (environments: ReturnType<typeof host>[], offline: string[] = []) =>
    act(async () =>
      root.render(
        <FeedSheet
          environments={environments}
          offline={offline.map((label) => ({
            environmentId: EnvironmentId.make(label),
            label,
            lastKnown: null,
          }))}
          onClose={() => {}}
          onLegacy={() => {}}
        />,
      ),
    );
  const labels = () =>
    [...container.querySelectorAll("[data-scroll] button:not([data-action])")].map((item) =>
      item.getAttribute("aria-label"),
    );
  const press = (name: string) =>
    act(async () =>
      [...container.querySelectorAll("button")].find((item) => item.textContent === name)?.click(),
    );
  const office = host("Office", { name: "Budget", unacknowledgedCount: 2 });
  const garden = host("Garden", { name: "Sensors", unacknowledgedCount: 0 });
  // With one computer its name would only lengthen every row; a saved one that is off counts too.
  await show([office]);
  expect(labels()).toEqual(["Budget, 2 to acknowledge"]);
  await show([office], ["Garden"]);
  expect(labels()).toEqual(["Budget on Office, 2 to acknowledge"]);
  await show([office, garden]);
  expect(labels()).toEqual(["Budget on Office, 2 to acknowledge", "Sensors on Garden"]);
  await press("New channel");
  expect(labels()).toContain("Office");
  expect(labels()).toContain("Garden");
  await press("Garden");
  expect(container.querySelector("[data-avoids-keyboard]")).not.toBeNull();
  await act(async () => root.unmount());
});

it("names an unreachable computer instead of asking to connect one", () => {
  const html = renderToStaticMarkup(
    <FeedSheet
      environments={[]}
      offline={[
        {
          environmentId: EnvironmentId.make("acme"),
          label: "acme",
          lastKnown: { urgent: 1, important: 0, unread: 0, legacyUnread: 0 },
        },
      ]}
      onClose={() => {}}
      onLegacy={() => {}}
    />,
  );
  expect(html).toContain("1 urgent alert was waiting when the connection was lost.");
  expect(html).not.toContain("Connect to an environment");
});

it("shows unread alerts from legacy connections beside the Feed channels", () => {
  const environmentId = EnvironmentId.make("legacy-environment");
  const html = renderToStaticMarkup(
    <FeedSheet
      environments={[
        {
          environmentId,
          label: "Example",
          channels: AsyncResult.initial(),
          legacy: true,
          canManage: false,
          inbox: { ...EMPTY_NOTIFICATION_INBOX, unreadCount: 2 },
          failed: false,
          canUpdate: false,
          hasMuteTimes: true,
        },
      ]}
      offline={[]}
      onClose={() => {}}
      onLegacy={() => {}}
    />,
  );
  expect(html).toContain("Alerts from older servers · 2 unread");
});

it("names the post and the channel in their delete confirmations", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const click = async (label: string) => {
    const target = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    expect(target).toBeDefined();
    await act(async () => target?.click());
  };
  vi.mocked(Alert.alert).mockClear();

  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FeedTimeline
          connected
          gone={false}
          page={null}
          onPage={() => {}}
          channel={channel}
          environmentId={environmentId}
          canManage
          onThread={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  await click("Delete post");
  await act(async () =>
    root.render(
      <FeedSettings
        environmentId={environmentId}
        channel={channel}
        onDone={() => {}}
        onDelete={() => {}}
      />,
    ),
  );
  await click("Delete channel");

  expect(vi.mocked(Alert.alert).mock.calls.map(([title, message]) => [title, message])).toEqual([
    ["Delete post?", "“Post **title**” will be deleted permanently."],
    ["Delete channel?", "“Channel <b>name</b>” and its posts will be deleted permanently."],
  ]);
  await act(async () => root.unmount());
  registry.dispose();
});

it("saves one choice of what counts and pops up", async () => {
  vi.mocked(updateFeed).mockClear();
  const shown = {
    ...channel,
    settings: { ...channel.settings, unreadDot: "bell-and-list" as const },
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <FeedSettings
        environmentId={EnvironmentId.make("test-environment")}
        channel={shown}
        onDone={() => {}}
        onDelete={() => {}}
      />,
    ),
  );
  const buttons = () => [...container.querySelectorAll("button")];
  const press = (label: string) =>
    act(async () =>
      buttons()
        .find((button) => button.textContent === label)!
        .click(),
    );
  expect(buttons().map((button) => button.textContent)).not.toContain("Raise the bell · Off");
  await press("Only for me");
  await press("Desktop notifications · Off");
  await press("Save");
  expect(updateFeed).toHaveBeenCalledWith(
    "test-environment",
    expect.objectContaining({
      type: "channel.set-settings",
      settings: expect.objectContaining({
        unreadDot: "list-only",
        dotWhenUnmuted: "list-only",
        notify: "failures-and-warnings",
        raiseBell: channel.settings.raiseBell,
      }),
    }),
  );
  await act(async () => root.unmount());
});

it("says why messages wait, lets the thread go on and opens the one without a folder", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const onThread = vi.fn();
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (shown: Channel, canManage: boolean) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={() => {}}
            channel={shown}
            environmentId={environmentId}
            canManage={canManage}
            onThread={onThread}
          />
        </RegistryContext.Provider>,
      ),
    );
  const press = (label: string) =>
    act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === label)
        ?.click(),
    );
  const waiting = { ...channel, listenerPausedAfter: 10, listenerWithoutFolder: "front-desk" };
  await render(waiting, true);
  expect(container.textContent).toContain("paused after 10 messages without you.");
  expect(container.textContent).not.toContain("desktop app");
  expect(container.textContent).toContain("because its folder could not be set up.");
  await press("Let it go on");
  expect(updateFeed).toHaveBeenCalledWith(environmentId, {
    type: "channel.resume-listener",
    channelId: channel.id,
  });
  await press("Open thread");
  expect(onThread).toHaveBeenCalledWith({
    environmentId,
    threadId: ThreadId.make("front-desk"),
  });
  await render(waiting, false);
  expect(container.textContent).toContain("You can let it go on in the desktop app.");
  expect(container.textContent).not.toContain("Let it go on");
  expect(container.textContent).toContain("Open thread");
  await render(channel, true);
  expect(container.textContent).not.toContain("paused after");
  expect(container.textContent).not.toContain("Messages wait.");
  await act(async () => root.unmount());
  registry.dispose();
});

it("answers a post, and keeps the text through a lost connection, a like answer and the post's deletion", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const container = document.createElement("div");
  const root = createRoot(container);
  const reply = {
    id: 1,
    author: { kind: "user" as const, id: "local-user" },
    body: "First answer",
    createdAt: "2026-12-01T00:05:00Z",
    origin: "here" as const,
  };
  server.set(undefined, { posts: [{ ...post, replies: [reply] }], nextCursor: null });
  const render = (environments: "here" | "away", revision: number) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <FeedSheet
            environments={
              environments === "away"
                ? []
                : [
                    {
                      environmentId,
                      label: "Example",
                      channels: AsyncResult.success([{ ...channel, postsRevision: revision }]),
                      legacy: false,
                      canManage: true,
                      inbox: null,
                      failed: false,
                      canUpdate: false,
                      hasMuteTimes: true,
                    },
                  ]
            }
            offline={[]}
            onClose={() => {}}
            onLegacy={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((element) =>
      (element.textContent || element.ariaLabel || "").includes(label),
    )!;
  const field = () =>
    container.querySelector<HTMLInputElement>('[aria-label="Answer Post **title**"]')!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field(),
        text,
      );
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  await render("here", 1);
  await act(async () => button(channel.name).click());
  await act(async () => button("1 answer").click());
  expect(container.innerHTML).toContain('data-markdown="First answer"');

  vi.mocked(runAtomCommand).mockResolvedValue(
    AsyncResult.failure(Cause.fail({ _tag: "RpcClientError" })) as never,
  );
  await type("Forty left?");
  await act(async () => button("Send answer").click());
  expect(vi.mocked(runAtomCommand).mock.lastCall?.[2]).toEqual({
    environmentId,
    input: {
      type: "channel.post-action",
      channelId: channel.id,
      postId: post.id,
      action: { type: "reply", body: "Forty left?", requestId: "request-1" },
    },
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("connection was lost");

  // The computer goes away: the post, its answers and the text stay.
  await render("away", 1);
  expect(field().value).toBe("Forty left?");
  expect(container.innerHTML).toContain('data-markdown="First answer"');

  // The same words from another device are no proof that this send arrived.
  server.set(undefined, {
    posts: [{ ...post, replies: [reply, { ...reply, id: 2, body: "Forty left?" }] }],
    nextCursor: null,
  });
  await render("here", 2);
  expect(field().value).toBe("Forty left?");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("not appear twice");

  // Another device deletes the post: the text stays, to read and to copy.
  server.set(undefined, { posts: [], nextCursor: null });
  await render("here", 3);
  expect(field().value).toBe("Forty left?");
  expect(container.textContent).toContain("This post was deleted, so your answer can’t be sent.");
  expect(container.innerHTML).toContain('data-markdown="First answer"');
  expect(button("Send answer")).toBeUndefined();
  await act(async () => button("Copy your answer").click());
  expect(copyTextWithHaptic).toHaveBeenCalledWith("Forty left?");
  await act(async () => root.unmount());
});

it("writes a new post that survives closing the page, and refuses to queue it without a connection", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const container = document.createElement("div");
  const root = createRoot(container);
  const environment = {
    environmentId,
    label: "Example",
    channels: AsyncResult.success([channel]),
    legacy: false,
    canManage: true,
    inbox: null,
    failed: false,
    canUpdate: false,
    hasMuteTimes: true,
  };
  const render = (connected: boolean) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <FeedSheet
            environments={connected ? [environment] : []}
            offline={[]}
            onClose={() => {}}
            onLegacy={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((element) =>
      (element.textContent || element.ariaLabel || "").includes(label),
    )!;
  const field = (label: string) =>
    container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const type = (label: string, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field(label),
        text,
      );
      field(label).dispatchEvent(new Event("input", { bubbles: true }));
    });
  vi.mocked(runAtomCommand)
    .mockReset()
    .mockResolvedValue(AsyncResult.success({}) as never);
  await render(true);
  await act(async () => button(channel.name).click());
  await act(async () => button("New post in").click());
  await type("Title", "How much is left? ");
  await type("Text", "For food");
  await act(async () => button("Header back").click());
  await act(async () => button("New post in").click());
  expect(field("Title").value).toBe("How much is left? ");

  await render(false);
  await act(async () => button("Send post").click());
  expect(runAtomCommand).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("not connected");
  expect(field("Text").value).toBe("For food");

  await render(true);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => button("Send post").click());
  expect(vi.mocked(runAtomCommand).mock.lastCall?.[2]).toEqual({
    environmentId,
    input: {
      name: channel.name,
      channelId: channel.id,
      title: "How much is left?",
      body: "For food",
      requestId: "request-1",
    },
  });
  expect(field("Title")).toBeNull();
  await act(async () => button("New post in").click());
  expect(field("Title").value).toBe("");

  // A slow send ends after its page closed: the page opened since stays.
  let finish = () => {};
  vi.mocked(runAtomCommand).mockImplementation((async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return AsyncResult.success({});
  }) as never);
  await type("Title", "And rent?");
  await act(async () => button("Send post").click());
  await act(async () => button("Header back").click());
  await act(async () => button("Answer").click());
  await act(async () => finish());
  expect(container.querySelector('[aria-label="Answer Post **title**"]')).not.toBeNull();

  // The channel is deleted while a post is written in it.
  await act(async () => button("Header back").click());
  await act(async () => button("New post in").click());
  await type("Title", "Too late");
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <FeedSheet
          environments={[{ ...environment, channels: AsyncResult.success([]) }]}
          offline={[]}
          onClose={() => {}}
          onLegacy={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  expect(field("Title").value).toBe("Too late");
  expect(container.textContent).toContain("This channel was deleted");
  await act(async () => button("Copy post").click());
  expect(copyTextWithHaptic).toHaveBeenLastCalledWith("Too late");
  await act(async () => button("Header back").click());
  expect(field("Title")).toBeNull();
  await act(async () => root.unmount());
});

it("runs what an open menu showed, or nothing when the post no longer offers it", async () => {
  const environmentId = EnvironmentId.make("test-environment");
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const show = (acknowledgedAt: string | null, postsRevision: number) => {
    server.set(undefined, { posts: [{ ...post, acknowledgedAt }], nextCursor: null });
    return act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={() => {}}
            channel={{ ...channel, postsRevision, readThroughPostId: post.id }}
            environmentId={environmentId}
            canManage
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  };
  const shown = (label: string) =>
    [...container.querySelectorAll<HTMLElement>("[data-action]")].find(
      (item) => item.textContent === label,
    )!.dataset.action!;
  const tap = (event: string) =>
    act(async () => menus.get(`Actions for ${post.title}`)!({ nativeEvent: { event } }));

  await show("2026-12-01T01:00:00Z", 1);
  const [unflag, unacknowledge] = [shown("Undo flag"), shown("Undo acknowledge")];
  // Another device takes the acknowledgment back while the menu is open.
  await show(null, 2);
  vi.mocked(Alert.alert).mockClear();
  await tap(unflag);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(vi.mocked(updateFeed).mock.calls).toEqual([
    [environmentId, expect.objectContaining({ action: { type: "unflag" } })],
  ]);
  await tap(unacknowledge);
  expect(updateFeed).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  registry.dispose();
});

it("keeps asking for the computer while one comes and goes, and creates the channel on the chosen one", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const host = (label: string) => ({
    environmentId: EnvironmentId.make(label),
    label,
    channels: AsyncResult.success([]),
    legacy: false,
    canManage: true,
    inbox: null,
    failed: false,
    canUpdate: false,
    hasMuteTimes: true,
  });
  const show = (...hosts: string[]) =>
    act(async () =>
      root.render(
        <FeedSheet
          environments={hosts.map(host)}
          offline={[]}
          onClose={() => {}}
          onLegacy={() => {}}
        />,
      ),
    );
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (item) => item.textContent === name || item.ariaLabel === name,
    );
  const press = (name: string) => act(async () => button(name)!.click());
  const asks = () => container.textContent.includes("On which computer");
  const name = () => container.querySelector<HTMLInputElement>('[aria-label="Channel name"]');

  await show("Office", "Garden");
  await press("New channel");
  await show("Garden");
  expect(asks()).toBe(true);
  expect(button("Office")).toBeUndefined();
  await press("Header back");
  await show("Office", "Garden");
  expect(asks()).toBe(false);

  await press("New channel");
  await press("Garden");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      name(),
      "Sensors",
    );
    name()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The chosen computer goes and comes back: the form and what was typed stay.
  await show("Office");
  await show("Office", "Garden");
  expect(name()?.value).toBe("Sensors");
  vi.mocked(updateFeed).mockResolvedValue(true);
  await press("Create channel");
  expect(updateFeed).toHaveBeenCalledExactlyOnceWith(EnvironmentId.make("Garden"), {
    type: "channel.create",
    name: "Sensors",
  });
  expect(asks()).toBe(false);
  await act(async () => root.unmount());
});

it("shows a post's page once it is ready, and its text until then", () => {
  pages.set("ready", { html: "<p>Page</p>", links: false }).set("unreadable", null);
  const timeline = (attachmentId: string) => {
    server.set(undefined, {
      posts: [{ ...post, body: "The text", page: { attachmentId, height: 300 } }],
      nextCursor: null,
    });
    const registry = AtomRegistry.make();
    const html = renderToStaticMarkup(
      <RegistryContext.Provider value={registry}>
        <FeedTimeline
          connected
          gone={false}
          page={null}
          onPage={() => {}}
          channel={channel}
          environmentId={EnvironmentId.make("test-environment")}
          canManage={false}
          onThread={() => {}}
        />
      </RegistryContext.Provider>,
    );
    registry.dispose();
    return html;
  };
  // While the page loads, the text stands in its frame, so the list does not move when it comes.
  expect(timeline("loading")).toContain('data-frame="The text"');
  // One that cannot be shown leaves a post like any other.
  expect(timeline("unreadable")).not.toContain("data-frame");
  expect(timeline("unreadable")).toContain('data-markdown="The text"');
  expect(timeline("ready")).toContain("data-page");
  expect(timeline("ready")).not.toContain("The text");
  phone.os = "android";
  try {
    for (const page of ["loading", "ready"]) {
      expect(timeline(page)).not.toMatch(/data-page|data-frame/);
      expect(timeline(page)).toContain('data-markdown="The text"');
    }
  } finally {
    phone.os = "ios";
  }
});

it("gives up two pages that break down at the same moment", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const shown = ["first", "second"];
  for (const id of shown) pages.set(id, { html: `<p>${id}</p>`, links: false });
  server.set(undefined, {
    posts: shown.map((attachmentId, index) => ({
      ...post,
      id: post.id + index,
      body: `Text of ${attachmentId}`,
      page: { attachmentId, height: 300 },
    })),
    nextCursor: null,
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FeedTimeline
          connected
          gone={false}
          page={null}
          onPage={() => {}}
          channel={channel}
          environmentId={EnvironmentId.make("test-environment")}
          canManage={false}
          onThread={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  const views = [...container.querySelectorAll<HTMLElement>("[data-page]")];
  expect(views).toHaveLength(2);
  // The system can end the web process of both views at once.
  await act(async () => views.forEach((view) => view.click()));
  expect(container.querySelector("[data-page]")).toBeNull();
  for (const id of shown) expect(container.innerHTML).toContain(`data-markdown="Text of ${id}"`);
  await act(async () => root.unmount());
  registry.dispose();
});

it("opens only the pages near the screen, and keeps the frames of the rest", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  // Newest first, as the server sends them: 6 stands at the end of the list.
  const ids = [6, 5, 4, 3, 2, 1];
  for (const id of ids) pages.set(`page-${id}`, { html: String(id), links: false });
  server.set(undefined, {
    posts: ids.map((id) => ({
      ...post,
      id,
      body: `Text ${id}`,
      page: { attachmentId: `page-${id}`, height: 300 },
    })),
    nextCursor: null,
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FeedTimeline
          connected
          gone={false}
          page={null}
          onPage={() => {}}
          channel={channel}
          environmentId={EnvironmentId.make("test-environment")}
          canManage={false}
          onThread={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  const open = () =>
    [...container.querySelectorAll("[data-page]")].map((page) => page.getAttribute("data-page"));
  expect(open()).toEqual(["5", "6"]);
  await act(async () => list.shows([2, 3]));
  expect(open()).toEqual(["1", "2", "3", "4"]);
  expect(container.querySelectorAll("[data-frame]")).toHaveLength(2);
  await act(async () => root.unmount());
  registry.dispose();
});

it("starts the list again at its end when a page fails there, and once only", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  pages.delete("failing");
  server.set(undefined, {
    posts: [{ ...post, body: "The text", page: { attachmentId: "failing", height: 300 } }],
    nextCursor: null,
  });
  const scroller = () => container.querySelector("[data-scroll]");
  const render = (revision: number) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={() => {}}
            channel={{ ...channel, postsRevision: revision }}
            environmentId={EnvironmentId.make("test-environment")}
            canManage={false}
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  await render(1);
  const first = scroller();
  expect(container.innerHTML).toContain("data-frame");
  pages.set("failing", null);
  await render(2);
  const second = scroller();
  expect(second).not.toBe(first);
  expect(container.innerHTML).not.toContain("data-frame");
  await render(3);
  expect(scroller()).toBe(second);
  await act(async () => root.unmount());
  registry.dispose();
});

it("opens a page over the whole sheet, and goes back to where it was opened", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  pages.set("whole", { html: "<p>Page</p>", links: false });
  server.set(undefined, {
    posts: [{ ...post, body: "The text", page: { attachmentId: "whole", height: 320 } }],
    nextCursor: null,
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <FeedSheet
          environments={[
            {
              environmentId: EnvironmentId.make("test-environment"),
              label: "Example",
              channels: AsyncResult.success([channel]),
              legacy: false,
              canManage: true,
              inbox: null,
              failed: false,
              canUpdate: false,
              hasMuteTimes: true,
            },
          ]}
          offline={[]}
          onClose={() => {}}
          onLegacy={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  const press = (label: string, last = false) =>
    act(async () => {
      const found = [...container.querySelectorAll("button")].filter((button) =>
        (button.textContent || button.ariaLabel || "").includes(label),
      );
      found.at(last ? -1 : 0)?.click();
    });
  const whole = () => container.querySelector<HTMLElement>("[data-whole]");
  await press(channel.name);
  await press("Show all");
  expect(whole()?.dataset.whole).toBe("<p>Page</p>");
  await press("Header back");
  expect(whole()).toBeNull();
  await press("Answer");
  await press("Show all", true);
  expect(whole()).not.toBeNull();
  await press("Header back");
  expect(whole()).toBeNull();
  expect(container.querySelector('[aria-label="Answer Post **title**"]')).not.toBeNull();
  // A page that breaks down there gives way to the post's text.
  await press("Show all", true);
  await act(async () => whole()?.click());
  expect(whole()).toBeNull();
  expect(container.innerHTML).toContain('data-markdown="The text"');
  await act(async () => root.unmount());
});

it("opens at the first unread post, and reads only as far as posts were seen", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const page = (ids: readonly number[], nextCursor: number | null): ChannelPostsPage => ({
    posts: ids.map((id) => ({ ...post, id })),
    nextCursor,
  });
  const environmentId = EnvironmentId.make("test-environment");
  const read = () =>
    vi
      .mocked(updateFeed)
      .mock.calls.flatMap(([, input]) =>
        input.type === "channel.mark-read" ? [input.postId] : [],
      );
  const render = (
    readThroughPostId: number,
    postsRevision = 1,
    over: FeedPage | null = null,
    connected = true,
  ) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected={connected}
            gone={false}
            page={over}
            onPage={() => {}}
            channel={{ ...channel, readThroughPostId, postsRevision }}
            environmentId={environmentId}
            canManage
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const scroller = () => container.querySelector<HTMLElement>("[data-scroll]");
  // The unread ones reach past the newest page, so the one before it is loaded first.
  server.set(undefined, page([9, 8, 7], 7));
  server.set(7, page([6, 5, 4], 4));
  await render(4);
  expect(scroller()?.dataset.startsAt).toBe("5");
  // Opening it reads nothing.
  expect(read()).toEqual([]);
  await act(async () => list.shows([5, 6]));
  expect(read()).toEqual([6]);
  await render(6, 2);
  // A fast scroll shows only some of the posts it passes.
  await act(async () => list.shows([8]));
  expect(read()).toEqual([6, 8]);
  // New ones pass by under something that stands over the channel: nobody saw them.
  server.set(undefined, page([12, 11, 10, 9], 9));
  server.set(9, page([8, 7, 6], 6));
  for (const over of ["new", 8, { whole: 8, back: null }] as const) {
    await render(8, 3, over);
    await act(async () => list.shows([10, 11]));
    await act(async () => list.shows([8]));
    await render(8, 3);
    expect(read()).toEqual([6, 8]);
  }
  // What the list shows when it is back counts.
  await render(8, 3, "new");
  await act(async () => list.shows([9]));
  expect(read()).toEqual([6, 8]);
  await render(8, 3);
  expect(read()).toEqual([6, 8, 9]);
  // One that comes while the app is covered or in the background counts once the user is back.
  app.active = false;
  await render(9, 3);
  await act(async () => list.shows([10]));
  expect(read()).toEqual([6, 8, 9]);
  app.active = true;
  await render(9, 3);
  expect(read()).toEqual([6, 8, 9, 10]);
  // Read while the computer is away, it is told once the computer is back.
  await render(10, 4, null, false);
  await act(async () => list.shows([11]));
  expect(read()).toEqual([6, 8, 9, 10]);
  await render(10, 4);
  expect(read()).toEqual([6, 8, 9, 10, 11]);
  await act(async () => root.unmount());
  registry.dispose();
});

it("marks all posts read, goes to the newest, and never acknowledges one", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("test-environment");
  const waiting = [4, 3, 2, 1].map((id) => ({ ...alertPost, id }));
  server.set(undefined, { posts: waiting, nextCursor: null });
  const render = (props: { canManage?: boolean; connected?: boolean; read?: number } = {}) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected={props.connected ?? true}
            gone={false}
            page={null}
            onPage={() => {}}
            channel={{ ...alertChannel, readThroughPostId: props.read ?? 1 }}
            environmentId={environmentId}
            canManage={props.canManage ?? true}
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const button = () =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === "Mark all read");
  const scroller = () => container.querySelector<HTMLElement>("[data-scroll]");
  const choose = (filter: string) =>
    act(async () =>
      container.querySelector<HTMLButtonElement>(`[data-action="${filter}"]`)?.click(),
    );
  await render();
  expect(scroller()?.dataset.startsAt).toBe("2");
  await act(async () => list.shows([2]));
  expect(button()).toBeDefined();
  await render({ canManage: false });
  expect(button()).toBeUndefined();
  await render({ connected: false });
  expect(button()).toBeUndefined();
  await render();
  await choose("flagged");
  await act(async () => list.shows([2]));
  expect(button()).toBeUndefined();
  await choose("all");
  await act(async () => list.shows([2]));
  vi.mocked(updateFeed).mockClear();
  // Refused, it stays where it is and can be tried again.
  await act(async () => button()?.click());
  expect(scroller()?.dataset.startsAt).toBe("2");
  vi.mocked(updateFeed).mockResolvedValue(true);
  await act(async () => button()?.click());
  const read = {
    type: "channel.mark-read",
    channelId: alertChannel.id,
    postId: 4,
    everything: true,
  };
  expect(vi.mocked(updateFeed).mock.calls).toEqual([
    [environmentId, read, false],
    [environmentId, read, false],
  ]);
  expect(scroller()?.dataset.startsAt).toBeUndefined();
  await render({ read: 4 });
  expect(button()).toBeUndefined();
  expect(container.textContent).toContain("Acknowledge");
  await act(async () => root.unmount());
  registry.dispose();
});

it("mutes a channel from its row and its own menu, and says until when", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-01T10:00:00Z"), toFake: ["Date"] });
  clock.minute = Date.parse("2026-12-01T10:00:00Z");
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("mute-environment");
  const show = (item: Channel, hasMuteTimes = true) =>
    act(async () =>
      root.render(
        <FeedSheet
          environments={[
            {
              environmentId,
              label: "Example",
              channels: AsyncResult.success([item]),
              legacy: false,
              canManage: true,
              hasMuteTimes,
              inbox: null,
              failed: false,
              canUpdate: false,
            },
          ]}
          offline={[]}
          onClose={() => {}}
          onLegacy={() => {}}
        />,
      ),
    );
  const labels = (attribute: string) =>
    [...container.querySelectorAll(`[${attribute}]`)].map(({ textContent }) => textContent);
  const press = (attribute: string, label: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>(`[${attribute}]`)]
        .find(({ textContent }) => textContent === label)
        ?.click(),
    );
  const mute = (forMinutes: number | "forever" | null) =>
    expect(updateFeed).toHaveBeenLastCalledWith(environmentId, {
      type: "channel.mute",
      channelId: channel.id,
      forMinutes,
    });
  const lengths = ["Mute channel", "1 hour", "8 hours", "24 hours", "Until I turn it back on"];
  await show(channel);
  expect(labels("data-action")).toEqual(lengths);
  await press("data-action", "Mute channel");
  mute("forever");
  await press("data-action", "8 hours");
  mute(480);

  const mutedUntil = new Date(2026, 11, 1, 14, 30).toISOString();
  const muted: Channel = {
    ...channel,
    mutedUntil,
    settings: { ...channel.settings, unreadDot: "muted" },
  };
  await show(muted);
  expect(container.textContent).toMatch(/Muted until 2:30\sPM/);
  expect(labels("data-action")).toEqual(["Unmute channel"]);
  await act(async () =>
    container.querySelector<HTMLButtonElement>(`[aria-label^="${channel.name}"]`)?.click(),
  );
  expect(labels("data-open-menu")).toEqual(["Settings", "Unmute channel"]);
  await press("data-open-menu", "Unmute channel");
  mute(null);
  await show(channel);
  expect(labels("data-open-menu")).toEqual(["Settings", ...lengths]);
  // An older server knows only the setting.
  await show(channel, false);
  expect(labels("data-open-menu")).toEqual(["Settings", "Mute channel"]);
  await press("data-open-menu", "Mute channel");
  expect(updateFeed).toHaveBeenLastCalledWith(environmentId, {
    type: "channel.set-settings",
    channelId: channel.id,
    settings: { ...channel.settings, unreadDot: "muted" },
  });
  await act(async () => root.unmount());
  vi.useRealTimers();
});

it("says what was not sent, leads there, and keeps it in reach while the computer is away", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("unsent-environment");
  const show = (state: "here" | "away" | "deleted") =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <FeedSheet
            environments={
              state === "away"
                ? []
                : [
                    {
                      environmentId,
                      label: "Example",
                      channels: AsyncResult.success(state === "here" ? [channel] : []),
                      legacy: false,
                      canManage: true,
                      inbox: null,
                      failed: false,
                      canUpdate: false,
                      hasMuteTimes: true,
                    },
                  ]
            }
            offline={state === "away" ? [{ environmentId, label: "Example", lastKnown: null }] : []}
            onClose={() => {}}
            onLegacy={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((element) =>
      `${element.ariaLabel ?? ""} ${element.textContent}`.includes(label),
    );
  const press = (label: string) => act(async () => button(label)?.click());
  const title = () => container.querySelector<HTMLInputElement>('[aria-label="Title"]');
  server.set(undefined, { posts: [post], nextCursor: null });
  const [titleKey] = feedPostDraftKeys(environmentId, channel.id);
  await show("here");
  expect(button(channel.name)?.ariaLabel).not.toContain("not sent");
  await act(async () => setComposerDraftText(titleKey, "A new bike?"));
  expect(button(channel.name)?.ariaLabel).toContain(", not sent");
  await press(channel.name);
  await press("Not sent: A new bike?");
  expect(title()?.value).toBe("A new bike?");
  await press("Header back");
  await press("Header back");

  // Its computer goes to sleep: the channel is gone from the list, the text is not.
  await act(async () => root.render(null));
  await show("away");
  expect(button(channel.name)?.textContent).toContain("A new bike?");
  expect(button(channel.name)?.ariaLabel).toBe(`${channel.name}: A new bike?, not sent`);
  await press(channel.name);
  expect(container.textContent).toContain("Its computer is not connected.");
  await show("here");
  expect(title()?.value).toBe("A new bike?");
  await press("Header back");
  await press("Header back");

  await act(async () => setComposerDraftText(titleKey, ""));
  expect(button(channel.name)?.ariaLabel).not.toContain("not sent");
  await act(async () =>
    setComposerDraftText(feedAnswerDraftKey(environmentId, channel.id, post.id), "Gifts"),
  );
  await act(async () => root.render(null));
  await show("deleted");
  await press(channel.name);
  expect(container.textContent).toContain("Its channel was deleted");
  await press("Delete");
  expect(container.textContent).not.toContain("Gifts");
  expect(button(channel.name)).toBeUndefined();
  await act(async () => root.unmount());
});

it("says of a waiting text that it may have arrived when its sending broke off", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const environmentId = EnvironmentId.make("unsure-environment");
  const key = feedAnswerDraftKey(environmentId, channel.id, post.id);
  const show = (deleted: boolean) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={appAtomRegistry}>
          <FeedUnsentText
            unsent={{ environmentId, channelId: channel.id, page: post.id, text: "Thank you" }}
            channelDeleted={deleted}
            onDeleted={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  const request = { id: "request-1", texts: ["Thank you"], remembered: true };
  const deletes = async () => {
    vi.mocked(Alert.alert).mockClear();
    vi.mocked(Alert.alert).mockImplementationOnce(() => {});
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Delete",
    );
    await act(async () => button?.click());
    return vi.mocked(Alert.alert).mock.calls[0]?.[1];
  };
  await act(async () => setComposerDraftText(key, "Thank you"));
  await show(false);
  expect(container.textContent).not.toContain("may have arrived");
  expect(await deletes()).toContain("It was not sent");
  await act(async () => setComposerDraftFeedRequest(key, request));
  expect(container.textContent).toContain("may have arrived");
  expect(container.textContent).toContain("it will not appear twice");
  expect(await deletes()).toContain("may have arrived");
  // Changed since, or first tried on a server that keeps no record, it could appear twice.
  await act(async () => setComposerDraftFeedRequest(key, { ...request, remembered: false }));
  expect(container.textContent).toContain("may have arrived");
  expect(container.textContent).not.toContain("twice");
  await show(true);
  expect(container.textContent).toContain("Its channel was deleted");
  expect(container.textContent).toContain("may have arrived");
  await act(async () => setComposerDraftFeedRequest(key, null));
  await act(async () => root.unmount());
});

/** A channel with answers, on fake timers. */
function answersChannel() {
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make("test-environment");
  const onPage = vi.fn();
  let revision = 0;
  const show = async (
    posts: readonly ChannelPost[],
    unreadAnswers?: Channel["unreadAnswers"],
    over: FeedPage | null = null,
    readThroughPostId = 9,
  ) => {
    server.set(undefined, { posts, nextCursor: null });
    revision += 1;
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={over}
            onPage={onPage}
            channel={{
              ...channel,
              readThroughPostId,
              postsRevision: revision,
              ...(unreadAnswers && { unreadAnswers }),
            }}
            environmentId={environmentId}
            canManage
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  };
  const page = () => container.querySelector("[data-answers]");
  return {
    container,
    onPage,
    show,
    page,
    /** One answer in the answers page. */
    row: (text: string) =>
      [...measured.keys()].findLast(
        (item) => item.tagName === "DIV" && page()?.contains(item) && item.innerHTML.includes(text),
      ),
    /** The uncut copy of the lines under a post. */
    under: (text: string) =>
      [...measured.keys()].findLast(
        (item) =>
          item.tagName === "SPAN" && container.contains(item) && item.innerHTML.includes(text),
      ),
    /** The buttons over the list; a post's own say the same. */
    floating: () =>
      [...container.querySelectorAll("button")]
        .filter((item) => !item.closest("[data-post]"))
        .flatMap(({ textContent }) =>
          /new answer|Mark all read/.test(textContent) ? [textContent] : [],
        ),
    press: (label: string) =>
      act(async () =>
        [...container.querySelectorAll("button")]
          .findLast((item) => item.textContent === label)
          ?.click(),
      ),
    measure: (element: Element | null | undefined, event: object) =>
      act(async () => measured.get(element!)?.(event)),
    wait: (ms: number) => act(async () => vi.advanceTimersByTime(ms)),
    sent: () => {
      const calls = vi.mocked(updateFeed).mock.calls.map(([, input]) => input);
      vi.mocked(updateFeed).mockClear();
      return calls;
    },
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      registry.dispose();
      vi.useRealTimers();
    },
  };
}
const answer = (id: number, body: string, kind: "agent" | "user" = "agent"): ChannelReply => ({
  id,
  author: { kind, id: "sam" },
  body,
  createdAt: "2026-12-01T00:00:00Z",
});
const answersRead = (answerId: number, postId?: number) => ({
  type: "channel.mark-answers-read",
  channelId: channel.id,
  ...(postId === undefined ? {} : { postId }),
  answerId,
});
const question: ChannelPost = {
  ...post,
  id: 1,
  replies: [answer(3, "It is 187.70."), answer(4, "Thanks", "user"), answer(5, "Until 5.")],
  newAnswersFrom: 3,
};
const settledQuestion: ChannelPost = (({ newAnswersFrom: _seen, ...rest }) => rest)(question);
const other: ChannelPost = { ...post, id: 2 };

it("leads to new answers, and marks them until the channel closes", async () => {
  await using feed = answersChannel();
  await feed.show([other, question], { count: 2, postId: 1, answerId: 5 });
  await act(async () => list.shows([2]));
  expect(feed.container.querySelector('[data-post="1"]')?.textContent).toContain("2 new answers");
  expect(feed.floating()).toEqual(["2 new answers", "Mark all read"]);
  await feed.press("2 new answers");
  expect(feed.onPage).toHaveBeenLastCalledWith(1);
  await feed.show([other, question], { count: 2, postId: 1, answerId: 5 }, 1);
  expect(feed.row("187.70")?.textContent).toContain("New");
  expect(feed.row("Thanks")?.textContent).not.toContain("New");
  await feed.show([other, settledQuestion], undefined, 1);
  expect(feed.row("Until 5.")?.textContent).toContain("New");
  await feed.show([other, settledQuestion]);
  expect(feed.container.querySelector('[data-post="1"]')?.textContent).toContain("2 new answers");
  expect(feed.floating()).toEqual([]);
});

it("counts an answer once it stood on screen for a moment in the open app", async () => {
  await using feed = answersChannel();
  await feed.show([other, question], { count: 2, postId: 1, answerId: 5 }, 1);
  await feed.measure(feed.page(), { layout: { height: 400 } });
  await feed.measure(feed.row("187.70"), { layout: { y: 100, height: 100 } });
  await feed.measure(feed.row("Until 5."), { layout: { y: 500, height: 100 } });
  await feed.wait(299);
  expect(feed.sent()).toEqual([]);
  await feed.wait(1);
  expect(feed.sent()).toEqual([answersRead(3, 1)]);
  // Control Center comes down over the second one before its moment is over.
  await feed.measure(feed.page(), { contentOffset: { y: 250 } });
  await feed.wait(200);
  app.active = false;
  await feed.show([other, question], { count: 2, postId: 1, answerId: 5 }, 1);
  await feed.wait(1_000);
  expect(feed.sent()).toEqual([]);
  app.active = true;
  await feed.show([other, question], { count: 2, postId: 1, answerId: 5 }, 1);
  await feed.wait(299);
  expect(feed.sent()).toEqual([]);
  await feed.wait(1);
  expect(feed.sent()).toEqual([answersRead(5, 1)]);
});

it("goes to the first answer that is still new", async () => {
  await using feed = answersChannel();
  const news = { count: 1, postId: 1, answerId: 5 };
  await feed.show([other, question], { ...news, count: 2 });
  // The first one was read meanwhile.
  const half = { ...question, newAnswersFrom: 5 };
  await feed.show([other, half], news);
  await feed.show([other, half], news, 1);
  scrolled.mockClear();
  await feed.measure(feed.page(), { layout: { height: 400 } });
  await feed.measure(feed.row("187.70"), { layout: { y: 500, height: 100 } });
  await feed.measure(feed.row("Until 5."), { layout: { y: 900, height: 100 } });
  expect(scrolled.mock.calls).toEqual([[{ y: 888, animated: false }]]);
  expect(feed.row("187.70")?.textContent).toContain("New");
});

it("follows an open post that the loaded pages do not hold", async () => {
  await using feed = answersChannel();
  farPosts.push(question);
  await feed.show([other], { count: 2, postId: 1, answerId: 5 }, 1);
  expect(feed.row("Until 5.")).toBeDefined();
  farPosts[0] = { ...question, replies: [...question.replies!, answer(7, "Also on Monday.")] };
  await feed.show([other], { count: 3, postId: 1, answerId: 7 }, 1);
  expect(feed.row("Also on Monday.")).toBeDefined();
  farPosts.length = 0;
  await feed.show([other], undefined, 1);
  expect(feed.container.textContent).toContain("This post was deleted.");
  // It stays to be read, as it was last seen.
  expect(feed.row("Also on Monday.")).toBeDefined();
});

it("settles a new answer that the lines under its post hold, and leaves a way to a longer one", async () => {
  await using feed = answersChannel();
  const short: ChannelPost = { ...other, replies: [answer(6, "Done.")], newAnswersFrom: 6 };
  const long: ChannelPost = {
    ...short,
    replies: [answer(7, "Done. " + "And more. ".repeat(30))],
    newAnswersFrom: 7,
  };
  const news = { count: 1, postId: 2, answerId: 6 };
  // The channel hears of an answer before its posts are read again.
  await feed.show([other, question], news);
  await act(async () => list.shows([2]));
  expect(feed.floating()).toEqual([]);
  await feed.show([short, question], news, "new");
  // Nobody knows yet what is on screen, so nothing shows that would vanish at once.
  expect(feed.floating()).toEqual([]);
  await act(async () => list.shows([2]));
  await feed.measure(feed.under("Done."), { lines: [{}, {}] });
  await feed.wait(1_000);
  expect(feed.sent()).toEqual([]);
  await feed.show([short, question], news);
  expect(feed.floating()).toEqual([]);
  await feed.wait(299);
  expect(feed.sent()).toEqual([]);
  app.active = false;
  await feed.show([short, question], news);
  await feed.wait(1_000);
  expect(feed.sent()).toEqual([]);
  app.active = true;
  await feed.show([short, question], news);
  await feed.wait(300);
  expect(feed.sent()).toEqual([answersRead(6, 2)]);

  const later = { ...news, answerId: 7 };
  await feed.show([long, question], later);
  expect(feed.floating()).toEqual([]);
  await feed.measure(feed.under("Done."), { lines: [{}, {}, {}] });
  await feed.wait(1_000);
  expect(feed.sent()).toEqual([]);
  expect(feed.floating()).toEqual(["1 new answer", "Mark all read"]);
  // Formatting has to be opened, too.
  const formatted = { ...long, replies: [answer(7, "- Done")] };
  await feed.show([formatted, question], later);
  expect(feed.floating()).toEqual(["1 new answer", "Mark all read"]);

  // Only answers are new: they are cleared, and the list stays where it is.
  vi.mocked(updateFeed).mockResolvedValue(true);
  const scroller = feed.container.querySelector("[data-scroll]");
  await feed.press("Mark all read");
  expect(feed.sent()).toEqual([answersRead(7)]);
  expect(feed.container.querySelector("[data-scroll]")).toBe(scroller);
  await feed.show([long, question], later, null, 1);
  await act(async () => list.shows([1]));
  feed.sent();
  await feed.press("Mark all read");
  expect(feed.sent()).toEqual([
    { type: "channel.mark-read", channelId: channel.id, postId: 2, everything: true },
    answersRead(7),
  ]);
});

it("shows the newest answer under its post, and all of them one tap away", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const registry = AtomRegistry.make();
  const onPage = vi.fn();
  const answer = (id: number, author: ChannelReply["author"], body: string): ChannelReply => ({
    id,
    author,
    body,
    createdAt: "2026-12-01T00:05:00Z",
  });
  const show = (replies: readonly ChannelReply[]) => {
    server.set(undefined, { posts: [{ ...post, replies }], nextCursor: null });
    return act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <FeedTimeline
            connected
            gone={false}
            page={null}
            onPage={onPage}
            channel={{ ...channel, postsRevision: replies.length }}
            environmentId={EnvironmentId.make("test-environment")}
            canManage
            onThread={() => {}}
          />
        </RegistryContext.Provider>,
      ),
    );
  };
  const preview = () =>
    [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("187.70"),
    );
  await show([]);
  expect(container.textContent).toContain("Answer");
  await show([
    answer(1, { kind: "user", id: "me" }, "How much is left?"),
    answer(2, { kind: "system", id: "budget" }, "**187.70** is left."),
  ]);
  expect(preview()?.textContent).toMatch(/^budget\s+187\.70 is left\.$/);
  expect(container.textContent).not.toContain("How much is left?");
  expect(container.textContent).toContain("2 answers");
  await act(async () => preview()?.click());
  expect(onPage).toHaveBeenCalledWith(post.id);
  await act(async () => root.unmount());
  registry.dispose();
});
