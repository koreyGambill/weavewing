import { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  address: "",
  toast: vi.fn(),
}));

vi.mock("../../state/mcpSignIn", () => ({
  mcpSignInBegin: { permissionAtom: () => Atom.make(true) },
  mcpSignInSignOut: {},
  mcpSignInStatus: () => null,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: { signedIn: [] } })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => async () => ({
    _tag: "Success",
    value: { authorizationUrl: state.address },
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: () => null,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast } };
});

import { McpSignInControl } from "./ToolsSettings";

const signIn = async (address: string) => {
  state.address = address;
  state.toast.mockClear();
  const tab = { opener: window as unknown, location: { href: "" }, close: vi.fn() };
  using _open = vi.spyOn(window, "open").mockReturnValue(tab as never);
  await using screen = await render(
    <McpSignInControl
      environmentId={EnvironmentId.make("laptop")}
      name="watch"
      url="https://mcp.example.com/mcp"
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await vi.waitFor(() =>
    expect(tab.location.href !== "" || state.toast.mock.calls.length > 0).toBe(true),
  );
  return tab;
};

it("opens the sign-in page of the web in the tab", async () => {
  const address = "https://auth.example.com/authorize?state=1";
  const tab = await signIn(address);
  expect(tab.location.href).toBe(address);
  expect(tab.opener).toBeNull();
  expect(tab.close).not.toHaveBeenCalled();
});

it.each([
  "javascript:alert(1)//",
  "JaVaScRiPt:alert(1)//",
  " \u0001javascript:alert(1)//",
  "java\tscript:alert(1)//",
  "data:text/html,<p>Sign in</p>",
])("closes the tab instead of opening %j in it", async (address) => {
  const tab = await signIn(address);
  expect(tab.location.href).toBe("");
  expect(tab.close).toHaveBeenCalledOnce();
  expect(state.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
});
