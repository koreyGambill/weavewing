import type { TurnOrigin } from "@weave/contracts";

/**
 * The origin of an override sent at once into a running turn. Such a steer only joins the turn it
 * targets: it never starts, restarts or queues a turn, because the thread record already carries
 * the override to the thread's next turn.
 */
export const OVERRIDE_STEER_ORIGIN = {
  kind: "system",
  event: "override applied",
} as const satisfies TurnOrigin;

export const isOverrideSteer = (origin: TurnOrigin | undefined) =>
  origin?.kind === OVERRIDE_STEER_ORIGIN.kind && origin.event === OVERRIDE_STEER_ORIGIN.event;
