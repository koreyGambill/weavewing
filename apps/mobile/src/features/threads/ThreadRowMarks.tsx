import type { ThreadArc } from "@weave/client-runtime/state/thread-standings";
import { isLastKnown } from "@weave/client-runtime/goals";
import type { EnvironmentMachineKind } from "@weave/contracts";
import { View, type ColorValue } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { withUniwind } from "uniwind";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";

const RADIUS = 6;
const LENGTH = 2 * Math.PI * RADIUS;
const DOT = LENGTH / 20;

const Ring = withUniwind(function Ring(props: {
  readonly goals: ThreadArc["goals"];
  readonly size: number;
  readonly tintColor?: ColorValue | undefined;
}) {
  const { done, total } = props.goals;
  const ring = { cx: 8, cy: 8, r: RADIUS, stroke: props.tintColor, strokeWidth: 2 };
  return (
    <Svg width={props.size} height={props.size} viewBox="0 0 16 16" fill="none">
      <Circle
        {...ring}
        strokeOpacity={total > 0 && done >= total ? 1 : 0.35}
        {...(total > 0 ? {} : { strokeDasharray: [DOT, DOT] })}
      />
      {done > 0 ? (
        <Circle
          {...ring}
          strokeLinecap="round"
          strokeDasharray={[(LENGTH * Math.min(done, total)) / total, LENGTH]}
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </Svg>
  );
});

/** An arc's ring, which closes as its goals get done and is dotted while it has none. */
export function ArcRing(props: {
  readonly arc: ThreadArc;
  readonly size: number;
  /** Replaces its color on a selected row. */
  readonly tintClassName?: string | undefined;
}) {
  const { goals } = props.arc;
  const complete = goals.total > 0 && goals.done >= goals.total;
  return (
    <Ring
      goals={goals}
      size={props.size}
      tintColorClassName={
        props.tintClassName ??
        (isLastKnown(props.arc)
          ? "accent-foreground-muted"
          : complete
            ? "accent-adaptive-emerald-700-300"
            : "accent-primary-text")
      }
    />
  );
}

/** Where a thread runs. The arrow is cyan, as for another computer on the desktop. */
export function ComputerMark(props: {
  readonly kind: EnvironmentMachineKind;
  readonly size: number;
  readonly symbolTintClassName: string;
  /** Replaces the arrow's color on a selected row. */
  readonly arrowTintClassName?: string | undefined;
}) {
  return (
    <View className="flex-row items-center gap-px">
      <EnvironmentMachineSymbol
        kind={props.kind}
        size={props.size}
        tintColorClassName={props.symbolTintClassName}
      />
      <SymbolView
        name="arrow.up.right"
        size={props.size * 0.7}
        tintColorClassName={props.arrowTintClassName ?? "accent-adaptive-cyan-600-400"}
        type="monochrome"
        weight="semibold"
      />
    </View>
  );
}
