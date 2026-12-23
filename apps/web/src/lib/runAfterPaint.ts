/**
 * Runs `callback` once the pending frame has painted, ahead of other queued work where the browser
 * can prioritize it. A hidden page paints nothing, so it runs next.
 */
export function runAfterPaint(callback: () => void): () => void {
  let cancelled = false;
  let frame: number | undefined;
  const run = () => {
    if (!cancelled) callback();
  };
  const queue = () => {
    if (typeof scheduler === "undefined") window.setTimeout(run);
    else void scheduler.postTask(run, { priority: "user-blocking" });
  };
  if (document.visibilityState === "hidden") queue();
  else frame = window.requestAnimationFrame(queue);
  return () => {
    cancelled = true;
    if (frame !== undefined) window.cancelAnimationFrame(frame);
  };
}
