import type { EnvironmentPresentation } from "@weave/client-runtime/connection";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AnchoredToastProvider } from "../ui/toast";
import { ServerRevision } from "./ServerRevision";

const commit = "0123456789abcdef0123456789abcdef01234567";
const copyName = `Copy server revision ${commit}`;

const revision = (
  phase: EnvironmentPresentation["connection"]["phase"],
  sourceCommit: string | undefined,
) => (
  <AnchoredToastProvider>
    <span>Server</span>
    <ServerRevision
      environment={{
        connection: { phase, error: null, traceId: null },
        serverConfig: (sourceCommit === undefined
          ? {}
          : { sourceCommit }) as EnvironmentPresentation["serverConfig"],
      }}
    />
  </AnchoredToastProvider>
);

it("shows a short server revision and copies the full commit", async () => {
  await using screen = await render(revision("connected", commit));
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

  const button = screen.getByRole("button", { name: copyName });
  await expect.element(button).toHaveTextContent("0123456789ab");
  await expect.element(button).not.toHaveTextContent(commit);
  await button.click();

  expect(write).toHaveBeenCalledWith(commit);
});

it("names no revision for a server that is not connected or sent none", async () => {
  await using screen = await render(revision("reconnecting", commit));
  await expect.element(screen.getByText("Server")).toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: copyName })).not.toBeInTheDocument();

  await screen.rerender(revision("connected", undefined));
  await expect.element(screen.getByText("Server")).toBeInTheDocument();
  expect(screen.container.querySelector("code")).toBeNull();
});
