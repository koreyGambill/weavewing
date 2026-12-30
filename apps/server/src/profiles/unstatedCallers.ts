import * as Context from "effect/Context";

/** Only the test setup changes this: there, background work that states no caller always fails. */
export const unstatedCallers = { alwaysFail: false };

/** Only the test setup sets this, around the start of every service. */
export const StartedByService = Context.Reference<boolean>("weave/profiles/StartedByService", {
  defaultValue: () => false,
});
