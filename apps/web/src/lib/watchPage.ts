import type { AnyRouter } from "@tanstack/react-router";

/**
 * Tells, from now on, whether the user is still on this page. An action that waits before it opens
 * something asks it first, so that it never takes the user away from where they went meanwhile.
 *
 * @example const isStillHere = watchPage(router); await wait(); if (isStillHere()) open();
 */
export function watchPage(router: AnyRouter): () => boolean {
  const { href } = router.state.location;
  return () => router.state.location.href === href;
}
