import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const announce = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: announce },
  Platform: { OS: "ios" },
}));

import { useFilterCountAnnouncement } from "./useFilterCountAnnouncement";

it("speaks the new count once per filter change, and not when threads come and go", () => {
  function Probe(props: { readonly changes: number; readonly text: string }) {
    useFilterCountAnnouncement({ changes: props.changes, text: () => props.text, enabled: true });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (changes: number, text: string) =>
    act(() => root.render(<Probe changes={changes} text={text} />));
  show(0, "4 of 11 threads");
  show(0, "5 of 12 threads");
  expect(announce).not.toHaveBeenCalled();
  show(1, "2 of 12 threads");
  show(1, "3 of 13 threads");
  expect(announce.mock.calls.map(([text]) => text)).toEqual(["2 of 12 threads"]);
  act(() => root.unmount());
});
