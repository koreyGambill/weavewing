import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { HostedPairingRouteSurface, PairingRouteSurface } from "./PairingRouteSurface";

const calls = vi.hoisted(() => ({
  submit: vi.fn(async (_code: string) => undefined),
  connect: vi.fn(async (_input: unknown) => ({ _tag: "Success" })),
}));

vi.mock(import("../../environments/primary"), async (original) => ({
  ...(await original()),
  submitServerAuthCredential: calls.submit,
  fetchPrimaryEnvironmentLabel: async () => "Studio PC",
}));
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
