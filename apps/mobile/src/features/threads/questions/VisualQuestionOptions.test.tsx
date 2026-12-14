import { EnvironmentId, ThreadId, type ThreadQuestion } from "@weave/contracts";
import { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

type Accessible = {
  readonly children?: ReactNode;
  readonly accessibilityRole?: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityState?: { checked?: boolean; disabled?: boolean };
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
  readonly style?: { height?: number };
  readonly pointerEvents?: string;
};

const harness = vi.hoisted(() => ({
  asset: { _tag: "Success", url: "https://env.example/attachments/mock.html?sig=1" } as {
    _tag: string;
    url?: string;
  },
  layoutWidth: 360,
  webViews: [] as Record<string, unknown>[],
  parsed: [] as { xml: string; middleware: unknown }[],
  svgColors: [] as unknown[],
  edits: [] as unknown[],
  workspace: { revision: 1, questions: [] as ThreadQuestion[], items: [] },
  workspaceListeners: new Set<() => void>(),
}));

function accessible(props: Accessible) {
  return {
    role: props.accessibilityRole,
    "aria-label": props.accessibilityLabel,
    "aria-checked": props.accessibilityState?.checked,
    "aria-disabled": props.disabled || undefined,
    "data-pointer-events": props.pointerEvents,
    "data-height": props.style?.height,
  };
}

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: (props: Accessible) => {
    useLayoutEffect(() => {
      props.onLayout?.({ nativeEvent: { layout: { width: harness.layoutWidth } } });
    }, []);
    return <div {...accessible(props)}>{props.children}</div>;
  },
  Pressable: (props: Accessible) => (
    <div {...accessible(props)} onClick={props.disabled ? undefined : props.onPress}>
      {props.children}
    </div>
  ),
  Modal: ({ children }: { children: ReactNode }) => <section role="dialog">{children}</section>,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  SafeAreaView: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: Record<string, unknown>) => {
    harness.webViews.push(props);
    return <div role="document" aria-label={String(props.accessibilityLabel)} />;
  },
}));
vi.mock("react-native-svg", () => ({
  parse: (xml: string, middleware: unknown) => {
    harness.parsed.push({ xml, middleware });
    return { tag: "svg", props: {}, children: [] };
  },
  SvgAst: (props: { override: { color: unknown } }) => {
    harness.svgColors.push(props.override.color);
    return <svg />;
  },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <progress aria-label="Loading" />,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => null,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../../components/ui/SheetHeader", () => ({
  SheetHeader: (props: {
    title: string;
    subtitle: string;
    accessibilityLabel: string;
    onClose: () => void;
  }) => (
    <header>
      <h2>{props.title}</h2>
      <p>{props.subtitle}</p>
      <button type="button" aria-label={props.accessibilityLabel} onClick={props.onClose} />
    </header>
  ),
}));
vi.mock("../../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../../state/assets", () => ({
  useAssetUrlState: () => harness.asset,
  useRefreshAssetUrl: () => async () => null,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({}),
}));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({}),
}));
vi.mock("../../../lib/htmlRenderTheme", () => ({
  mobileHtmlRenderTheme: () => ({
    appearance: "dark",
    variables: { "--foreground": "#eeeeee", "--primary": "#3366ff" },
  }),
}));
vi.mock("../../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../PendingUserInputCard", () => ({ QuestionText: () => null }));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../../state/thread-questions", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    threadQuestionDraft: { permissionAtom: () => null },
    threadQuestionUpdate: {},
    useThreadQuestionsWorkspace: () => ({
      workspace: useSyncExternalStore(
        (listener) => {
          harness.workspaceListeners.add(listener);
          return () => harness.workspaceListeners.delete(listener);
        },
        () => harness.workspace,
      ),
      sentNotes: [],
    }),
  };
});
vi.mock("./questionDrafts", () => ({
  holdQuestionDraft: () => () => {},
  questionDraft: () => ({
    pending: () => null,
    // Saves as the server would, so the card shows the saved pick once the write lands.
    edit: async (_base: unknown, change: { chosenOptionIds?: ReadonlyArray<string> }) => {
      harness.edits.push(change);
      harness.workspace = {
        ...harness.workspace,
        questions: harness.workspace.questions.map((entry) => ({
          ...entry,
          answer: {
            chosenOptionIds: change.chosenOptionIds ?? entry.answer?.chosenOptionIds ?? [],
            notes: entry.answer?.notes ?? "",
            submittedAt: null,
          },
        })),
      };
      harness.workspaceListeners.forEach((listener) => listener());
      return true;
    },
    flush: vi.fn(),
  }),
  questionDraftRefusal: () => null,
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(),
  addQuestionRecordToComposer: vi.fn(),
  removeQuestionRecordFromComposer: vi.fn(),
}));
vi.mock("../waiting/waitingItemDiscuss", () => ({
  useWaitingItemKeysInComposer: () => new Set(),
  addWaitingItemDiscuss: vi.fn(),
  removeWaitingItemDiscuss: vi.fn(),
}));
vi.mock("../../../state/use-composer-drafts", () => ({ composerDraftsLoadedAtom: {} }));

