import { act, type ReactNode, type Ref, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

interface ScrollProps {
  readonly children?: ReactNode;
  readonly ref?: Ref<{ scrollToEnd: () => void }>;
  readonly onLayout: (event: unknown) => void;
  readonly onContentSizeChange: (width: number, height: number) => void;
  readonly onScroll?: (event: unknown) => void;
}

const native = vi.hoisted(() => ({
  fontScale: 1,
  scroll: null as unknown,
  scrollToEnd: vi.fn(),
}));

vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: native.fontScale }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    ScrollView: (props: ScrollProps) => {
      native.scroll = props;
      useImperativeHandle(props.ref, () => ({ scrollToEnd: native.scrollToEnd }));
      return <div>{props.children}</div>;
    },
  },
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void }) => (
    <button type="button" onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));

import { ApprovalCardScroll } from "./ApprovalCardScroll";

async function renderCard(fontScale: number, answersEnd = 1184) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.fontScale = fontScale;
  native.scrollToEnd.mockClear();
  let reportAnswers = (_end: number) => {};
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <ApprovalCardScroll ref={null} onSizeChange={() => {}}>
        {(onAnswersLayout) => {
          reportAnswers = onAnswersLayout;
          return "card";
        }}
      </ApprovalCardScroll>,
    ),
  );
  const scroll = native.scroll as ScrollProps;
  await act(async () => {
    scroll.onLayout({ nativeEvent: { layout: { height: 500 } } });
    reportAnswers(answersEnd);
  });
  return {
    button: () => container.querySelector("button"),
    scrollTo: (y: number) =>
      act(async () => scroll.onScroll?.({ nativeEvent: { contentOffset: { y } } })),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("leads to an approval's answers at large text until they are in view", async () => {
  await using card = await renderCard(3);
  expect(card.button()?.textContent).toBe("Show answers");
  card.button()?.click();
  expect(native.scrollToEnd).toHaveBeenCalledWith({ animated: true });
  await card.scrollTo(700);
  expect(card.button()).toBeNull();
  await card.scrollTo(0);
  expect(card.button()).not.toBeNull();
});

it("measures the answers themselves, however little of the card is out of view", async () => {
  // The card runs 16 points past its answers, so these overflow by 159 and by 16.
  await using hidden = await renderCard(1.8, 643);
  expect(hidden.button()?.textContent).toBe("Show answers");
  await using visible = await renderCard(1.8, 500);
  expect(visible.button()).toBeNull();
});

it("adds no button at ordinary text sizes", async () => {
  await using card = await renderCard(1.35);
  expect(card.button()).toBeNull();
});
