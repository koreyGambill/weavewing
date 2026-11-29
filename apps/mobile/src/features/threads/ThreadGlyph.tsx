import { resolveThreadGlyph } from "@t3tools/client-runtime/thread-glyphs";
import { useEffect, type ReactNode } from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, G, Path } from "react-native-svg";

import { useAppActive } from "../../lib/appState";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

function ThreadGlyphOrbit(props: {
  readonly children: ReactNode;
  readonly color: string;
  readonly traceColor: string;
  readonly size: number;
  readonly frameSize: number;
}) {
  const phase = useSharedValue(0);
  const active = useAppActive();
  const reduceMotion = useReducedMotion();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the native orbit running only while its row is mounted and the app is active.
  useEffect(() => {
    if (!active || reduceMotion) return;
    phase.set(0);
    phase.set(withRepeat(withTiming(1, { duration: 2400, easing: Easing.linear }), -1));
    return () => cancelAnimation(phase);
  }, [active, phase, reduceMotion]);
  const orbit = useAnimatedStyle(() => {
    const progress = Math.floor(phase.get() * 36) / 36;
    return { transform: [{ rotate: `${progress * 360}deg` }] };
  });

  const half = props.size / 2;
  const inset = (props.frameSize - props.size) / 2;
  const layer = (front: boolean) => (
    <View
      className="absolute"
      style={{
        left: inset,
        top: inset,
        width: props.size,
        height: props.size,
        transform: [{ rotate: "-25deg" }, { scaleY: 0.62 }],
      }}
    >
      <View
        className="absolute inset-x-0 overflow-hidden"
        style={{ top: front ? half : 0, height: half }}
      >
        <Animated.View style={[{ top: front ? -half : 0 }, orbit]}>
          <Svg width={props.size} height={props.size} viewBox="-16 -16 56 56" fill="none">
            {[props.traceColor, props.color].map((color, index) => (
              <G
                key={index === 0 ? "primary" : "secondary"}
                transform={index === 0 ? undefined : "rotate(180 12 12)"}
                stroke={color}
                strokeWidth={1.9}
                strokeLinecap="round"
              >
                <Path d="M-8.85 0A24 24 0 0 1 -4.95 -4.95" opacity={0.18} />
                <Path d="M-4.95 -4.95A24 24 0 0 1 2.85 -10.2" opacity={0.42} />
                <Path d="M2.85 -10.2A24 24 0 0 1 12 -12" opacity={0.8} />
                <Circle cx={12} cy={-12} r={3} fill={color} stroke="none" />
              </G>
            ))}
          </Svg>
        </Animated.View>
      </View>
    </View>
  );
  return (
    <>
      {layer(false)}
      {props.children}
      {layer(true)}
    </>
  );
}

export function ThreadGlyph(props: {
  readonly threadId: string;
  readonly seed?: number | undefined;
  readonly working?: boolean;
  readonly attention?: boolean;
  readonly size?: number;
  readonly markSize?: number;
}) {
  const size = props.size ?? 34;
  const markSize = props.markSize ?? (18 * size) / 34;
  const glyph = resolveThreadGlyph(props.threadId, props.seed);
  const dark = useAppearancePreferences().themeAppearance === "dark";
  const color = dark ? glyph.color : glyph.lightColor;
  const mark = (
    <Svg width={markSize} height={markSize} viewBox="0 0 24 24" fill="none">
      {glyph.paths.map((path) => (
        <Path
          key={path}
          d={path}
          stroke={color}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {props.attention ? <Circle cx={20} cy={4} r={3} fill={color} /> : null}
    </Svg>
  );
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ width: size, height: size, marginHorizontal: -(5 * size) / 34 }}
      className="shrink-0 items-center justify-center"
    >
      {props.working ? (
        <ThreadGlyphOrbit
          color={color}
          size={Math.max(size, markSize * 1.45)}
          frameSize={size}
          traceColor={dark ? glyph.traceColor : glyph.lightTraceColor}
        >
          {mark}
        </ThreadGlyphOrbit>
      ) : (
        mark
      )}
    </View>
  );
}
