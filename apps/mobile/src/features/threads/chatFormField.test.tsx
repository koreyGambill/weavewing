import type { LegendListRef } from "@legendapp/list/react-native";
import { act, type Ref } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const keyboard = vi.hoisted(() => ({ height: 0, shown: new Set<() => void>() }));
vi.mock("react-native", () => ({ Dimensions: { get: () => ({ height: 800 }) } }));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: { state: () => ({ height: keyboard.height }) },
  KeyboardEvents: {
    addListener: (_event: string, listener: () => void) => {
      keyboard.shown.add(listener);
      return { remove: () => keyboard.shown.delete(listener) };
    },
  },
}));

import { ChatFormsProvider, useChatFormField } from "./chatFormField";

const onFocusChange = vi.fn<(focused: boolean) => void>();
const scrollToOffset = vi.fn();
const list = { getState: () => ({ scroll: 1_000 }), scrollToOffset } as unknown as LegendListRef;
const listRef = { current: list };
/** Where the form's buttons end on an 800-point screen. */
let actionsBottom = 0;

function Form(props: { readonly open: boolean }) {
  const { field, actions } = useChatFormField(props.open);
  // The card itself stays when its form closes.
  return !props.open ? null : (
    <>
      <input aria-label="wording" {...field} />
      <input aria-label="condition" {...field} />
      {/* oxlint-disable-next-line react/refs -- passes the ref on for the hook to measure, as a native row does */}
      <div data-actions ref={actions.ref as unknown as Ref<HTMLDivElement>} />
    </>
  );
}

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const draw = (open: boolean) =>
    act(async () =>
      root.render(
        <ChatFormsProvider listRef={listRef} onFocusChange={onFocusChange}>
          <Form open={open} />
        </ChatFormsProvider>,
      ),
    );
  await draw(true);
  Object.assign(container.querySelector("[data-actions]")!, {
    measureInWindow: (report: (x: number, y: number, width: number, height: number) => void) =>
      report(0, actionsBottom - 40, 300, 40),
  });
  const input = (label: string) =>
    container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  return {
    input,
    close: () => draw(false),
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  onFocusChange.mockClear();
  scrollToOffset.mockClear();
  keyboard.height = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

it("keeps the message box away between two fields and gives it back after the last", async () => {
  await using form = await render();
  form.input("wording").focus();
  form.input("condition").focus();
  vi.runAllTimers();
  expect(onFocusChange.mock.calls).toEqual([[true]]);
  form.input("condition").blur();
  vi.runAllTimers();
  expect(onFocusChange.mock.calls).toEqual([[true], [false]]);
});

it("gives the message box back when the form closes with its field focused", async () => {
  await using form = await render();
  form.input("wording").focus();
  await form.close();
  expect(onFocusChange.mock.calls).toEqual([[true], [false]]);
});

it("scrolls the chat only as far as the keyboard covers the form's buttons", async () => {
  await using form = await render();
  const showKeyboard = () => {
    keyboard.height = 300;
    for (const listener of keyboard.shown) listener();
  };
  actionsBottom = 560;
  showKeyboard();
  expect(scrollToOffset).not.toHaveBeenCalled();
  form.input("wording").focus();
  showKeyboard();
  expect(scrollToOffset).toHaveBeenCalledExactlyOnceWith({ offset: 1_072, animated: true });
  actionsBottom = 480;
  showKeyboard();
  expect(scrollToOffset).toHaveBeenCalledTimes(1);
});
