import { useAtomValue } from "@effect/atom-react";
import { machineWarnings } from "@t3tools/client-runtime/state/presentation";
import { memo } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { environmentPresentations } from "../../state/presentation";

export const MachineWarning = memo(function MachineWarning() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const warnings = machineWarnings(presentations);
  if (warnings.length === 0) return null;

  return (
    <View className="mx-4 mb-2 flex-row items-start gap-2 rounded-xl border border-border bg-card px-3 py-2">
      <SymbolView
        name="exclamationmark.triangle"
        size={14}
        tintColorClassName="accent-warning-foreground"
      />
      <View className="min-w-0 flex-1">
        {warnings.map(({ environmentId, label, reasons }) => (
          <AppText key={environmentId} textRole="footnote">
            {label} · {reasons.join(", ")}
          </AppText>
        ))}
      </View>
    </View>
  );
});
