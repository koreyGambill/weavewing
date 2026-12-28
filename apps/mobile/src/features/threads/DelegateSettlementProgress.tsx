import { useAtomValue } from "@effect/atom-react";
import { View } from "react-native";
import { Toast } from "../../components/ui/Toast";
import { useBarInset } from "../../components/ui/useBarInset";
import { delegateSettlementProgressAtom } from "./settleFinishedDelegates";

export function DelegateSettlementProgress() {
  const pending = useAtomValue(delegateSettlementProgressAtom);
  const top = useBarInset() + 8;
  const message = Array.from(pending.values()).at(-1);
  if (message === undefined) return null;

  return (
    <View className="absolute inset-x-3" style={{ top }} pointerEvents="none">
      <Toast busy message={message} />
    </View>
  );
}
