import * as Context from "effect/Context";

/**
 * Whether QA is paused. While it is, the server advertises no evidence capability and the
 * evidence store reports no QA change as waiting, so no strip, count, settlement hold or agent
 * turn names one. Stored QA is left as it is, so clearing the pause shows the same changes again.
 *
 * Read once when a service is built; tests provide `false` to exercise QA.
 */
export const QaPaused = Context.Reference<boolean>("t3/evidence/QaPaused", {
  defaultValue: () => true,
});
