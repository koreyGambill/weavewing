import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { StartedByService, unstatedCallers } from "../profiles/unstatedCallers.ts";

// A test's own calls count as the user's, so only work it leaves running must say whom it is for.
unstatedCallers.alwaysFail = true;

// What a service does by itself counts as nobody's here, as on an installed server, unless it says
// whom it is for. A call through what a service kept from its start says so in the test.
type Memoize = Layer.MemoMap["getOrElseMemoize"];
const memoMaps = Object.getPrototypeOf(Layer.makeMemoMapUnsafe()) as { getOrElseMemoize: Memoize };
const { getOrElseMemoize } = memoMaps;
const byItself: Memoize = function (this: Layer.MemoMap, layer, scope, build) {
  const marked: typeof build = (memoMap, layerScope) =>
    build(memoMap, layerScope).pipe(Effect.provideService(StartedByService, true));
  return Reflect.apply(getOrElseMemoize, this, [layer, scope, marked]);
};
memoMaps.getOrElseMemoize = byItself;
