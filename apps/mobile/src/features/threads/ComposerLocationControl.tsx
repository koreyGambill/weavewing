import type { EnvironmentMachineKind } from "@weave/contracts";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { useEffect, useRef, useState } from "react";
import { Keyboard, useWindowDimensions, View } from "react-native";

import { ComposerInlineControl } from "../../components/ComposerToolbar";
import { AppText as Text } from "../../components/ui/AppText";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Sheet } from "../../components/ui/Sheet";
import { createInboxDismissal } from "../inbox/inboxDismissal";

interface ComposerLocationProps {
  readonly project: string;
  readonly machineKind?: EnvironmentMachineKind;
  readonly machine: string | null;
  readonly path: string | null;
  readonly branch?: string | null;
  readonly origin?: string | null;
  readonly machineOffline?: boolean;
  readonly disabled?: boolean;
  readonly onChooseProject?: () => void;
  readonly onChooseMachine?: () => void;
  readonly onChooseBranch?: (() => void) | undefined;
  readonly checkout?:
    | {
        readonly label: string;
        readonly switchLabel: string;
        readonly onSwitch: (() => void) | undefined;
      }
    | undefined;
}

/** Above this the project fills the line; the sheet behind it still names the computer and branch. */
const PROJECT_ONLY_FONT_SCALE = 3;

export function ComposerLocationControl(props: ComposerLocationProps) {
  const [open, setOpen] = useState(false);
  const { fontScale } = useWindowDimensions();
  const summary =
    fontScale > PROJECT_ONLY_FONT_SCALE
      ? ""
      : [props.machineKind ? null : props.machine, props.branch].filter(Boolean).join(" · ");
  return (
    <>
      <ComposerInlineControl
        accessibilityLabel={["Location", props.project, props.machine, props.branch]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint="Shows the working folder and machine"
        icon={props.machineKind ? ENVIRONMENT_MACHINE_SYMBOLS[props.machineKind] : "folder"}
        maxWidth="100%"
        label={props.project}
        disabled={props.disabled}
        suffix={
          summary ? (
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {summary}
            </Text>
          ) : null
        }
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
      />
      {open ? <LocationSheet {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function LocationSheet(props: ComposerLocationProps & { readonly onClose: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const [dismissal] = useState(createInboxDismissal);
  const pendingAction = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- cancels pending navigation when the composer unmounts
  useEffect(() => dismissal.dispose, [dismissal]);
  const finish = () => {
    props.onClose();
    pendingAction.current?.();
  };
  const choose = (action: () => void) => {
    if (pendingAction.current !== null) return;
    pendingAction.current = action;
    setLeaving(true);
    dismissal.arm(finish);
  };
  const fields = [
    { label: "Project", value: props.project, select: props.onChooseProject },
    {
      label: "Machine",
      value: props.machineOffline && props.machine ? `${props.machine} · Offline` : props.machine,
      select: props.onChooseMachine,
    },
    {
      label: "Branch",
      value: props.branch ?? (props.onChooseBranch ? "Choose a branch" : null),
      select: props.onChooseBranch,
    },
  ];
  return (
    <Sheet title="Location" open={!leaving} onClose={() => dismissal.complete(finish)}>
      <FitSheet header={null} contentContainerClassName="gap-3 px-4 pt-2">
        <View className="overflow-hidden rounded-2xl bg-grouped-card">
          {fields.map(({ label, value, select }) =>
            value ? (
              select ? (
                <ListRow
                  key={label}
                  label={label}
                  description={value}
                  disabled={leaving || props.disabled}
                  onPress={() => choose(select)}
                />
              ) : (
                <ListRowLayout key={label} label={label} description={value} />
              )
            ) : null,
          )}
          {props.checkout ? (
            props.checkout.onSwitch ? (
              <ListActionRow
                label={props.checkout.switchLabel}
                description={props.checkout.label}
                disabled={leaving || props.disabled}
                onPress={props.checkout.onSwitch}
              />
            ) : (
              <ListRowLayout label="Checkout" description={props.checkout.label} />
            )
          ) : null}
        </View>
        {props.path ? (
          <View className="gap-1 px-4">
            <Text className="text-xs text-foreground-muted">Working folder</Text>
            <Text selectable>{props.path}</Text>
          </View>
        ) : null}
        {props.origin ? (
          <Text className="px-4 text-sm text-foreground-muted">{props.origin}</Text>
        ) : null}
      </FitSheet>
    </Sheet>
  );
}
