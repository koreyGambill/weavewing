import { useAtomValue } from "@effect/atom-react";
import { machineWarnings } from "@t3tools/client-runtime/state/presentation";
import { TriangleAlertIcon } from "lucide-react";
import { memo } from "react";

import { environmentPresentations } from "../../state/presentation";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

export const SidebarMachineWarning = memo(function SidebarMachineWarning() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const warnings = machineWarnings(presentations);
  if (warnings.length === 0) return null;
  const warning = warnings[0];

  return (
    <Popover>
      <PopoverTrigger render={<Button variant="warning-outline" size="compact" />}>
        <TriangleAlertIcon />
        <span className="truncate">
          {warnings.length === 1 && warning
            ? `${warning.label} · ${warning.reasons.join(", ")}`
            : `${warnings.length} machines need attention`}
        </span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" padding="compact">
        <PopoverTitle>Machine warnings</PopoverTitle>
        <ul className="mt-2 space-y-2 text-xs">
          {warnings.map(({ environmentId, label, reasons }) => (
            <li key={environmentId}>
              <div className="font-medium">{label}</div>
              <div className="text-muted-foreground">{reasons.join(", ")}</div>
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
});
