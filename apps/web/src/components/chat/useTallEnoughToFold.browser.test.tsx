import { useLayoutEffect } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useTallEnoughToFold } from "./useTallEnoughToFold";

function Message({ name, rem, enabled = true }: { name: string; rem: number; enabled?: boolean }) {
  const { ref, tallEnough } = useTallEnoughToFold(enabled);
  return (
    <div aria-label={name} data-folded={tallEnough}>
      <div ref={ref} style={{ height: `${rem}rem` }}>
        {name}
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

it("paints tall messages folded from the first frame, measuring none while rows are being placed", async () => {
  const readsDuringCommit: string[] = [];
  let committing = true;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  using _reads = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      if (committing) readsDuringCommit.push(this.innerText);
      return height.get!.call(this);
    });
  function List() {
    // A list measures and places its rows in its own effect, which runs after theirs.
    useLayoutEffect(() => {
      committing = false;
    }, []);
    return (
      <>
        <Message name="tall" rem={30} />
        <Message name="short" rem={5} />
      </>
    );
  }
  const tall = recordPaintedFolds("tall");
  const short = recordPaintedFolds("short");

  await using _screen = await render(<List />, { router: false }); // renders no links

  await vi.waitFor(() => expect(short.length).toBeGreaterThan(5));
  expect(new Set(tall)).toEqual(new Set(["true"]));
  expect(new Set(short)).toEqual(new Set(["false"]));
  expect(readsDuringCommit).toEqual([]);
});

it("never paints a fold left over from taller content", async () => {
  await using screen = await render(<Message name="message" rem={30} />, { router: false }); // renders no links
  await expect.element(screen.getByLabelText("message")).toHaveAttribute("data-folded", "true");
  await screen.rerender(<Message name="message" rem={5} enabled={false} />);
  const painted = recordPaintedFolds("message");
  await screen.rerender(<Message name="message" rem={5} />);
  await vi.waitFor(() => expect(painted.length).toBeGreaterThan(5));
  expect(new Set(painted)).toEqual(new Set(["false"]));
});
