import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ActsFor } from "../profiles/callerHome.ts";
import { unstatedCallers } from "../profiles/unstatedCallers.ts";

// A test's own calls count as the user's, so only work it leaves running must say whom it is for.
unstatedCallers.alwaysFail = true;

// The installed server builds its services for nobody, and so must a test: whatever a service starts
// by itself then fails here unless it says whom it is for, also when the test speaks for the user.
const memoMaps = Object.getPrototypeOf(Layer.makeMemoMapUnsafe()) as Layer.MemoMap;
const { getOrElseMemoize } = memoMaps;
memoMaps.getOrElseMemoize = function (layer, scope, build) {
  return getOrElseMemoize.call(this, layer, scope, (memoMap, layerScope) =>
    Effect.provideService(build(memoMap, layerScope), ActsFor, { unstated: true }),
  ) as never;
};
