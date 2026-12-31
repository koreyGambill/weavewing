import * as Effect from "effect/Effect";
import { HttpRouter } from "effect/http";

import { ActsFor, theUser } from "./callerHome.ts";

/** A request is the user's own. One of an agent's names its caller itself, which counts first. */
export const layerRequestsAreTheUsers = HttpRouter.middleware(
  (httpEffect) => Effect.provideService(httpEffect, ActsFor, theUser),
  { global: true },
);
