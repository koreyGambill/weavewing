import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

export interface ErasureFailure {
  readonly environmentId: EnvironmentId;
  readonly failed: number;
  /** Null while there is only one computer. */
  readonly computer: string | null;
}

export const erasureFailureText = ({
  failed,
  computer,
}: Omit<ErasureFailure, "environmentId">) => ({
  title:
    failed === 1
      ? "1 deleted thread couldn't be erased"
      : `${failed} deleted threads couldn't be erased`,
  description: `${failed === 1 ? "Its" : "Their"} messages are still in the database${
    computer === null ? "" : ` on ${computer}`
  }.`,
});

const NONE: ReadonlyArray<ErasureFailure> = [];

/** Each computer that gave up erasing deleted threads. One that is away says nothing new. */
export const erasureFailuresAtom = Atom.make((get): ReadonlyArray<ErasureFailure> => {
  const before = Option.getOrElse(get.self<ReadonlyArray<ErasureFailure>>(), () => NONE);
  const enabled = [...get(environmentPresentations.presentationsAtom)].filter(
    ([, { entry }]) => entry.enabled,
  );
  return enabled.flatMap(([environmentId, { entry, connection, serverConfig }]) => {
    if (connection.phase !== "connected" || serverConfig === null)
      return before.filter((failure) => failure.environmentId === environmentId);
    if (serverConfig.environment.capabilities.threadErasure !== true) return [];
    const erasure = get(serverEnvironment.threadErasure({ environmentId, input: {} }));
    const failed = erasure._tag === "Success" ? erasure.value.failed : 0;
    const computer = enabled.length > 1 ? entry.target.label : null;
    return failed === 0 ? [] : [{ environmentId, failed, computer }];
  });
}).pipe(Atom.withLabel("web-erasure-failures"));
