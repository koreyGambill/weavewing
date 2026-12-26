import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { ServerConfig } from "../config.ts";

/**
 * Whether reading `target`, a path with its links followed, would open Weavewing's own data: a
 * folder that holds some, the home folder included, or a place inside it.
 */
export const opensWeaveData = Effect.fn("opensWeaveData")(function* (
  target: string,
  config: Pick<ServerConfig["Service"], "baseDir" | "stateDir">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeFolder = yield* HostProcess.HomeDirectory;
  const holds = (outer: string, inner: string) => {
    const inside = path.relative(outer, inner);
    return !path.isAbsolute(inside) && inside.split(path.sep)[0] !== "..";
  };
  for (const own of [
    config.baseDir,
    config.stateDir,
    path.join(homeFolder, ".weave"),
    path.join(homeFolder, ".t3"),
  ]) {
    const folder = yield* fs.realPath(own).pipe(Effect.orElseSucceed(() => own));
    if (holds(target, folder) || holds(folder, target)) return true;
  }
  return false;
});
