import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";

/**
 * How Open in thread reaches a flag's passage from the thread on screen, `host`: in place when
 * it is that thread, in a tile when links to it open `beside` the chat, and else by going there.
 */
export function flagSourceOpening(
  host: ScopedThreadRef | null,
  thread: ScopedThreadRef,
  beside: boolean,
): "in-place" | "tile" | "route" {
  if (host === null) return "route";
  return scopedThreadKey(host) === scopedThreadKey(thread) ? "in-place" : beside ? "tile" : "route";
}
