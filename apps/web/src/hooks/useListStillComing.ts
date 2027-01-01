import { useAtomValue } from "@effect/atom-react";

import { isListStillComing } from "~/components/Sidebar.logic";
import { confirmingSignInAtom } from "~/environments/primary/earlyStart";
import { useAllEnvironmentShellsBootstrapped } from "~/state/entities";
import { useEnvironments } from "~/state/environments";

/** Why an empty thread list proves nothing yet, for everything that would call it empty. */
export function useListStillComing() {
  const { environments } = useEnvironments();
  const isConfirmingSignIn = useAtomValue(confirmingSignInAtom);
  const hasHeardFromAll = useAllEnvironmentShellsBootstrapped();
  const isComing = isListStillComing({
    isConfirmingSignIn,
    hasHeardFromAll,
    isAnyConnected: environments.some(({ connection }) => connection.phase === "connected"),
    knowsComputers: environments.some(({ entry }) => entry.enabled),
  });
  return {
    isComing,
    /** Every known computer was tried, and none answered. */
    isNoneAnswering: isComing && !isConfirmingSignIn && hasHeardFromAll,
  };
}
