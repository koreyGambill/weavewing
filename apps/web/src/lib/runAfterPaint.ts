/** Runs `callback` once the pending frame has painted. A hidden page paints nothing, so it runs next. */
export function runAfterPaint(callback: () => void): () => void {
  let timer: number | undefined;
  let frame: number | undefined;
  const queue = () => {
    timer = window.setTimeout(callback);
  };
  if (document.visibilityState === "hidden") queue();
  else frame = window.requestAnimationFrame(queue);
  return () => {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
  };
}
