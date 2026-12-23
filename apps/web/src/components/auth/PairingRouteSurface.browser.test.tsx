import { createBrowserHistory, RouterProvider } from "@tanstack/react-router";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { __setPrimaryHttpRunnerForTests } from "../../lib/runtime";
import { getRouter } from "../../router";
import { HostedPairingRouteSurface, PairingRouteSurface } from "./PairingRouteSurface";

const calls = vi.hoisted(() => ({
  submit: vi.fn(async (_code: string) => undefined),
  gate: vi.fn(),
  connect: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
}));

vi.mock(import("../../environments/primary"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    submitServerAuthCredential: calls.submit,
    fetchPrimaryEnvironmentLabel: async () => "Studio PC",
    resolveInitialServerAuthGateState: (...args) => {
      calls.gate();
      // A redirect loop would starve the page and hang the run, so it stops here and the test fails.
      return calls.gate.mock.calls.length > 20
        ? new Promise(() => undefined)
        : actual.resolveInitialServerAuthGateState(...args);
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => calls.connect) as never,
}));

it.each([
  {
    kind: "a server's own link",
    path: "/pair#token=ABC123",
    computer: "Studio PC",
    surface: <PairingRouteSurface auth={null} onAuthenticated={() => undefined} />,
    used: calls.submit,
    input: "ABC123",
  },
  {
    kind: "a hosted link",
    path: "/pair?host=https%3A%2F%2Fpc.example.com#token=ABC123",
    computer: "https://pc.example.com",
    surface: <HostedPairingRouteSurface />,
    used: calls.connect,
    input: { host: "https://pc.example.com", pairingCode: "ABC123" },
  },
  {
    kind: "a link whose text imitates another host",
    path: `/pair?host=${encodeURIComponent("http://evil.test\\.trusted.example")}#token=ABC123`,
    computer: "http://evil.test",
    surface: <HostedPairingRouteSurface />,
    used: calls.connect,
    input: { host: "http://evil.test", pairingCode: "ABC123" },
  },
  {
    kind: "a link with look-alike letters",
    path: `/pair?host=${encodeURIComponent("https://ex\u0430mple.com")}#token=ABC123`,
    computer: "https://xn--exmple-4nf.com",
    surface: <HostedPairingRouteSurface />,
    used: calls.connect,
    input: { host: "https://xn--exmple-4nf.com", pairingCode: "ABC123" },
  },
])("names this window and the computer, and uses $kind only on Connect", async (link) => {
  vi.clearAllMocks();
  const opened = window.location.href;
  window.history.replaceState(null, "", link.path);
  try {
    // router: false because the surfaces read the link from the real address bar.
    await using screen = await render(link.surface, { router: false });

    await expect
      .element(screen.getByRole("heading", { name: `Connect this window to ${link.computer}?` }))
      .toBeVisible();
    await expect.element(screen.getByText(/^Chrome/)).toBeVisible();
    expect(window.location.href).not.toContain("ABC123");
    expect(document.body.textContent).not.toContain("ABC123");
    expect(link.used).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(link.used).toHaveBeenCalledExactlyOnceWith(link.input);
  } finally {
    window.history.replaceState(null, "", opened);
  }
});

it.each(["/#token=ABC123", "/?token=ABC123"])(
  "brings a signed-in window from %s to the pairing page, with the code unused",
  async (path) => {
    vi.clearAllMocks();
    __setPrimaryHttpRunnerForTests(async () => ({ authenticated: true, auth: {} }) as never);
    const opened = window.location.href;
    window.history.replaceState(null, "", path);
    const history = createBrowserHistory();
    try {
      await using screen = await render(<RouterProvider router={getRouter(history)} />, {
        // router: false because this renders the app's own.
        router: false,
      });

      await expect
        .element(screen.getByRole("heading", { name: "Connect this window to Studio PC?" }))
        .toBeVisible();
      await vi.waitFor(() => expect(window.location.href).not.toContain("ABC123"));
      expect(window.location.pathname).toBe("/pair");
      expect(calls.submit).not.toHaveBeenCalled();
    } finally {
      history.destroy();
      __setPrimaryHttpRunnerForTests();
      window.history.replaceState(null, "", opened);
    }
  },
);
