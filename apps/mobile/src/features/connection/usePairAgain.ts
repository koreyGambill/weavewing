import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@weave/contracts";

/**
 * Opens the pairing form for a saved environment. `routeFor` lets a new address of the same
 * machine join its entry, which the form otherwise refuses as an already-known address.
 */
export function usePairAgain(environmentId: EnvironmentId | null | undefined) {
  const navigation = useNavigation();
  return () =>
    navigation.navigate(
      "ConnectionsNew",
      environmentId == null ? undefined : { routeFor: environmentId },
    );
}
