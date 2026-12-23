import "../index.css";
import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../test/render";
import { ThreadGlyph } from "./ThreadGlyph";

it("moves both embers on the same frames without waking the page each turn", async () => {
  using _inFront = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  // The glyph and shared visibility observer have no navigation.
  await using screen = await render(
    <ThreadGlyph threadId="motion-proof" working className="size-10" />,
    { router: false },
  );
  const glyph = screen.getByRole("img", { name: /working/ }).element().parentElement!;
  const embers = [...glyph.querySelectorAll(".thread-glyph-ember")];
  expect(embers).toHaveLength(2);
  const orbits = await vi.waitFor(() => {
    const running = embers.map((ember) => ember.getAnimations()[0]!);
    expect(running.map((orbit) => orbit?.playState)).toEqual(["running", "running"]);
    return running;
  });
  // A CSS animation would send an event to the page's listeners every time it repeats.
  expect(orbits.some((orbit) => orbit instanceof CSSAnimation)).toBe(false);
  // Half a turn apart, on one clock.
  expect(Number(orbits[0]!.startTime) - Number(orbits[1]!.startTime)).toBe(1250);

  const place = () => embers.map((ember) => getComputedStyle(ember).transform);
  for (const orbit of orbits) orbit.pause();
  const before = place();
  for (const orbit of orbits) orbit.currentTime = Number(orbit.currentTime) + 800;
  expect(place().filter((transform, index) => transform === before[index])).toEqual([]);
});

it("holds the embers still while another app is in front", async () => {
  using hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await using screen = await render(<ThreadGlyph threadId="away" working className="size-10" />, {
    router: false,
  });
  const glyph = screen.getByRole("img", { name: /working/ }).element().parentElement!;
  const ember = glyph.querySelector(".thread-glyph-ember")!;
  const moving = () => ember.getAnimations().length > 0;
  await vi.waitFor(() => expect(moving()).toBe(true));

  using _clock = fakeTimers();
  const focus = (inFront: boolean, event?: "focus" | "blur") => {
    hasFocus.mockReturnValue(inFront);
    if (event) window.dispatchEvent(new Event(event));
  };
  focus(false, "blur");
  vi.advanceTimersByTime(0);
  expect(moving()).toBe(false);
  // At rest they still show that the thread is working.
  expect(getComputedStyle(ember).opacity).toBe("1");
  expect(ember.getBoundingClientRect().width).toBeGreaterThan(0);
  focus(true, "focus");
  vi.advanceTimersByTime(0);
  expect(moving()).toBe(true);

  // Moving into an embedded page blurs the window while the app stays in front. Leaving the app
  // from there, and coming back to it, sends the window nothing.
  const embedded = document.body.appendChild(document.createElement("iframe"));
  using _embedded = { [Symbol.dispose]: () => embedded.remove() };
  embedded.focus();
  expect(document.activeElement).toBe(embedded);
  focus(true, "blur");
  vi.advanceTimersByTime(5_000);
  expect(moving()).toBe(true);
  focus(false);
  vi.advanceTimersByTime(1_000);
  expect(moving()).toBe(false);
  focus(true);
  vi.advanceTimersByTime(1_000);
  expect(moving()).toBe(true);

  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(moving()).toBe(false);
});
