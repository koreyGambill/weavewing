const PINCH_IDLE_MS = 220;
const PINCH_DISTANCE = 28;

export function bindTilePinch(
  root: HTMLElement,
  onPinch: (groupId: string, direction: "in" | "out", commit: boolean) => boolean,
) {
  let lastTime = -Infinity;
  let distance = 0;
  let groupId: string | undefined;
  let applied = false;
  const onWheel = (event: WheelEvent) => {
    if (
      event.defaultPrevented ||
      !event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey ||
      event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      event.deltaY === 0
    )
      return;
    if (event.timeStamp - lastTime > PINCH_IDLE_MS) {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-tile-hover-id]")
          : null;
      groupId = target?.dataset.tileHoverId;
      distance = 0;
      applied = false;
    }
    lastTime = event.timeStamp;
    if (!groupId) return;
    distance += event.deltaY;
    const direction = distance < 0 ? "in" : "out";
    const commit = !applied && Math.abs(distance) >= PINCH_DISTANCE;
    if (!applied && !onPinch(groupId, direction, commit)) return;
    event.preventDefault();
    applied ||= commit;
  };
  root.addEventListener("wheel", onWheel, { passive: false });
  return () => root.removeEventListener("wheel", onWheel);
}
