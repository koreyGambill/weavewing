import {
  WORK_STATUS,
  type WorkStatus,
  type WorkStatusTone,
} from "@weave/client-runtime/work-status";
import { useEffect, type ReactNode } from "react";
import { View, type ColorValue } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { useAppActive } from "../../lib/appState";

const TINT: Record<WorkStatusTone, string> = {
  warning: "accent-amber-500",
  error: "accent-danger-foreground",
  info: "accent-adaptive-sky-600-400",
  success: "accent-adaptive-emerald-700-300",
  quiet: "accent-foreground-muted",
};

export const WORK_STATUS_TEXT_CLASS: Record<WorkStatusTone, string> = {
  warning: "text-warning-foreground",
  error: "text-danger-foreground",
  info: "text-adaptive-sky-600-400",
  success: "text-adaptive-emerald-700-300",
  quiet: "text-foreground-muted",
};

function Turning(props: { readonly children: ReactNode }) {
  const phase = useSharedValue(0);
  const active = useAppActive();
  const reduceMotion = useReducedMotion();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Keep the native turn running only while the mark is mounted and the app is active.
  useEffect(() => {
    if (!active || reduceMotion) return;
    phase.set(0);
    phase.set(withRepeat(withTiming(1, { duration: 1000, easing: Easing.linear }), -1));
    return () => cancelAnimation(phase);
  }, [active, phase, reduceMotion]);
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${phase.get() * 360}deg` }] }));
  return <Animated.View style={turn}>{props.children}</Animated.View>;
}

const Drawing = withUniwind(function Drawing(props: {
  readonly status: WorkStatus;
  readonly size: number;
  readonly tintColor?: ColorValue | undefined;
  /** Around a disc, whose own color can be too pale for a light list. */
  readonly edgeColor?: ColorValue | undefined;
}) {
  const { paths, disc } = WORK_STATUS[props.status];
  return (
    <Svg width={props.size} height={props.size} viewBox="0 0 24 24" fill="none">
      {disc ? (
        <Path
          d={disc}
          fill={props.tintColor}
          stroke={props.edgeColor ?? props.tintColor}
          strokeWidth={2}
        />
      ) : null}
      {paths.map((path) => (
        <Path
          key={path}
          d={path}
          stroke={disc ? "black" : props.tintColor}
          strokeWidth={disc ? 3 : 2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </Svg>
  );
});

/**
 * A status's one symbol, drawn as on every other platform. It turns only while an agent runs. The
 * row it sits in says the status in words, so the mark itself stays out of the reading order.
 */
export function WorkStatusMark(props: {
  readonly status: WorkStatus;
  readonly size?: number;
  /** Replaces the status's color on a selected row. */
  readonly tintClassName?: string | undefined;
  /** How it stood when its computer went out of reach: the same shape without its color. */
  readonly lastKnown?: boolean | undefined;
}) {
  const tone = props.lastKnown ? "quiet" : WORK_STATUS[props.status].tone;
  const drawing = (
    <Drawing
      status={props.status}
      size={props.size ?? 15}
      tintColorClassName={props.tintClassName ?? TINT[tone]}
      {...(tone === "warning" && props.tintClassName === undefined
        ? { edgeColorClassName: "accent-warning-foreground" }
        : {})}
    />
  );
  return (
    <View
      className="shrink-0"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={`work-status-${props.status}`}
    >
      {props.status === "working" ? <Turning>{drawing}</Turning> : drawing}
    </View>
  );
}
