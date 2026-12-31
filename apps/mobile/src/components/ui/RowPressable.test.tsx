import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Touch = { nativeEvent: { timestamp?: number } };
const row = vi.hoisted(() => ({
  current: {} as { onPressIn: (event: Touch) => void; onPress: (event: Touch) => void },
}));

vi.mock("react-native", () => ({
  View: () => null,
  Pressable: (props: typeof row.current) => {
    row.current = props;
    return null;
  },
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: (props: { children: ReactNode }) => props.children,
}));
vi.mock("../../lib/useHoverGesture", () => ({
  useHoverGesture: () => ({ hovered: false, hoverGesture: {} }),
}));

import { RowPressable } from "./RowPressable";

const at = (timestamp?: number): Touch => ({ nativeEvent: { timestamp } });

describe("a row's press while JavaScript is too busy to time the hold", () => {
  const open = vi.fn();
  const hold = vi.fn();
  let root: ReturnType<typeof createRoot>;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        <RowPressable onPress={open} onLongPress={hold}>
          row
        </RowPressable>,
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("counts as a hold when the finger was down long enough", () => {
    row.current.onPressIn(at(1000));
    row.current.onPress(at(1800));
    expect(hold).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });

  it("stays a tap when the finger lifted quickly", () => {
    row.current.onPressIn(at(1000));
    row.current.onPress(at(1120));
    expect(open).toHaveBeenCalledOnce();
    expect(hold).not.toHaveBeenCalled();
  });

  it("stays a tap for an accessibility tap after an earlier touch", () => {
    row.current.onPressIn(at(1000));
    row.current.onPress(at());
    expect(open).toHaveBeenCalledOnce();
    expect(hold).not.toHaveBeenCalled();
  });
});
