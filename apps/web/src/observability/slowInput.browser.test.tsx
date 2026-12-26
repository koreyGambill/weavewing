import * as Tracer from "effect/Tracer";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import * as ClientTracer from "./clientTracer";
import { startSlowInputRecording } from "./slowInput";

function block(ms: number) {
  // oxlint-disable-next-line weave/no-wall-clock-in-tests -- the browser reports only events that really took this long
  const until = performance.now() + ms;
  // oxlint-disable-next-line weave/no-wall-clock-in-tests -- see above
  while (performance.now() < until);
}

// Tests run in an iframe, which gets no long animation frames. slowInput.test.ts covers those.
it("records a slow click once, with its length only, when the page is hidden", async () => {
  const spans: Tracer.NativeSpan[] = [];
  ClientTracer.setDelegate(
    Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    }),
  );
  onTestFinished(() => ClientTracer.setDelegate(null));
  startSlowInputRecording();
  startSlowInputRecording();
  await using screen = await render(
    <button type="button" onClick={() => block(150)}>
      Secret thread title
    </button>,
    { router: false }, // renders no links
  );

  await userEvent.click(screen.getByRole("button", { name: "Secret thread title" }));
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  onTestFinished(() => visibility.mockRestore());
  // The browser reports the click after its next paint, so hide the page until it has.
  await vi.waitFor(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    expect(spans).toHaveLength(1);
  });

  const [span] = spans;
  const status = span!.status;
  if (status._tag !== "Ended") throw new Error("Expected a finished span");
  const ms = Number(status.endTime - status.startTime) / 1_000_000;
  expect(ms).toBeGreaterThanOrEqual(150);
  expect(span!.name).toBe("web.input.slow");
  expect(Object.fromEntries(span!.attributes)).toEqual({ "weave.input": "pointer" });
});
