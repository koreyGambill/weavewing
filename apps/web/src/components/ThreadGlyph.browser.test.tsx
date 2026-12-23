import "../index.css";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { ThreadGlyph } from "./ThreadGlyph";

it("moves both embers on the same frames without waking the page each turn", async () => {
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
  expect(Number(orbits[0]!.startTime) - Number(orbits[1]!.startTime)).toBe(1200);

  const place = () => embers.map((ember) => getComputedStyle(ember).transform);
  for (const orbit of orbits) orbit.pause();
  const before = place();
  for (const orbit of orbits) orbit.currentTime = Number(orbit.currentTime) + 800;
  expect(place().filter((transform, index) => transform === before[index])).toEqual([]);
});
