import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import type { ButtonProps } from "./Button";

const styles = vi.hoisted(() => [] as Array<Record<string, unknown> | undefined>);

vi.mock("react-native", () => ({
  View: (props: {
    readonly children?: ReactNode;
    readonly importantForAccessibility?: string;
    readonly style?: Record<string, unknown>;
  }) => {
    if (props.importantForAccessibility !== undefined) styles.push(props.style);
    return <div>{props.children}</div>;
  },
}));
vi.mock("@expo/ui/jetpack-compose", () => {
  const Slot = (props: { readonly children?: ReactNode }) => <div>{props.children}</div>;
  return {
    Box: Slot,
    Button: Slot,
    FilledTonalButton: Slot,
    LoadingIndicator: Slot,
    RNHostView: Slot,
    Row: Slot,
    Text: Slot,
    TextButton: Slot,
  };
});
vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  defaultMinSize: () => ({}),
  fillMaxWidth: () => ({}),
  size: () => ({}),
}));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./NativeThemeHost.android", () => ({
  NativeThemeHost: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("./useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1, mediumIconSize: 18 }),
}));
vi.mock("./useControlTheme", () => ({
  useControlTheme: () => ({ colors: { "--color-secondary-edge": "#404040" } }),
}));
vi.mock("../../features/settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({}),
}));

import { Button } from "./Button.android";

function edgeOf(props: Partial<ButtonProps>) {
  styles.length = 0;
  renderToStaticMarkup(<Button label="Edit" onPress={() => {}} {...props} />);
  return styles[0]?.borderColor;
}

it("draws a round edge around a secondary button, and a fainter one when it is disabled", () => {
  expect(edgeOf({})).toBe("#404040");
  expect(styles[0]).toMatchObject({ borderRadius: 9999, borderWidth: 1 });
  expect(edgeOf({ disabled: true })).toBe("rgba(64, 64, 64, 0.6)");
  expect(edgeOf({ loading: true, tone: "primary" })).toBe("rgba(64, 64, 64, 0.6)");
  for (const tone of ["primary", "danger", "text", "contrast"] as const)
    expect(edgeOf({ tone }), tone).toBeUndefined();
});
