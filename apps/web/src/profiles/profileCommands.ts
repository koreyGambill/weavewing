import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PROFILE_COLORS,
  PROFILE_SYMBOLS,
  type Profile,
  type ProfileList,
  type ProfileLook,
  type ProfilesUpdateInput,
  WS_METHODS,
} from "@weave/contracts";
import { useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "../state/use-atom-command";

export const profilesUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "profiles-update",
  tag: WS_METHODS.profilesUpdate,
});

/** Changes the profiles, and keeps why the last change was refused, in words for the user. */
export function useProfilesUpdate(environmentId: EnvironmentId) {
  const run = useAtomCommand(profilesUpdate, { reportFailure: false });
  const [problem, setProblem] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const update = async (input: ProfilesUpdateInput): Promise<ProfileList | null> => {
    setIsPending(true);
    const result = await run({ environmentId, input });
    setIsPending(false);
    if (result._tag === "Success") {
      setProblem(null);
      return result.value;
    }
    const failure = squashAtomCommandFailure(result);
    setProblem(failure instanceof Error ? failure.message : "Could not change the profiles.");
    return null;
  };
  return { update, problem, isPending, clearProblem: () => setProblem(null) };
}

/** A symbol and a color that no profile has yet, while there are any. */
export function freeLook(taken: ReadonlyArray<Pick<Profile, "symbol" | "color">>) {
  const free = <T extends string>(all: ReadonlyArray<T>, used: ReadonlyArray<string>) =>
    all.find((one) => !used.includes(one)) ?? all[taken.length % all.length]!;
  return {
    symbol: free(
      PROFILE_SYMBOLS,
      taken.map(({ symbol }) => symbol),
    ),
    color: free(
      PROFILE_COLORS,
      taken.map(({ color }) => color),
    ),
  } satisfies Omit<ProfileLook, "name">;
}
