import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";

/**
 * How Open in thread reaches a flag's passage from the thread on screen, `host`: in place when
 * it is that thread, in a tile beside it when it is another, so the chat and its draft stay, and
 * by navigating only where no thread is showing.
 */
export function flagSourceOpening(
  host: ScopedThreadRef | null,
  thread: ScopedThreadRef,
): "in-place" | "tile" | "route" {
  if (host === null) return "route";
  return scopedThreadKey(host) === scopedThreadKey(thread) ? "in-place" : "tile";
}
