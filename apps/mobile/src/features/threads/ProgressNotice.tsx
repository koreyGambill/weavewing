import { useAtomValue } from "@effect/atom-react";
import { View } from "react-native";
import { Toast } from "../../components/ui/Toast";
import { useBarInset } from "../../components/ui/useBarInset";
import { progressNoticesAtom } from "../../state/progress-notice";

export function ProgressNotice() {
  const pending = useAtomValue(progressNoticesAtom);
  const top = useBarInset() + 8;
  const message = Array.from(pending.values()).at(-1);
  if (message === undefined) return null;

  return (
    <View className="absolute inset-x-3" style={{ top }} pointerEvents="none">
      <Toast busy message={message} />
    </View>
  );
}
