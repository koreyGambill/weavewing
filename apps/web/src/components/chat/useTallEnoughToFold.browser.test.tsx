import { useLayoutEffect } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useTallEnoughToFold } from "./useTallEnoughToFold";

function Message({ name, rem, enabled = true }: { name: string; rem: number; enabled?: boolean }) {
  const { ref, tallEnough } = useTallEnoughToFold(enabled);
  return (
    <div
      aria-label={name}
      data-folded={tallEnough}
      data-tall-fold=""
      data-tall={tallEnough ? "" : undefined}
    >
      <style>{"[data-tall] > div { max-height: 11rem; overflow: hidden }"}</style>
      <div>
        <div ref={ref} data-content="" style={{ height: `${rem}rem` }}>
          {name}
        </div>
      </div>
    </div>
  );
}

/** Whether the named message was folded in each frame from now on, as painted. */
function recordPaintedFolds(name: string) {
  const painted: string[] = [];
  let recording = true;
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    const folded = document.querySelector<HTMLElement>(`[aria-label="${name}"]`)?.dataset.folded;
    if (recording && folded !== undefined) painted.push(folded);
  };
  const record = () => {
    if (!recording) return;
    port2.postMessage(null);
    // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records what each frame painted; the tests wait on the record
    requestAnimationFrame(record);
  };
  // oxlint-disable-next-line weave/no-frame-waits-in-browser-tests -- records what each frame painted; the tests wait on the record
  requestAnimationFrame(record);
  onTestFinished(() => {
    recording = false;
    port1.close();
  });
  return painted;
}

it.each([
  { rem: 5, folded: false },
  { rem: 21.9, folded: false },
  { rem: 22, folded: true },
  { rem: 60, folded: true },
])(
  "gives a message of $rem rem its final height before a list measures it",
  async ({ rem, folded }) => {
    const measured: number[] = [];
    function List() {
      // A list measures and places its rows in its own effect, which runs after theirs.
      useLayoutEffect(() => {
        measured.push(
          document.querySelector('[aria-label="message"]')!.getBoundingClientRect().height,
        );
      }, []);
      return <Message name="message" rem={rem} />;
    }
    const painted = recordPaintedFolds("message");
    await using screen = await render(<List />, { router: false }); // renders no links

    await vi.waitFor(() => expect(painted.length).toBeGreaterThan(5));
    expect(new Set(painted)).toEqual(new Set([String(folded)]));
    const { height } = screen.getByLabelText("message").element().getBoundingClientRect();
    expect(measured).toEqual([height]);
    const content = document.querySelector("[data-content]")!.getBoundingClientRect().height;
    expect(height < content - 1).toBe(folded);
  },
);

it("never paints a fold left over from taller content", async () => {
  await using screen = await render(<Message name="message" rem={30} />, { router: false }); // renders no links
  await expect.element(screen.getByLabelText("message")).toHaveAttribute("data-folded", "true");
  await screen.rerender(<Message name="message" rem={5} enabled={false} />);
  const painted = recordPaintedFolds("message");
  await screen.rerender(<Message name="message" rem={5} />);
  await vi.waitFor(() => expect(painted.length).toBeGreaterThan(5));
  expect(new Set(painted)).toEqual(new Set(["false"]));
});

it("reads no height while a card that is not in a list mounts", async () => {
  function Card() {
    const { ref, tallEnough } = useTallEnoughToFold();
    return (
      <div aria-label="card" data-folded={tallEnough}>
        <div ref={ref} style={{ height: "30rem" }} />
      </div>
    );
  }
  const readsWhileMounting: string[] = [];
  let mounting = true;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  using _reads = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      if (mounting) readsWhileMounting.push(this.tagName);
      return height.get!.call(this);
    });
  function Panel() {
    useLayoutEffect(() => {
      mounting = false;
    }, []);
    return <Card />;
  }
  const painted = recordPaintedFolds("card");
  await using _screen = await render(<Panel />, { router: false }); // renders no links

  await vi.waitFor(() => expect(painted.length).toBeGreaterThan(5));
  expect(new Set(painted)).toEqual(new Set(["true"]));
  expect(readsWhileMounting).toEqual([]);
});
