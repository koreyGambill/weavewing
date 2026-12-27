import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type End = { translationX: number; translationY: number; canceled: boolean };
const configs = vi.hoisted((): Array<{ onDeactivate: (end: End) => void }> => []);
vi.mock("react-native", () => ({ View: "div" }));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: (props: { children: React.ReactNode }) => props.children,
  usePanGesture: (config: { onDeactivate: (end: End) => void }) => {
    configs.push(config);
    return {};
  },
}));
vi.mock("../../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));

import { ChatEdgeSwipe } from "./ChatEdgeSwipe.ios";

it("keeps the gesture's configuration while the screen renders again, and runs the latest swipe", async () => {
  const root = createRoot(document.createElement("div"));
  const [before, after] = [vi.fn(), vi.fn()];
  const render = (onSwipe: () => void) =>
    act(async () =>
      root.render(
        <ChatEdgeSwipe edge="right" onSwipe={onSwipe}>
          {null}
        </ChatEdgeSwipe>,
      ),
    );
  await render(before);
  await render(after);
  expect(configs.length).toBeGreaterThan(1);
  expect(configs.at(-1)).toBe(configs[0]);

  configs[0]!.onDeactivate({ translationX: -20, translationY: 0, canceled: false });
  expect(after).not.toHaveBeenCalled();
  configs[0]!.onDeactivate({ translationX: -80, translationY: 0, canceled: false });
  expect(after).toHaveBeenCalledOnce();
  expect(before).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