import { ThreadQuestionCard } from "./ThreadQuestionCard";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

function question(overrides: Partial<ThreadQuestion>): ThreadQuestion {
  return {
    id: "Q1",
    prompt: "Which header should we ship?",
    options: [
      { id: "calm", label: "Calm", description: "Muted palette" },
      { id: "bold", label: "Bold", description: "Bright accent" },
    ],
    recommendedOptionIds: ["calm"],
    multiSelect: false,
    state: "open",
    createdAt: "2026-01-01T00:00:00.000Z",
    closedAt: null,
    answer: null,
    answeredBy: null,
    replacedBy: null,
    visual: {
      options: [
        { optionId: "calm", mockAttachmentId: "chat/mock-calm.html", cost: "An hour" },
        { optionId: "bold", mockAttachmentId: "chat/mock-bold.html" },
      ],
    },
    ...overrides,
  };
}

async function renderCard(shown: ThreadQuestion) {
  harness.workspace = { revision: 1, questions: [shown], items: [] };
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<ThreadQuestionCard threadRef={threadRef} questionId={shown.id} />),
  );
  const byLabel = (label: string) =>
    container.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`);
  return {
    container,
    byLabel,
    press: (label: string) => act(async () => byLabel(label)?.click()),
    text: () => container.textContent ?? "",
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

afterEach(() => {
  harness.asset = { _tag: "Success", url: "https://env.example/attachments/mock.html?sig=1" };
  harness.layoutWidth = 360;
  harness.webViews.length = 0;
  harness.parsed.length = 0;
  harness.svgColors.length = 0;
  harness.edits.length = 0;
});

it("shows a picture question's mocks as tiles that read and pick as one control", async () => {
  await using card = await renderCard(question({}));
  const calm = card.byLabel("Calm, recommended, Muted palette");
  expect(calm?.getAttribute("role")).toBe("radio");
  expect(calm?.getAttribute("aria-checked")).toBe("false");
  expect(calm?.textContent).toContain("Cost: An hour");
  expect(card.text()).not.toContain("desktop and web");
  // Each tile's mock is the thread's sandboxed page, which lets taps through to the tile.
  expect(card.byLabel("Mock: Calm")).not.toBeNull();
  expect([...new Set(harness.webViews.map((view) => view.accessibilityLabel))]).toEqual([
    "Mock: Calm",
    "Mock: Bold",
  ]);
  const page = card.byLabel("Mock: Calm")?.closest("[data-pointer-events]");
  expect(page?.getAttribute("data-pointer-events")).toBe("none");

  await card.press("Bold, Bright accent");
  expect(harness.edits).toEqual([{ chosenOptionIds: ["bold"] }]);
  expect(card.byLabel("Bold, Bright accent")?.getAttribute("aria-checked")).toBe("true");
  expect(card.byLabel("Calm, recommended, Muted palette")?.getAttribute("aria-checked")).toBe(
    "false",
  );
});

it("sizes a tile by what its page reports and says when the tile cuts the mock off", async () => {
  await using card = await renderCard(question({}));
  const frame = () => card.byLabel("Mock: Calm")?.closest("[data-height]");
  expect(frame()?.getAttribute("data-height")).toBe("200");
  const report = (height: number, width: number) =>
    act(async () =>
      (harness.webViews[0]!.onMessage as (event: unknown) => void)({
        nativeEvent: {
          data: JSON.stringify({
            type: "weave-html-render-overflow",
            x: false,
            y: false,
            h: height,
            w: width,
          }),
        },
      }),
    );
  // The host's own script, injected into the page, reports the page's size with its overflow.
  const posted: string[] = [];
  Object.assign(window, {
    ReactNativeWebView: { postMessage: (data: string) => posted.push(data) },
  });
  new Function(String(harness.webViews[0]?.injectedJavaScript))();
  expect(JSON.parse(posted[0] ?? "{}")).toMatchObject({
    type: "weave-html-render-overflow",
    h: expect.any(Number),
    w: expect.any(Number),
  });
  await report(150, 340);
  expect(frame()?.getAttribute("data-height")).toBe("150");
  expect(card.text()).not.toContain("Partly shown");
  await report(900, 340);
  expect(frame()?.getAttribute("data-height")).toBe("320");
  expect(card.text()).toContain("Partly shown · Expand to see it all");
});

it("opens a mock large, steps through the options and picks from there", async () => {
  await using card = await renderCard(question({}));
  await card.press("Expand Calm");
  const dialog = card.container.querySelector("[role=dialog]");
  expect(dialog?.textContent).toContain("Q1 · Option 1 of 2");
  // The large mock is a full page that scrolls on its own, not a tile.
  expect(harness.webViews.at(-1)).toMatchObject({ accessibilityLabel: "Mock: Calm" });
  expect(harness.webViews.at(-1)).not.toHaveProperty("injectedJavaScript");
  expect(card.byLabel("Previous option")?.hasAttribute("disabled")).toBe(true);

  await card.press("Next option");
  expect(dialog?.textContent).toContain("Q1 · Option 2 of 2");
  expect(card.byLabel("Next option")?.hasAttribute("disabled")).toBe(true);
  await card.press("Select Bold");
  expect(harness.edits).toEqual([{ chosenOptionIds: ["bold"] }]);
  expect(card.byLabel("Unselect Bold")?.textContent).toBe("Selected");

  await card.press("Close mock");
  expect(card.container.querySelector("[role=dialog]")).toBeNull();
});

it.each([
  { state: "loading", asset: { _tag: "Initial" }, shows: "Loading" },
  { state: "unavailable", asset: { _tag: "Failure" }, shows: "Reload Mock: Calm" },
])("keeps a tile pickable while its mock is $state", async ({ asset, shows }) => {
  harness.asset = asset;
  await using card = await renderCard(question({}));
  expect(card.byLabel(shows)).not.toBeNull();
  expect(harness.webViews).toHaveLength(0);
  await card.press("Calm, recommended, Muted palette");
  expect(harness.edits).toEqual([{ chosenOptionIds: ["calm"] }]);
});

it("shows an older design choice's mocks as tiles too", async () => {
  await using card = await renderCard(
    question({
      visual: undefined,
      design: {
        groupId: "G1",
        options: [{ optionId: "calm", mockAttachmentId: "chat/mock-calm.html" }],
      },
    }),
  );
  expect(card.byLabel("Mock: Calm")).not.toBeNull();
  expect(card.byLabel("Expand Calm")).not.toBeNull();
  expect(card.byLabel("Expand Bold")).toBeNull();
});

const gridQuestion = (chosen: ReadonlyArray<string> = []) =>
  question({
    prompt: "Which icon?",
    options: Array.from({ length: 20 }, (_, index) => ({
      id: `icon${index}`,
      label: `Icon ${index}`,
      description: "",
    })),
    recommendedOptionIds: ["icon3"],
    answer: chosen.length === 0 ? null : { chosenOptionIds: chosen, notes: "", submittedAt: null },
    visual: {
      grid: true,
      template: '<svg viewBox="0 0 24 24">{{mock}}</svg>',
      options: Array.from({ length: 20 }, (_, index) => ({
        optionId: `icon${index}`,
        drawing: `<circle r="${index}" fill="var(--primary)"/>`,
      })),
    },
  });

it("pages a grid question's drawings to fit the phone and keeps picks across pages", async () => {
  await using card = await renderCard(gridQuestion());
  // 360 px fits three tiles across, three rows deep.
  expect(card.byLabel("Icon 8")).not.toBeNull();
  expect(card.byLabel("Icon 9")).toBeNull();
  expect(card.byLabel("Icon 3, recommended")).not.toBeNull();
  expect(card.text()).toContain("Page 1 of 3");
  expect(card.text()).toContain("0 picked · Recommended: Icon 3");
  expect(harness.parsed[0]?.xml).toBe(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style>:root{color:#eeeeee}</style><circle r="0" fill="#3366ff"/></svg>',
  );
  expect(harness.svgColors[0]).toBe("#eeeeee");

  await card.press("Next page");
  expect(card.text()).toContain("Page 2 of 3");
  expect(card.byLabel("Icon 9")).not.toBeNull();
  await card.press("Icon 10");
  expect(harness.edits).toEqual([{ chosenOptionIds: ["icon10"] }]);
  expect(card.byLabel("Icon 10")?.getAttribute("aria-checked")).toBe("true");
  expect(card.text()).toContain("Picked: Icon 10");
  await card.press("Previous page");
  expect(card.text()).toContain("Picked: Icon 10");
});

it("opens a grid on the page that holds its pick", async () => {
  await using card = await renderCard(gridQuestion(["icon19"]));
  expect(card.text()).toContain("Page 3 of 3");
  expect(card.byLabel("Icon 19")?.getAttribute("aria-checked")).toBe("true");
});
