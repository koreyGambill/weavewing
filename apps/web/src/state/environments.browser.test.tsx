import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useMissingEnvironmentLabel } from "./environments";

const wsl = EnvironmentId.make("environment-that-leaves");
const catalogOf = (isReady: boolean, ...ids: ReadonlyArray<EnvironmentId>) => ({
  isReady,
  entries: new Map(ids.map((id) => [id, { target: { label: "WSL" } }])),
});

it("names an environment only once it has left the list", async () => {
  const catalog = Atom.make(catalogOf(false)).pipe(Atom.keepAlive);
  using _catalog = vi
    .spyOn(environmentCatalog, "catalogValueAtom", "get")
    .mockReturnValue(catalog as never);
  const Label = () => <output>{useMissingEnvironmentLabel(wsl) ?? "nothing missing"}</output>;
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Label />
    </RegistryContext.Provider>,
  );
  const set = (...args: Parameters<typeof catalogOf>) =>
    appAtomRegistry.set(catalog, catalogOf(...args));
  const shown = page.getByRole("status");

  await expect.element(shown).toHaveTextContent("nothing missing");
  // The list is complete, and this page has never seen it.
  set(true);
  await expect.element(shown).toHaveTextContent("nothing missing");
  set(true, wsl);
  await expect.element(shown).toHaveTextContent("nothing missing");
  set(true);
  await expect.element(shown).toHaveTextContent("WSL");
  set(true, wsl);
  await expect.element(shown).toHaveTextContent("nothing missing");
});
