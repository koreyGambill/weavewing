import { useContext, useState } from "react";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { ChatCanvas } from "./ChatCanvas";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { createChatCanvasStore } from "./canvasStore";

type Scrollbar = "auto" | "thin" | "none";

// The chat list reserves the scrollbar's space on both sides, whether or not one shows.
const scroller = (scrollbarWidth: Scrollbar) =>
  ({
    width: 100,
    height: 100,
    overflowY: "scroll",
    scrollbarGutter: "stable both-edges",
    scrollbarWidth,
  }) as const;

function Timeline({ scrollbar }: { scrollbar: Scrollbar }) {
  const canvas = useContext(ChatCanvasContext);
  return <div ref={canvas?.registerTimeline} style={scroller(scrollbar)} />;
}

function Chat({ scrollbar }: { scrollbar: Scrollbar }) {
  const [store] = useState(createChatCanvasStore);
  return (
    <ChatCanvas store={store} threadRef={null} preview={null} composerOverlayElement={null}>
      <Timeline scrollbar={scrollbar} />
    </ChatCanvas>
  );
}

/** Half of what a scrollbar takes in this browser, as the spacing should have it. */
function half(scrollbar: Scrollbar) {
  const element = document.createElement("div");
  Object.assign(element.style, scroller(scrollbar), { width: "100px", height: "100px" });
  document.body.append(element);
  const width = (element.offsetWidth - element.clientWidth) / 2;
  element.remove();
  return `${width}px`;
}

const gutters = () =>
  [...document.querySelectorAll<HTMLElement>("[data-chat-canvas]")].map((canvas) =>
    canvas.style.getPropertyValue("--chat-timeline-gutter"),
  );

/** Every value the spacing had while `show` put a chat on the page. */
async function valuesDuring(show: () => Promise<unknown>) {
  const values: string[] = [];
  const note = (records: ReadonlyArray<MutationRecord>) => {
    for (const { target, oldValue } of records) {
      if ((target as Element).matches("[data-chat-canvas]"))
        values.push(/--chat-timeline-gutter: ([^;]+)/.exec(oldValue ?? "")?.[1] ?? "none");
    }
  };
  const observer = new MutationObserver(note);
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["style"],
    attributeOldValue: true,
  });
  await show();
  note(observer.takeRecords());
  observer.disconnect();
  return [...values, ...gutters()];
}

it("builds a chat with the scrollbar's width that the last one measured", async () => {
  expect(new Set([half("auto"), half("thin"), half("none")]).size).toBe(3);

  await using screen = await render(<Chat key="first" scrollbar="auto" />, { router: false });
  // The first chat ever has nothing to go by and measures before it is painted.
  expect(gutters()).toEqual([half("auto")]);

  const next = await valuesDuring(() => screen.rerender(<Chat key="second" scrollbar="auto" />));
  expect(new Set(next)).toEqual(new Set([half("auto")]));

  // A tile that is not shown stays on the page and has nothing to measure.
  await screen.rerender(
    <div style={{ display: "none" }}>
      <Chat key="hidden" scrollbar="auto" />
    </div>,
  );
  const afterHidden = await valuesDuring(() =>
    screen.rerender(<Chat key="after" scrollbar="auto" />),
  );
  expect(new Set(afterHidden)).toEqual(new Set([half("auto")]));

  // The width changes under an open chat, as zoom does, and the next chat starts with the new one.
  await screen.rerender(<Chat key="after" scrollbar="thin" />);
  await expect.poll(gutters).toEqual([half("thin")]);
  const afterZoom = await valuesDuring(() =>
    screen.rerender(<Chat key="after zoom" scrollbar="thin" />),
  );
  expect(new Set(afterZoom)).toEqual(new Set([half("thin")]));

  // Another width for a new chat, down to scrollbars that take none.
  await screen.rerender(<Chat key="third" scrollbar="thin" />);
  expect(gutters()).toEqual([half("thin")]);
  await screen.rerender(<Chat key="fourth" scrollbar="none" />);
  expect(gutters()).toEqual([half("none")]);

  await screen.rerender(
    <>
      <Chat key="left" scrollbar="auto" />
      <Chat key="right" scrollbar="thin" />
    </>,
  );
  expect(gutters()).toEqual([half("auto"), half("thin")]);
});
