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
  readonly style?: { height?: number; transform?: ReadonlyArray<{ scale?: number }> };
  readonly pointerEvents?: string;
  readonly className?: string;
};

const harness = vi.hoisted(() => ({
  asset: { _tag: "Success", url: "https://env.example/attachments/mock.html?sig=1" } as {
    _tag: string;
    url?: string;
  },
  layoutWidth: 360,
  layouts: [] as Accessible["onLayout"][],
  webViews: [] as Record<string, unknown>[],
  parsed: [] as { xml: string; middleware: unknown }[],
  svgColors: [] as unknown[],
  edits: [] as unknown[],
  // Drafts the shared saver still holds, as after a write the server refused.
  pending: new Map<string, { chosenOptionIds: ReadonlyArray<string>; notes: string }>(),
  refuseEdits: false,
  added: vi.fn(),
  workspace: {
    revision: 1,
    questions: [] as ThreadQuestion[],
    designGroups: [] as unknown[],
    items: [],
  },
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
    "data-scale": props.style?.transform?.[0]?.scale,
    className: props.className,
  };
}

vi.mock("../ThreadFollowUps", () => ({ QuestionFollowUpButton: () => null }));
vi.mock("../../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../chatFormField", () => ({
  useChatFormField: () => ({ field: {}, actions: {} }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: (props: Accessible) => {
    useLayoutEffect(() => {
      props.onLayout?.({ nativeEvent: { layout: { width: harness.layoutWidth } } });
    }, []);
    useLayoutEffect(() => {
      if (props.onLayout) harness.layouts.push(props.onLayout);
    }, [props.onLayout]);
    return <div {...accessible(props)}>{props.children}</div>;
  },
  Pressable: (props: Accessible) => {
    useLayoutEffect(() => {
      props.onLayout?.({ nativeEvent: { layout: { width: harness.layoutWidth } } });
    }, []);
    useLayoutEffect(() => {
      if (props.onLayout) harness.layouts.push(props.onLayout);
    }, [props.onLayout]);
    return (
      <div {...accessible(props)} onClick={props.disabled ? undefined : props.onPress}>
        {props.children}
      </div>
    );
  },
  ScrollView: (props: Accessible) => <div {...accessible(props)}>{props.children}</div>,
  useWindowDimensions: () => ({ width: 320, height: 568 }),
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
vi.mock("react-native-svg/css", () => ({
  inlineStyles: (node: unknown) => node,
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
  AppTextInput: (props: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (text: string) => void;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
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
vi.mock("../CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("../PendingUserInputCard", () => ({ QuestionText: () => null }));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../../state/thread-questions", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    threadQuestionDraft: { permissionAtom: () => null },
    threadQuestionUpdate: {},
    useWaitingCardsEnabled: () => true,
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
  questionDraft: (_threadRef: unknown, questionId: string) => ({
    pending: () => harness.pending.get(questionId) ?? null,
    // Saves as the server would, so the card shows the saved draft once the write lands; a
    // refused write stays with the saver, as the real one keeps it for a retry.
    edit: async (
      base: { chosenOptionIds: ReadonlyArray<string>; notes: string },
      change: { chosenOptionIds?: ReadonlyArray<string>; notes?: string },
    ) => {
      harness.edits.push(change);
      const draft = { ...base, ...harness.pending.get(questionId), ...change };
      if (harness.refuseEdits) {
        harness.pending.set(questionId, draft);
        return false;
      }
      harness.pending.delete(questionId);
      harness.workspace = {
        ...harness.workspace,
        revision: harness.workspace.revision + 1,
        questions: harness.workspace.questions.map((entry) =>
          entry.id === questionId ? { ...entry, answer: { ...draft, submittedAt: null } } : entry,
        ),
      };
      harness.workspaceListeners.forEach((listener) => listener());
      return true;
    },
    flush: async () => ({ saved: null }),
  }),
  questionDraftRefusal: () => null,
}));
vi.mock("./questionComposer", () => ({
  useQuestionsInComposer: () => new Map(),
  addQuestionRecordToComposer: vi.fn(),
  addQuestionRecordsToComposer: harness.added,
  removeQuestionRecordFromComposer: vi.fn(),
}));
vi.mock("../waiting/waitingItemDiscuss", () => ({
  useWaitingItemKeysInComposer: () => new Set(),
  addWaitingItemDiscuss: vi.fn(),
  removeWaitingItemDiscuss: vi.fn(),
}));
vi.mock("../../../state/use-composer-drafts", () => ({ composerDraftsLoadedAtom: {} }));

import { useThreadQuestionsWorkspace } from "../../../state/thread-questions";
import { DesignGroupCard } from "./DesignGroupCard";
import { ThreadQuestionCard } from "./ThreadQuestionCard";
import { ThreadQuestionChatRows } from "./ThreadQuestionChatRows";

const calmLabel = "Calm, recommended, current, Muted palette, Cost: An hour, Why: Quiet";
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
        {
          optionId: "calm",
          mockAttachmentId: "chat/mock-calm.html",
          cost: "An hour",
          why: "Quiet",
          marks: ["current"],
        },
        { optionId: "bold", mockAttachmentId: "chat/mock-bold.html" },
      ],
    },
    ...overrides,
  };
}

const group = { id: "G1", title: "Header", summary: "", createdAt: "2026-01-01T00:00:00.000Z" };

/** A design group's card as the Questions sheet shows it, reading the live workspace. */
function LiveDesignGroup() {
  const { workspace } = useThreadQuestionsWorkspace(threadRef);
  if (workspace == null) return null;
  return (
    <DesignGroupCard
      threadRef={threadRef}
      workspace={workspace}
      group={group}
      questions={workspace.questions}
      workspaceRoot={null}
      composerActionsDisabled={false}
    />
  );
}

async function renderCard(
  shown: ThreadQuestion | ReadonlyArray<ThreadQuestion>,
  place: "card" | "chat" = "card",
) {
  const questions = Array.isArray(shown) ? shown : [shown as ThreadQuestion];
  harness.workspace = { revision: 1, questions, designGroups: [group], items: [] };
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      Array.isArray(shown) ? (
        <LiveDesignGroup />
      ) : place === "chat" ? (
        <ThreadQuestionChatRows
          threadRef={threadRef}
          questionIds={[questions[0]!.id]}
          renderToolRow={() => null}
          onOpenQuestion={undefined}
        />
      ) : (
        <ThreadQuestionCard threadRef={threadRef} questionId={questions[0]!.id} />
      ),
    ),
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
  harness.layouts.length = 0;
  harness.webViews.length = 0;
  harness.parsed.length = 0;
  harness.svgColors.length = 0;
  harness.edits.length = 0;
  harness.pending.clear();
  harness.refuseEdits = false;
  harness.added.mockClear();
});

it("opens a picture question's mock from its picture and picks from the text under it", async () => {
  await using card = await renderCard(question({}));
  // A screen reader hears everything the option says on its pick control.
  const calm = card.byLabel("Calm, recommended, current, Muted palette, Cost: An hour, Why: Quiet");
  expect(calm?.getAttribute("role")).toBe("radio");
  expect(calm?.getAttribute("aria-checked")).toBe("false");
  expect(calm?.textContent).toContain("Cost: An hour");
  expect(card.text()).not.toContain("desktop and web");
  // Each tile's mock is the thread's sandboxed page, which lets taps through to its picture.
  expect(card.byLabel("Mock: Calm")).not.toBeNull();
  expect([...new Set(harness.webViews.map((view) => view.accessibilityLabel))]).toEqual([
    "Mock: Calm",
    "Mock: Bold",
  ]);
  const page = card.byLabel("Mock: Calm")?.closest("[data-pointer-events]");
  expect(page?.getAttribute("data-pointer-events")).toBe("none");
  expect(harness.webViews[0]).toMatchObject({ scrollEnabled: false, nestedScrollEnabled: false });
  // The picture is its own control beside the pick target, and a tap on it never picks.
  const picture = card.byLabel("Expand Calm");
  expect(picture?.contains(card.byLabel("Mock: Calm"))).toBe(true);
  expect(calm?.contains(picture)).toBe(false);
  await card.press("Expand Calm");
  expect(card.container.querySelector("[role=dialog]")).not.toBeNull();
  await card.press("Close mock");
  expect(harness.edits).toEqual([]);

  await card.press("Bold, Bright accent");
  expect(harness.edits).toEqual([{ chosenOptionIds: ["bold"] }]);
  expect(card.byLabel("Bold, Bright accent")?.getAttribute("aria-checked")).toBe("true");
  expect(card.byLabel(calmLabel)?.getAttribute("aria-checked")).toBe("false");
});

it.each(["card", "chat"] as const)(
  "shows an answered question's pictures and pick, read-only, once its %s row expands",
  async (place) => {
    const answered = question({
      state: "answered",
      answer: { chosenOptionIds: ["bold"], notes: "", submittedAt: "2026-01-02T00:00:00.000Z" },
    });
    await using row = await renderCard(answered, place);
    expect(row.byLabel("Mock: Calm")).toBeNull();
    if (place === "card")
      expect(
        row.byLabel("Q1: Which header should we ship?. Received by the agent · Bold")?.textContent,
      ).toContain("Received by the agent · Bold");
    await act(async () =>
      row.container.querySelector<HTMLElement>('[aria-label^="Q1: Which header"]')?.click(),
    );
    expect(row.byLabel("Mock: Calm")).not.toBeNull();
    expect(row.byLabel("Bold, Bright accent")?.getAttribute("aria-checked")).toBe("true");
    await row.press(calmLabel);
    expect(harness.edits).toEqual([]);
    await row.press("Expand Calm");
    expect(row.container.querySelector("[role=dialog]")).not.toBeNull();
  },
);

it("sizes a tile by what its page reports, shrinking a wide mock and naming what it hides", async () => {
  harness.layoutWidth = 340;
  await using card = await renderCard(question({}));
  const frame = () => card.byLabel("Mock: Calm")?.closest(".border-b");
  const scaled = () => card.byLabel("Mock: Calm")?.closest("[data-scale]");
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
  expect(scaled()?.getAttribute("data-scale")).toBe("1");
  expect(card.byLabel(calmLabel)).not.toBeNull();
  await report(200, 425);
  expect(frame()?.getAttribute("data-height")).toBe("160");
  expect(scaled()?.getAttribute("data-scale")).toBe("0.8");
  expect(card.byLabel(`${calmLabel}, preview shown at 80%`)).not.toBeNull();
  await report(900, 340);
  expect(frame()?.getAttribute("data-height")).toBe("320");
  expect(card.byLabel(`${calmLabel}, preview partly shown`)?.textContent).not.toContain(
    "Partly shown",
  );
  expect(card.text()).toContain("Partly shown");
  await act(async () => {
    for (const layout of harness.layouts.slice())
      layout?.({ nativeEvent: { layout: { width: 220 } } });
  });
  expect(scaled()?.getAttribute("data-scale")).toBe("1");
  expect(card.text()).not.toContain("Partly shown");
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

  // A pick the server refuses says so over the mock, not only on the card behind it.
  harness.refuseEdits = true;
  await card.press("Previous option");
  await card.press("Select Calm");
  expect(dialog?.textContent).toContain("Q1's draft did not save");
  expect(card.byLabel("Unselect Calm")).not.toBeNull();

  await card.press("Close mock");
  expect(card.container.querySelector("[role=dialog]")).toBeNull();
});

it("toggles each tile of a choose-any question on its own", async () => {
  await using card = await renderCard(question({ multiSelect: true }));
  expect(card.byLabel(calmLabel)?.getAttribute("role")).toBe("checkbox");
  expect(card.text()).toContain("Choose any that apply");
  await card.press("Bold, Bright accent");
  await card.press(calmLabel);
  expect(harness.edits.at(-1)).toEqual({ chosenOptionIds: ["calm", "bold"] });
  await card.press("Expand Bold");
  await card.press("Unselect Bold");
  expect(harness.edits.at(-1)).toEqual({ chosenOptionIds: ["calm"] });
});

it.each([
  { state: "loading", asset: { _tag: "Initial" }, label: calmLabel, reload: false },
  {
    state: "unavailable",
    asset: { _tag: "Failure" },
    label: `${calmLabel}, preview unavailable`,
    reload: true,
  },
])("keeps a tile pickable while its mock is $state", async ({ asset, label, reload }) => {
  harness.asset = asset;
  await using card = await renderCard(question({}));
  expect(harness.webViews).toHaveLength(0);
  // Retrying is the tile's own button, so a tap on the picture still opens it.
  expect(card.byLabel("Reload Mock: Calm")).toBeNull();
  expect(card.byLabel("Reload the preview of Calm") !== null).toBe(reload);
  await card.press(label);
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
  // The drawing is parsed as a picture: nothing that loads, and sized in pixels it still scales.
  const drawing = {
    tag: "svg",
    props: { width: "48", height: "48" },
    children: [
      { tag: "image", props: {}, children: [] },
      { tag: "circle", props: {}, children: [] },
    ],
  };
  const parsed = (harness.parsed[0]!.middleware as (node: typeof drawing) => typeof drawing)(
    drawing,
  );
  expect(parsed.children.map((child) => child.tag)).toEqual(["circle"]);
  expect(parsed.props).toMatchObject({ viewBox: "0 0 48 48" });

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

it("keeps each choice's pick and note while stepping through a design's picture and grid choices", async () => {
  await using card = await renderCard([
    question({ design: { groupId: "G1", options: [] } }),
    { ...gridQuestion(), id: "Q2", design: { groupId: "G1", options: [] } },
  ]);
  expect(card.text()).toContain("Choice 1 of 2");
  await card.press("Bold, Bright accent");
  await act(async () => {
    const note = card.byLabel("Note for Q1") as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      note,
      "Warmer red",
    );
    note.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await card.press("Next choice");
  expect(card.text()).toContain("Choice 2 of 2");
  await card.press("Next page");
  await card.press("Icon 10");

  await card.press("Previous choice");
  expect(card.byLabel("Bold, Bright accent")?.getAttribute("aria-checked")).toBe("true");
  expect((card.byLabel("Note for Q1") as HTMLTextAreaElement).value).toBe("Warmer red");
  await card.press("Next choice");
  // The grid opens again on the page that holds its pick.
  expect(card.text()).toContain("Page 2 of 3");
  expect(card.byLabel("Icon 10")?.getAttribute("aria-checked")).toBe("true");

  await card.press("Answer G1");
  expect(
    harness.added.mock.calls[0]![1].map((record: { questionId: string; choice: string }) => [
      record.questionId,
      record.choice,
    ]),
  ).toEqual([
    ["Q1", "Bold"],
    ["Q2", "Icon 10"],
  ]);
});
