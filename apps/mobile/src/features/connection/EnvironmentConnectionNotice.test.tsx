import { EnvironmentId } from "@weave/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { Children, navigate } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  navigate: vi.fn(),
}));

vi.mock("react-native", () => ({ View: Children }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate }) }));
vi.mock("../../components/ui/AppText", () => ({ AppText: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("./ConnectionTraceId", () => ({ ConnectionTraceId: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));

import { EnvironmentConnectionNotice } from "./EnvironmentConnectionNotice";

it.each([
  ["session-expired", "Session expired"],
  ["access-removed", "Access to Laptop was removed"],
] as const)("pairs again from %s as a new route to the same environment", (phase, title) => {
  navigate.mockClear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const environmentId = EnvironmentId.make("environment-laptop");
  const onRetry = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <EnvironmentConnectionNotice
        environmentId={environmentId}
        environmentLabel="Laptop"
        connection={{ phase, error: null, traceId: null }}
        resourceName="terminal"
        onRetry={onRetry}
      />,
    ),
  );

  expect(container.textContent).toContain(title);
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Pair again"]);
  act(() => buttons[0]?.click());
  expect(navigate).toHaveBeenCalledWith("ConnectionsNew", { routeFor: environmentId });
  expect(onRetry).not.toHaveBeenCalled();
  act(() => root.unmount());
});
